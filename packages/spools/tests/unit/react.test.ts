import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'

import { createClient } from '../../src/client'
import { toPublicConfig } from '../../src/core/config'
import { spoolConfigSchema } from '../../src/core/config-schema'
import type { ListAddress } from '../../src/core/list-state'
import type { SentValues } from '../../src/core/record-state'
import { useListState, useRecordForm, useRelationSearch } from '../../src/react'
import example from '../fixtures/example.config.json' with { type: 'json' }

// The hooks hold the pure state (list-state.test.ts, record-state.test.ts) in
// React. They are drawn here by React's own browser renderer in a stand-in
// document, which is put up for this file and taken down after it.

const config = toPublicConfig(spoolConfigSchema.parse(example))
const deals = config.objects['deals']

if (!deals) {
  throw new Error('the example has no deals')
}

let makeRoot: (at: Element) => Root

beforeAll(async () => {
  GlobalRegistrator.register()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  makeRoot = (await import('react-dom/client')).createRoot
})

afterAll(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false })
  await GlobalRegistrator.unregister()
})

/** Draws a component that does nothing but call a hook, and hands back what the hook last returned. */
async function drawn<T>(hook: () => T) {
  const held: { now?: T } = {}

  function Holder() {
    held.now = hook()
    return null
  }

  const root = makeRoot(document.createElement('div'))

  await act(async () => {
    root.render(createElement(Holder))
  })

  return {
    get now(): T {
      if (held.now === undefined) {
        throw new Error('the hook was never called')
      }

      return held.now
    },
    close: () => act(async () => root.unmount()),
  }
}

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('useListState', () => {
  test('keeps its own state when no address is given', async () => {
    const list = await drawn(() => useListState({ objectKey: 'deals', objects: config.objects }))

    expect(list.now.input).toMatchObject({ objectKey: 'deals', page: 1 })
    expect(list.now.changed).toBe(false)

    await act(async () => list.now.toPage(3))
    await act(async () => list.now.toggleSort('value'))

    expect(list.now.state.sort).toEqual([{ field: 'value', dir: 'asc' }])
    // A new sort goes back to the first page.
    expect(list.now.input.page).toBe(1)
    expect(list.now.changed).toBe(true)

    await act(async () => list.now.search('acme'))
    await act(async () => list.now.reset())

    expect(list.now.state).toMatchObject({ q: 'acme', sort: undefined })
    await list.close()
  })

  test('with an address, the address is the state and a change is asked of the router', async () => {
    const asked: ListAddress[] = []

    const list = await drawn(() =>
      useListState({
        objectKey: 'deals',
        objects: config.objects,
        address: { page: 2, f: [[{ field: 'stage', op: 'in', value: ['won'] }]] },
        onAddressChange: (address) => asked.push(address),
        view: { sort: [{ field: 'value', dir: 'asc' }] },
      }),
    )

    expect(list.now.state.page).toBe(2)

    await act(async () => list.now.addCondition({ field: 'value', op: 'gt', value: 1000 }))
    await act(async () => list.now.toggleSort('value'))

    expect(asked).toEqual([
      {
        f: [
          [
            { field: 'stage', op: 'in', value: ['won'] },
            { field: 'value', op: 'gt', value: 1000 },
          ],
        ],
      },
      // The heading starts from the sort of the view.
      {
        f: [[{ field: 'stage', op: 'in', value: ['won'] }]],
        s: [{ field: 'value', dir: 'desc' }],
      },
    ])

    // Nothing moved: the router did not change the address.
    expect(list.now.state.page).toBe(2)
    await list.close()
  })
})

describe('useRecordForm', () => {
  test('shows a problem once its field was touched or a save was tried, and sends nothing meanwhile', async () => {
    const sent: SentValues[] = []

    const form = await drawn(() =>
      useRecordForm({
        object: deals,
        onSubmit: async (values) => {
          sent.push(values)
        },
      }),
    )

    expect(form.now.valid).toBe(false)
    expect(form.now.field('title').problem).toBeUndefined()

    let saved = true

    await act(async () => {
      saved = await form.now.submit()
    })

    expect(saved).toBe(false)
    expect(sent).toEqual([])

    expect(form.now.field('title')).toMatchObject({
      label: 'Title',
      required: true,
      editable: true,
      problem: 'Title is required',
    })

    await form.close()
  })

  test('saves what the form holds, and starts again from what was saved', async () => {
    const sent: SentValues[] = []

    const form = await drawn(() =>
      useRecordForm({
        object: deals,
        record: { id: 'd1', title: 'Roof', stage: 'discovery', companyId: 'c1' },
        onSubmit: async (values) => {
          sent.push(values)
        },
      }),
    )

    expect(form.now.dirty).toBe(false)
    expect(form.now.fields.map((field) => field.key)).toContain('company')
    expect(form.now.field('company')).toMatchObject({ value: 'c1', to: 'companies' })

    await act(async () => form.now.field('title').set('New roof'))
    await act(async () => form.now.set('company', null))

    expect(form.now.dirty).toBe(true)

    await act(async () => {
      await form.now.submit()
    })

    expect(sent).toEqual([{ title: 'New roof', companyId: null }])
    expect(form.now.dirty).toBe(false)
    expect(form.now.error).toBeUndefined()
    await form.close()
  })

  test('what the server refuses is shown, and the form keeps what was typed', async () => {
    const form = await drawn(() =>
      useRecordForm({
        object: deals,
        preset: { title: 'Roof' },
        onSubmit: async () => {
          throw new Error('Another deal has that title')
        },
      }),
    )

    let saved = true

    await act(async () => {
      saved = await form.now.submit()
    })

    expect(saved).toBe(false)
    expect(form.now.error).toBe('Another deal has that title')
    expect(form.now.values['title']).toBe('Roof')
    expect(form.now.submitting).toBe(false)

    await act(async () => form.now.set('title', 'Other'))
    await act(async () => form.now.reset())

    expect(form.now.values['title']).toBe('Roof')
    expect(form.now.error).toBeUndefined()
    await form.close()
  })
})

describe('useRelationSearch', () => {
  /** A server that answers each search after a wait of its own, and says what it was asked. */
  const server = (waits: Record<string, number> = {}) => {
    const asked: string[] = []

    const client = createClient({
      baseUrl: 'https://crm.test/api/v1',
      fetch: async (_input, init) => {
        const body: { q?: string } = typeof init.body === 'string' ? JSON.parse(init.body) : {}
        const q = body.q ?? ''

        asked.push(q)
        await later(waits[q] ?? 0)

        return Response.json({
          data: { options: [{ id: `id-${q}`, title: `Title ${q}` }], more: q === '' },
        })
      },
    })

    return { asked, client }
  }

  test('asks for the first page, then for what was typed once typing stops', async () => {
    const { asked, client } = server()

    const picker = await drawn(() => useRelationSearch({ client, objectKey: 'companies', wait: 5 }))

    expect(picker.now.loading).toBe(true)
    await act(() => later(30))

    expect(picker.now).toMatchObject({
      loading: false,
      more: true,
      options: [{ id: 'id-', title: 'Title ' }],
    })

    await act(async () => picker.now.setTerm('a'))
    await act(async () => picker.now.setTerm('ac'))
    await act(async () => picker.now.setTerm('acm'))
    await act(() => later(30))

    // The letters between were never asked for.
    expect(asked).toEqual(['', 'acm'])
    expect(picker.now.options).toEqual([{ id: 'id-acm', title: 'Title acm' }])
    expect(picker.now.more).toBe(false)
    await picker.close()
  })

  test('an answer that comes back late never replaces a newer one', async () => {
    const { asked, client } = server({ slow: 40, fast: 0 })

    const picker = await drawn(() => useRelationSearch({ client, objectKey: 'companies', wait: 1 }))

    await act(() => later(15))
    await act(async () => picker.now.setTerm('slow'))
    await act(() => later(10))
    await act(async () => picker.now.setTerm('fast'))
    await act(() => later(80))

    expect(asked).toEqual(['', 'slow', 'fast'])
    expect(picker.now.options).toEqual([{ id: 'id-fast', title: 'Title fast' }])
    await picker.close()
  })

  test('a picker that is closed asks nothing', async () => {
    const { asked, client } = server()

    const picker = await drawn(() =>
      useRelationSearch({ client, objectKey: 'companies', wait: 1, enabled: false }),
    )

    await act(() => later(15))

    expect(asked).toEqual([])
    expect(picker.now.loading).toBe(false)
    await picker.close()
  })
})
