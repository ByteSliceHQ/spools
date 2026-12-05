import { describe, expect, test } from 'bun:test'

import { MutationObserver, QueryClient } from '@tanstack/query-core'

import { createClient } from '../../src/client'
import { createQueries } from '../../src/query'

// The options are plain objects made for TanStack Query. Here they are given to
// a real QueryClient, over a client whose server is a function that records
// what it was asked.

type Sent = { path: string; body: unknown; idempotencyKey: string | null; aborted: () => boolean }

const world = (answers: Record<string, unknown> = {}) => {
  const sent: Sent[] = []

  const client = createClient({
    baseUrl: 'https://crm.test/api/v1',
    fetch: async (input, init) => {
      const path = new URL(input).pathname.replace('/api/v1/', '')
      const signal = init.signal

      sent.push({
        path,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
        idempotencyKey: new Headers(init.headers).get('idempotency-key'),
        aborted: () => signal?.aborted ?? false,
      })

      return Response.json({ data: answers[path] ?? { ok: true } })
    },
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return { sent, queryClient, queries: createQueries(client, { queryClient }), client }
}

describe('query options', () => {
  test('a read is asked for once, and kept under its name and input', async () => {
    const { sent, queryClient, queries } = world({ 'brand.get': { name: 'Acme', auth: 'dev' } })
    const options = queries.query('brand.get')

    expect(options.queryKey).toEqual(['spools', 'brand.get'])

    expect(await queryClient.fetchQuery({ ...options, staleTime: 60_000 })).toEqual({
      name: 'Acme',
      auth: 'dev',
    })

    await queryClient.fetchQuery({ ...options, staleTime: 60_000 })
    expect(sent.map((s) => s.path)).toEqual(['brand.get'])
  })

  test('two inputs are two answers, and the same input in another order of keys is one', async () => {
    const { sent, queryClient, queries } = world()
    const first = queries.query('records.list', { objectKey: 'contacts', q: 'pat' })
    const again = queries.query('records.list', { q: 'pat', objectKey: 'contacts' })
    const other = queries.query('records.list', { objectKey: 'deals' })

    await queryClient.fetchQuery({ ...first, staleTime: 60_000 })
    await queryClient.fetchQuery({ ...again, staleTime: 60_000 })
    await queryClient.fetchQuery({ ...other, staleTime: 60_000 })

    expect(sent.map((s) => s.body)).toEqual([
      { objectKey: 'contacts', q: 'pat' },
      { objectKey: 'deals' },
    ])
  })

  test('the query is given up when TanStack Query gives it up', async () => {
    const { sent, queryClient, queries } = world()
    const options = queries.records('contacts').get('c1')
    const asking = queryClient.fetchQuery(options)
    await queryClient.cancelQueries({ queryKey: options.queryKey })
    await asking.catch(() => undefined)
    expect(sent[0]?.aborted()).toBe(true)
  })

  test("an object's records are asked for by the operations of the same name", async () => {
    const { sent, queryClient, queries } = world()
    const contacts = queries.records('contacts')

    await queryClient.fetchQuery(contacts.list({ q: 'pat' }))
    await queryClient.fetchQuery(contacts.get('c1'))

    expect(sent.map((s) => [s.path, s.body])).toEqual([
      ['records.list', { q: 'pat', objectKey: 'contacts' }],
      ['records.get', { objectKey: 'contacts', id: 'c1' }],
    ])

    expect(contacts.get('c1').queryKey).toEqual(['spools', 'records', 'contacts', 'get', 'c1'])
  })

  test('an app that calls two Spools keeps their answers apart', () => {
    const { client } = world()
    const other = createQueries(client, { prefix: 'billing' })
    expect(other.query('brand.get').queryKey).toEqual(['billing', 'brand.get'])
    expect(other.keys.object('deals')).toEqual(['billing', 'records', 'deals'])
  })
})

describe('mutation options', () => {
  const mutate = <I, A>(
    queryClient: QueryClient,
    options: { mutationFn: (input: I) => Promise<A>; onSuccess: () => Promise<void> },
    input: I,
  ) => new MutationObserver(queryClient, options).mutate(input)

  test('a change is sent, and everything read from the Spool is read again', async () => {
    const { sent, queryClient, queries } = world()
    const deals = queries.records('deals')

    await queryClient.fetchQuery({ ...deals.list(), staleTime: 60_000 })
    await queryClient.fetchQuery({ ...queries.query('brand.get'), staleTime: 60_000 })
    // Something of the app's own, which is not this Spool's to mark.
    await queryClient.fetchQuery({ queryKey: ['mine'], queryFn: async () => 1, staleTime: 60_000 })

    await mutate(queryClient, deals.update(), { id: 'd1', values: { stage: 'won' } })

    expect(sent.at(-1)).toMatchObject({
      path: 'records.update',
      body: { objectKey: 'deals', id: 'd1', values: { stage: 'won' } },
    })

    expect(queryClient.getQueryState(deals.list().queryKey)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(queries.query('brand.get').queryKey)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(['mine'])?.isInvalidated).toBe(false)
  })

  test('create and delete send what they are given', async () => {
    const { sent, queryClient, queries } = world({ 'records.create': { id: 'new' } })
    const deals = queries.records('deals')

    expect(await mutate(queryClient, deals.create(), { title: 'Renewal' })).toEqual({ id: 'new' })
    await mutate(queryClient, deals.delete(), 'd1')

    expect(sent.map((s) => [s.path, s.body])).toEqual([
      ['records.create', { objectKey: 'deals', values: { title: 'Renewal' } }],
      ['records.delete', { objectKey: 'deals', id: 'd1' }],
    ])
  })

  test('any operation that writes is a mutation, and may carry an idempotency key', async () => {
    const { sent, queryClient, queries } = world()

    await mutate(queryClient, queries.mutation('favorites.toggle', { idempotencyKey: 'k-1' }), {
      objectKey: 'deals',
      recordId: 'd1',
    })

    expect(sent[0]).toMatchObject({ path: 'favorites.toggle', idempotencyKey: 'k-1' })
  })

  test('a refusal is the mutation failing, and nothing is marked stale', async () => {
    const queryClient = new QueryClient()

    const client = createClient({
      baseUrl: 'https://crm.test/api/v1',
      fetch: async () =>
        Response.json({ error: { code: 'conflict', message: 'Already taken' } }, { status: 409 }),
    })

    let marked = 0

    const queries = createQueries(client, {
      queryClient: {
        invalidateQueries: async () => {
          marked++
        },
      },
    })

    await expect(
      mutate(queryClient, queries.records('deals').create(), { title: 'x' }),
    ).rejects.toThrow('Already taken')

    expect(marked).toBe(0)
  })

  test('without a query client nothing is marked, and nothing breaks', async () => {
    const { client, queryClient } = world()
    const queries = createQueries(client)
    await mutate(queryClient, queries.records('deals').delete(), 'd1')
    await queries.changed()
  })
})
