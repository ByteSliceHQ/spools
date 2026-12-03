import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'

import { Effect, Layer } from 'effect'

import { deliveryOf, resend } from '../../src/adapters/email/resend/server'
import { handleDelivery } from '../../src/server/delivery'
import { appLayer } from '../../src/server/runtime/app'
import { Auth } from '../../src/server/runtime/auth'
import { Email } from '../../src/server/runtime/email'
import { httpLayer } from '../../src/server/runtime/http'
import { makeStore, Store } from '../../src/server/store/store'
import { testRuntime, withEnv } from '../../src/testing/run'

// Sending through Resend: an email is sent again only when it carries an
// idempotency key, so Resend can drop the repeat. The Resend SDK calls the
// global fetch, so a stand-in answers there.

const saved = {
  fetch: globalThis.fetch,
  key: process.env['RESEND_API_KEY'],
  from: process.env['EMAIL_FROM'],
}

let answers: Response[] = []
let calls = 0

beforeAll(() => {
  process.env['RESEND_API_KEY'] = 're_test'
  process.env['EMAIL_FROM'] = 'Acme <hello@acme.example.com>'

  globalThis.fetch = Object.assign(
    async () => {
      calls++
      return answers.shift() ?? Response.json({ id: 'email_1' })
    },
    { preconnect: () => {} },
  ) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = saved.fetch

  for (const [name, value] of [
    ['RESEND_API_KEY', saved.key],
    ['EMAIL_FROM', saved.from],
  ] as const) {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
})

const busy = () =>
  Response.json(
    { name: 'rate_limit_exceeded', message: 'Too many requests', statusCode: 429 },
    { status: 429 },
  )

const email = { to: 'sam@example.com', subject: 'Hi', text: 'Hi', html: '<p>Hi</p>' }

const send = (message: typeof email & { idempotencyKey?: string }) => {
  const rt = testRuntime(appLayer({ auth: Auth.layerTest([]) }))
  return rt.runPromise(Effect.result(Email.use((e) => e.send(message)))).finally(() => rt.dispose())
}

describe('Resend', () => {
  test('an email with an idempotency key is sent again after a rate limit, and goes', async () => {
    answers = [busy(), busy()]
    calls = 0
    const result = await send({ ...email, idempotencyKey: 'sequence-1-first' })
    expect(result).toMatchObject({ _tag: 'Success', success: { id: 'email_1', sent: true } })
    expect(calls).toBe(3)
  })

  test('an email without one is never sent twice: the failure is reported instead', async () => {
    answers = [busy()]
    calls = 0
    const result = await send(email)
    expect(result._tag).toBe('Failure')

    expect(result._tag === 'Failure' ? result.failure.message : '').toBe(
      'Resend: Too many requests',
    )

    expect(calls).toBe(1)
  })
})

describe("Resend's delivery webhook", () => {
  test('bounces and complaints name their addresses; anything else is no event', () => {
    expect(deliveryOf({ type: 'email.bounced', data: { to: ['a@b.test', 'c@d.test'] } })).toEqual({
      events: [{ kind: 'bounced', addresses: ['a@b.test', 'c@d.test'] }],
    })

    expect(deliveryOf({ type: 'email.complained', data: { to: 'a@b.test' } })).toEqual({
      events: [{ kind: 'complained', addresses: ['a@b.test'] }],
    })

    expect(deliveryOf({ type: 'email.delivered', data: { to: 'a@b.test' } })).toEqual({
      events: [],
    })

    expect(deliveryOf({ type: 'email.bounced', data: {} })).toEqual({ events: [] })
  })
})

describe("Resend's delivery webhook signature", () => {
  // A signing secret, and a store the refused path must never touch.
  const secret = `whsec_${Buffer.from('0123456789abcdef01234567').toString('base64')}`

  const untouched = Effect.die('a refused webhook does not read or write the database')

  const noStore = makeStore({
    find: () => untouched,
    count: () => untouched,
    countValues: () => untouched,
    insert: () => untouched,
    update: () => untouched,
    remove: () => untouched,
    lock: () => untouched,
    transaction: (program) => program,
    refreshDates: () => untouched,
    ping: untouched,
  })

  const outside = Layer.mergeAll(Layer.succeed(Store, Store.of(noStore)), httpLayer())

  const runtime = (env: Record<string, string>) =>
    testRuntime(Layer.mergeAll(resend().layer.pipe(Layer.provide(outside)), outside, withEnv(env)))

  const signed = (payload: string, id: string, timestamp: string) => {
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64')

    const signature = createHmac('sha256', key)
      .update(`${id}.${timestamp}.${payload}`)
      .digest('base64')

    return new Headers({
      'svix-id': id,
      'svix-timestamp': timestamp,
      'svix-signature': `v1,${signature}`,
    })
  }

  test('an unsigned payload is unverified, not read as no events', async () => {
    const rt = runtime({ RESEND_WEBHOOK_SECRET: secret, RESEND_API_KEY: 're_test' })
    const payload = JSON.stringify({ type: 'email.bounced', data: { to: 'a@b.test' } })

    const result = await rt
      .runPromise(Email.use((email) => email.delivery(payload, new Headers())))
      .finally(() => rt.dispose())

    expect(result).toBe('unverified')
  })

  test('a wrong signature is unverified', async () => {
    const rt = runtime({ RESEND_WEBHOOK_SECRET: secret, RESEND_API_KEY: 're_test' })
    const payload = JSON.stringify({ type: 'email.bounced', data: { to: 'a@b.test' } })

    const headers = new Headers({
      'svix-id': 'msg_1',
      'svix-timestamp': '1700000000',
      'svix-signature': 'v1,bm90LWEtc2lnbmF0dXJl',
    })

    const result = await rt
      .runPromise(Email.use((email) => email.delivery(payload, headers)))
      .finally(() => rt.dispose())

    expect(result).toBe('unverified')
  })

  test('a correctly signed bounce still names its address', async () => {
    const rt = runtime({ RESEND_WEBHOOK_SECRET: secret, RESEND_API_KEY: 're_test' })
    const payload = JSON.stringify({ type: 'email.bounced', data: { to: 'a@b.test' } })
    const timestamp = Math.floor(Date.now() / 1000).toString()

    const result = await rt
      .runPromise(
        Email.use((email) => email.delivery(payload, signed(payload, 'msg_1', timestamp))),
      )
      .finally(() => rt.dispose())

    expect(result).toEqual({ events: [{ kind: 'bounced', addresses: ['a@b.test'] }] })
  })

  test('a POST with no signature is answered 401', async () => {
    const rt = runtime({ RESEND_WEBHOOK_SECRET: secret, RESEND_API_KEY: 're_test' })

    const request = new Request('https://crm.test/api/webhooks/email', {
      method: 'POST',
      body: JSON.stringify({ type: 'email.bounced', data: { to: 'a@b.test' } }),
    })

    const response = await rt.runPromise(handleDelivery(request)).finally(() => rt.dispose())

    expect(response.status).toBe(401)
    expect(await response.text()).toBe('Invalid signature')
  })
})
