import { beforeEach, describe, expect, test } from 'bun:test'

import { Effect } from 'effect'

import { verifyToken } from '../../src/server/callers'
import * as api from '../../src/server/extension-api'
import { publicRoute } from '../../src/server/handlers'
import * as records from '../../src/server/records'
import { Tokens } from '../../src/server/runtime/tokens'
import { Vault } from '../../src/server/runtime/vault'
import { asSystem } from '../../src/server/scopes'
import { run } from '../../src/testing/run'
import {
  doorWorld,
  installWorld,
  installWorldCountingInDatabase,
  OUTSIDE_APP,
  outsideRequest,
  tokens,
  users,
} from './door-world'

// The pieces an app builds a door for outside callers from (docs/extending.md), and one door
// built from them in the order the docs give: address limit, token, per-user limit, who they are
// in the app's records, an explicit field allowlist, ownership, idempotency.

doorWorld()

/** A vault, so a repeat is answered with the first answer's body. */
const cipher = {
  encrypt: async (text: string) => `sealed:${Buffer.from(text).toString('base64')}`,
  decrypt: async (text: string) => Buffer.from(text.slice(7), 'base64').toString(),
}

beforeEach(async () => {
  await installWorld({ vault: Vault.layerTest(cipher) })
})

describe('a bearer token', () => {
  test('is read from the Authorization header, and nothing else is', () => {
    expect(api.bearerToken(new Headers({ authorization: 'Bearer abc.def' }))).toBe('abc.def')
    expect(api.bearerToken(new Headers({ authorization: 'Basic abc' }))).toBeNull()
    expect(api.bearerToken(new Headers({ authorization: 'Bearer a b' }))).toBeNull()
    expect(api.bearerToken(new Headers())).toBeNull()
  })

  test('is a user id only when issued to a front end the app names', async () => {
    const parties = [OUTSIDE_APP]
    expect(await api.verifyToken(tokens.ada, { authorizedParties: parties })).toBe(users.ada.id)
    expect(await api.verifyToken(tokens.adaElsewhere, { authorizedParties: parties })).toBeNull()
    expect(await api.verifyToken('made-up', { authorizedParties: parties })).toBeNull()
  })

  test('with no front end named, is taken only on a developer’s or a test’s server', async () => {
    const was = process.env['NODE_ENV']

    try {
      process.env['NODE_ENV'] = 'production'
      expect(await api.verifyToken(tokens.ada, { authorizedParties: [] })).toBeNull()
      process.env['NODE_ENV'] = 'test'
      expect(await api.verifyToken(tokens.ada, { authorizedParties: [] })).toBe(users.ada.id)
    } finally {
      process.env['NODE_ENV'] = was
    }
  })

  test("a server's own session tokens have no front end to name, and are taken in production", async () => {
    const own = Tokens.of({
      own: true,
      verify: (token) => Effect.succeed(token === 'mine' ? 'u1' : null),
    })

    const was = process.env['NODE_ENV']

    try {
      process.env['NODE_ENV'] = 'production'

      const check = (token: string) =>
        run(verifyToken(token, { authorizedParties: [] }).pipe(Effect.provideService(Tokens, own)))

      expect(await check('mine')).toBe('u1')
      expect(await check('made-up')).toBeNull()
    } finally {
      process.env['NODE_ENV'] = was
    }
  })
})

describe('a caller’s address', () => {
  test('is the one TRUST_PROXY says to trust, or null when it can’t be known', async () => {
    const headers = new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.2' })
    const was = process.env['TRUST_PROXY']

    try {
      delete process.env['TRUST_PROXY']
      expect(await api.callerAddress(headers)).toBeNull()
      process.env['TRUST_PROXY'] = '1'
      expect(await api.callerAddress(headers)).toBe('10.0.0.2')
      process.env['TRUST_PROXY'] = '2'
      expect(await api.callerAddress(headers)).toBe('203.0.113.9')
      process.env['TRUST_PROXY'] = '1abc'
      expect(await api.callerAddress(headers)).toBeNull()
      // Trusted, and the request names no address: still none to count by.
      process.env['TRUST_PROXY'] = '1'
      expect(await api.callerAddress(new Headers())).toBeNull()
    } finally {
      if (was === undefined) {
        delete process.env['TRUST_PROXY']
      } else {
        process.env['TRUST_PROXY'] = was
      }
    }
  })
})

describe('peeking at a limit', () => {
  test('says how long a key must wait, and counts nothing', async () => {
    const key = crypto.randomUUID()
    const limit = { max: 2, windowMs: 60_000 }

    for (let i = 0; i < 5; i++) {
      expect(await api.peekLimit('peek', key, limit)).toBe(0)
    }

    await api.hitLimit('peek', key, limit)
    await api.hitLimit('peek', key, limit)
    expect(await api.peekLimit('peek', key, limit)).toBeGreaterThan(0)
    expect((await api.hitLimit('peek', key, limit)).allowed).toBe(false)
    await expect(api.peekLimit('peek', key, { max: Number.NaN, windowMs: 1 })).rejects.toThrow()
  })

  test('counted in the database, says the same', async () => {
    await installWorldCountingInDatabase()

    try {
      const key = crypto.randomUUID()
      const limit = { max: 2, windowMs: 60_000 }
      expect(await api.peekLimit('peek', key, limit)).toBe(0)
      expect(await api.peekLimit('peek', key, limit)).toBe(0)
      await api.hitLimit('peek', key, limit)
      expect(await api.peekLimit('peek', key, limit)).toBe(0)
      await api.hitLimit('peek', key, limit)
      expect(await api.peekLimit('peek', key, limit)).toBeGreaterThan(0)
    } finally {
      await installWorld({ vault: Vault.layerTest(cipher) })
    }
  })
})

describe('change signals for a caller the app decided about', () => {
  test('a key the app’s own check refuses says nothing, as if it never changed', async () => {
    const mine = (
      await run(asSystem(records.createRecord('jobs', { name: 'Signals: mine' }, 'seed')))
    ).id

    const theirs = (
      await run(asSystem(records.createRecord('jobs', { name: 'Signals: theirs' }, 'seed')))
    ).id

    const keys = [`jobs:${mine}`, `jobs:${theirs}`]
    const mayRead = ({ recordId }: api.SignalKey) => recordId === mine
    const first = await api.changedSinceAs(keys, undefined, mayRead)
    expect(first.token.split('.')[1]).toBe('-')

    await run(asSystem(records.updateRecord('jobs', mine, { status: 'closed' })))
    await run(asSystem(records.updateRecord('jobs', theirs, { status: 'closed' })))

    const second = await api.changedSinceAs(keys, first.token, mayRead)
    expect(second.changed).toEqual([`jobs:${mine}`])

    // A check that throws says no.
    const broken = await api.changedSinceAs(keys, first.token, () => {
      throw new Error('down')
    })

    expect(broken.changed).toEqual([])
  })
})

/** Which job each outside caller looks after: the app's own records of who they are. */
const looksAfter = new Map<string, string>()

/** One door, built from the helpers in the docs' order. */
const door = publicRoute('outside.messages', async (request) => {
  const limit = { max: 2, windowMs: 60_000 }
  const address = await api.callerAddress(request.headers)
  const perAddress = { max: 50, windowMs: 60_000 }

  // No address to tell callers apart by (no TRUST_PROXY): the address limit is skipped, never
  // counted under one shared value. An over-limit address is refused before any work.
  if (address !== null) {
    if ((await api.peekLimit('outside:address', address, perAddress)) > 0) {
      return Response.json({ error: 'rate_limited' }, { status: 429 })
    }

    await api.hitLimit('outside:address', address, perAddress)
  }

  const token = api.bearerToken(request.headers)
  const userId = token && (await api.verifyToken(token, { authorizedParties: [OUTSIDE_APP] }))

  if (!userId) {
    return Response.json({ error: 'unauthorized' }, { status: 401 })
  }

  if (!(await api.hitLimit('outside:user', userId, limit)).allowed) {
    return Response.json({ error: 'rate_limited' }, { status: 429 })
  }

  const jobId = looksAfter.get(userId)

  if (!jobId) {
    return Response.json({ error: 'forbidden' }, { status: 403 })
  }

  return api.idempotent(
    request,
    { caller: api.verifiedCaller('outside', userId) },
    async (_again, body) => {
      const sent: { body?: unknown; job?: unknown } = JSON.parse(body)

      // Ownership: only the job this caller looks after.
      if (sent.job !== jobId) {
        return Response.json({ error: 'not_found' }, { status: 404 })
      }

      // An explicit allowlist: what is written, and what is answered.
      const made = await api.asSystem(() =>
        api.createRecord('messages', { body: String(sent.body), jobId }, null),
      )

      return Response.json({ id: made.id, body: made['body'] }, { status: 201 })
    },
  )
})

const post = (token: string | null, body: unknown, key?: string) =>
  door({ request: outsideRequest('/api/outside/messages', { token, body, key }) })

describe('a door built from the helpers', () => {
  test('refuses a missing or foreign token, a stranger, someone else’s job and a flood', async () => {
    const job = (await run(asSystem(records.createRecord('jobs', { name: 'Door: Ada' }, 'seed'))))
      .id

    const other = (await run(asSystem(records.createRecord('jobs', { name: 'Door: Ben' }, 'seed'))))
      .id

    looksAfter.set(users.ada.id, job)

    expect((await post(null, { job, body: 'x' })).status).toBe(401)
    expect((await post(tokens.adaElsewhere, { job, body: 'x' })).status).toBe(401)
    expect((await post(tokens.ben, { job, body: 'x' })).status).toBe(403)
    expect((await post(tokens.ada, { job: other, body: 'x' })).status).toBe(404)

    // Every request above that got as far as Ada counted: one more, and the next is refused.
    expect((await post(tokens.ada, { job, body: 'Hello' }, 'door-key-0001')).status).toBe(201)
    expect((await post(tokens.ada, { job, body: 'Again' })).status).toBe(429)
  })

  test('runs a write once per key, and answers the repeat with what the first answered', async () => {
    const job = (await run(asSystem(records.createRecord('jobs', { name: 'Door: once' }, 'seed'))))
      .id

    looksAfter.set(users.ada.id, job)

    const first = await post(tokens.ada, { job, body: 'Once' }, 'door-key-0002')
    const again = await post(tokens.ada, { job, body: 'Once' }, 'door-key-0002')
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await again.json()).toEqual(await first.json())

    const messages = await run(
      asSystem(records.listRecords({ objectKey: 'messages', where: { job } })),
    )

    expect(messages).toHaveLength(1)
  })
})
