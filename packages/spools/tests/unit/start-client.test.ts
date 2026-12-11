import { expect, test } from 'bun:test'

import { createClient } from '../../src/client'
import { withBeforeRequest } from '../../src/start-client'

test('a waking tab waits for the SDK before either read and sends only the usual cookie credentials', async () => {
  const ready = Promise.withResolvers<string>()
  const sent: string[] = []

  const client = createClient({
    baseUrl: '/api/v1',
    fetch: withBeforeRequest(
      async () => {
        await ready.promise
      },
      async (input, init) => {
        expect(init?.credentials).toBe('same-origin')
        expect(new Headers(init?.headers).has('Authorization')).toBe(false)
        sent.push(String(input))
        return Response.json({ data: {} })
      },
    ),
  })

  const reads = Promise.all([client.call('session.get'), client.call('brand.get')])
  await Promise.resolve()
  expect(sent).toEqual([])
  ready.resolve('ignored')
  await reads
  expect(sent).toEqual(['/api/v1/session.get', '/api/v1/brand.get'])
})

test('a signed-out check allows a public request and never retries a refusal', async () => {
  let calls = 0

  const send = withBeforeRequest(
    async () => {},
    async () => {
      calls++
      return new Response(null, { status: 401 })
    },
  )

  expect((await send('/api/v1/session.get', { method: 'POST' })).status).toBe(401)
  expect(calls).toBe(1)
})

test('a failed check or cancellation during refresh prevents a write', async () => {
  let calls = 0

  const send = async () => {
    calls++
    return new Response()
  }

  const failed = withBeforeRequest(() => Promise.reject(new Error('offline')), send)
  await expect(failed('/save', { method: 'POST' })).rejects.toThrow('offline')

  const controller = new AbortController()
  const cancelled = withBeforeRequest(() => controller.abort(new Error('cancelled')), send)

  await expect(cancelled('/save', { method: 'POST', signal: controller.signal })).rejects.toThrow(
    'cancelled',
  )

  expect(calls).toBe(0)
})
