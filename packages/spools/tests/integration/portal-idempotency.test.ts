import { beforeEach, describe, expect, test } from 'bun:test'

import { Effect, Exit } from 'effect'

import { apiRoute, portalRoute } from '../../src/server/handlers'
import { type Claim, PENDING_MS, replayable } from '../../src/server/idempotency'
import { Vault } from '../../src/server/runtime/vault'
import { IdempotentRequest } from '../../src/server/store/tables'
import { db, run } from '../../src/testing/run'
import { MANY_CONNECTIONS } from '../support/fixture-store'
import { onAll, servers, shutDown } from '../support/servers'
import {
  crewRequest,
  installWorld,
  portalWorld,
  SIGNED_IN_AS,
  tokens,
  users,
  worldSql,
} from './portal-world'

// A write sent with an Idempotency-Key runs once: the first answer below 500 is
// given again, a key used for another body is refused, a copy that arrives
// while the first runs is told to wait, and a failure lets the key go. On a
// Postgres store the copies that race are sent by servers of the test's own,
// each with its own pool (tests/support/servers.ts): they meet only in the database.

portalWorld()

let runs = 0
let answer: () => Response | Promise<Response> = () => Response.json({ ok: true })

const write = portalRoute('crew', 'test.write', async ({ body }) => {
  runs++
  const response = await answer()
  return response.status === 299 ? Response.json({ echo: JSON.parse(body) }) : response
})

const send = (
  key: string | undefined,
  body: unknown = { note: 'hi' },
  token: string = tokens.cara,
) => write({ request: crewRequest('/api/crew/log', { token, key, body }), params: {} })

let keys = 0
const freshKey = () => `key-${Date.now()}-${++keys}`

/** A vault for the tests: answers are kept with their bodies only when one seals them. */
const cipher = {
  encrypt: async (text: string) => `sealed:${Buffer.from(text).toString('base64')}`,
  decrypt: async (text: string) => Buffer.from(text.slice(7), 'base64').toString(),
}

beforeEach(async () => {
  runs = 0
  answer = () => Response.json({ ok: true, at: runs }, { status: 201 })
  await installWorld({ vault: Vault.layerTest(cipher) })
})

describe('a key', () => {
  test('runs the write once, and gives the first answer again with Idempotent-Replayed', async () => {
    const key = freshKey()
    const first = await send(key)
    expect(first.status).toBe(201)
    expect(first.headers.get('idempotent-replayed')).toBeNull()
    expect(await first.json()).toEqual({ ok: true, at: 1 })

    const again = await send(key)
    expect(again.status).toBe(201)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(again.headers.get('cache-control')).toBe('no-store')
    expect(await again.json()).toEqual({ ok: true, at: 1 })
    expect(runs).toBe(1)
  })

  test('without a key a write simply runs each time', async () => {
    await send(undefined)
    await send(undefined)
    expect(runs).toBe(2)
  })

  test('used for another body is 409 key_reused', async () => {
    const key = freshKey()
    await send(key, { note: 'one' })
    const other = await send(key, { note: 'two' })
    expect(other.status).toBe(409)
    expect(await other.json()).toEqual({ error: 'key_reused' })
    expect(runs).toBe(1)
  })

  test('belongs to its member: another member’s same key is theirs to use', async () => {
    const key = freshKey()
    await send(key)
    const eve = await send(key, { note: 'hi' }, tokens.eve)
    expect(eve.headers.get('idempotent-replayed')).toBeNull()
    expect(runs).toBe(2)
  })

  test('that is not one is 400', async () => {
    const response = await send('short')
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_idempotency_key' })
    expect(runs).toBe(0)
  })

  test('a copy that arrives while the first is still running is 409 in_progress with Retry-After', async () => {
    const key = freshKey()
    let release: () => void = () => undefined

    const held = new Promise<void>((resolve) => {
      release = resolve
    })

    answer = async () => {
      await held
      return Response.json({ ok: true }, { status: 201 })
    }

    const first = send(key)
    // Let the first claim the key and start.
    await Bun.sleep(50)
    const second = await send(key)
    expect(second.status).toBe(409)
    expect(second.headers.get('retry-after')).toBe('2')
    expect(await second.json()).toEqual({ error: 'in_progress' })

    release()
    expect((await first).status).toBe(201)
    expect((await send(key)).headers.get('idempotent-replayed')).toBe('true')
    expect(runs).toBe(1)
  })

  test('two claims at once: exactly one runs', async () => {
    const key = freshKey()

    answer = async () => {
      await Bun.sleep(30)
      return Response.json({ ok: true }, { status: 201 })
    }

    const answers = await Promise.all([send(key), send(key), send(key)])
    expect(answers.map((r) => r.status).toSorted()).toEqual([201, 409, 409])
    expect(runs).toBe(1)
  })

  test('two servers claiming at once: the database lets one in (the claim is the insert)', async () => {
    const claim = {
      caller: 'portal:crew:race',
      endpoint: 'POST /race',
      key: freshKey(),
      body: '{}',
    }

    let ran = 0

    const work = Effect.sync(() => {
      ran++
      return Response.json({ ok: true })
    }).pipe(Effect.delay('20 millis'))

    // Two programs, as two servers' requests would be, against the one table.
    const answers = await Promise.all([run(replayable(claim, work)), run(replayable(claim, work))])
    expect(answers.map((r) => r.status).toSorted()).toEqual([200, 409])
    expect(ran).toBe(1)
  })

  test('a request that fails with 500 or throws lets the key go, so the retry runs', async () => {
    const key = freshKey()
    answer = () => Response.json({ error: 'down' }, { status: 503 })
    expect((await send(key)).status).toBe(503)

    const original = console.error
    console.error = () => undefined

    try {
      answer = () => {
        throw new Error('boom')
      }

      expect((await send(key)).status).toBe(500)
    } finally {
      console.error = original
    }

    answer = () => Response.json({ ok: true }, { status: 201 })
    const retried = await send(key)
    expect(retried.status).toBe(201)
    expect(retried.headers.get('idempotent-replayed')).toBeNull()
    expect(runs).toBe(3)
  })

  test('a 4xx answer is kept like any other', async () => {
    const key = freshKey()
    answer = () => Response.json({ error: 'invalid' }, { status: 400 })
    await send(key)
    const again = await send(key)
    expect(again.status).toBe(400)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(runs).toBe(1)
  })

  test('a claim left behind by a server that stopped is taken over after a minute', async () => {
    const key = freshKey()

    await db.insert(IdempotentRequest, {
      caller: `portal:crew:${(await import('./portal-world')).ids.cara}:${users.cara.id}`,
      endpoint: 'POST /api/crew/log',
      key,
      fingerprint: 'left-behind',
      status: 0,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(Date.now() - PENDING_MS - 1000),
    })

    const response = await send(key)
    expect(response.status).toBe(201)
    expect(runs).toBe(1)
    expect((await send(key)).headers.get('idempotent-replayed')).toBe('true')
  })

  test('an answer past keeping is not given again: the key runs anew, and old answers are swept', async () => {
    const key = freshKey()
    const { ids } = await import('./portal-world')
    const caller = `portal:crew:${ids.cara}:${users.cara.id}`

    await db.insert(IdempotentRequest, {
      caller,
      endpoint: 'POST /api/crew/log',
      key,
      fingerprint: 'old',
      status: 201,
      answer: '{"old":true}',
      expiresAt: new Date(Date.now() - 1000),
    })

    await db.insert(IdempotentRequest, {
      caller,
      endpoint: 'POST /api/crew/other',
      key: freshKey(),
      fingerprint: 'old',
      status: 201,
      expiresAt: new Date(Date.now() - 1000),
    })

    const response = await send(key)
    expect(await response.json()).toEqual({ ok: true, at: 1 })

    const left = await db.find(IdempotentRequest, { where: { caller } })
    expect(left.every((row) => row.expiresAt.getTime() > Date.now())).toBe(true)
  })
})

describe('copies racing from several servers', () => {
  const SERVERS = 6
  const EACH = 3

  /** Runs one claim's work on every server at once; says the statuses and how many times the work ran. */
  const race = async (claim: Claim) => {
    let ran = 0
    let inside = 0
    let most = 0

    const work = Effect.sync(() => {
      ran++
      inside++
      most = Math.max(most, inside)
    }).pipe(
      // Long enough that every copy arrives while the first is still running.
      Effect.delay('150 millis'),
      Effect.tap(() => Effect.sync(() => inside--)),
      Effect.as(Response.json({ ok: true }, { status: 201 })),
    )

    const running = servers(SERVERS, Vault.none)

    try {
      const racing = onAll(running, replayable(claim, work), EACH)
      // Halfway through the first copy's work: who is connected to the world's database.
      await Bun.sleep(75)
      const connections = MANY_CONNECTIONS ? await connectedNow() : 0
      const exits = await racing
      const statuses = exits.map((exit) => (Exit.isSuccess(exit) ? exit.value.status : 0))
      return { statuses: statuses.toSorted(), ran, most, connections }
    } finally {
      await shutDown(running)
    }
  }

  /** How many connections the world's database has, but the one asking. */
  const connectedNow = async () => {
    const [row] = await worldSql().query<{ n: number }>(
      'select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()',
    )

    return row?.n ?? 0
  }

  /** What every copy was told when exactly one ran: one 201, and 409 for the rest. */
  const oneRan = [201, ...Array.from({ length: SERVERS * EACH - 1 }, () => 409)]

  const claimOf = (key: string): Claim => ({
    caller: 'portal:crew:racer',
    endpoint: 'POST /race',
    key,
    body: '{"n":1}',
  })

  test('a new key: exactly one copy runs, every other is in_progress', async () => {
    const outcome = await race(claimOf(freshKey()))
    expect(outcome).toMatchObject({ statuses: oneRan, ran: 1, most: 1 })
  })

  test('a claim left behind by a stopped server: exactly one takes it over', async () => {
    const claim = claimOf(freshKey())

    await db.insert(IdempotentRequest, {
      caller: claim.caller,
      endpoint: claim.endpoint,
      key: claim.key,
      fingerprint: 'left-behind',
      status: 0,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(Date.now() - PENDING_MS - 1000),
    })

    const outcome = await race(claim)
    expect(outcome).toMatchObject({ statuses: oneRan, ran: 1, most: 1 })

    const [row] = await db.find(IdempotentRequest, { where: { key: claim.key } })
    expect(row?.status).toBe(201)
  })

  test('an answer past keeping: exactly one runs the key anew', async () => {
    const claim = claimOf(freshKey())

    await db.insert(IdempotentRequest, {
      caller: claim.caller,
      endpoint: claim.endpoint,
      key: claim.key,
      fingerprint: 'old',
      status: 201,
      answer: '{"old":true}',
      expiresAt: new Date(Date.now() - 1000),
    })

    const outcome = await race(claim)
    expect(outcome).toMatchObject({ statuses: oneRan, ran: 1, most: 1 })
  })

  test.if(MANY_CONNECTIONS)(
    'on Postgres the copies were in the database at once, on many connections',
    async () => {
      const outcome = await race(claimOf(freshKey()))
      // Every server held a connection of its own while the first copy ran.
      expect(outcome.connections).toBeGreaterThanOrEqual(SERVERS)
    },
  )

  /** A promise to hold a copy's work on, and the way to let it go. */
  const gate = () => {
    let open: () => void = () => undefined

    const held = new Promise<void>((resolve) => {
      open = resolve
    })

    return { held, open }
  }

  const statusesOf = (exits: readonly Exit.Exit<Response, unknown>[]) =>
    exits.map((exit) => (Exit.isSuccess(exit) ? exit.value.status : 0)).toSorted()

  test('a running claim renewed on one server is taken over by none of the others', async () => {
    const claim = claimOf(freshKey())
    const slow = gate()
    const [first] = servers(1, Vault.none)
    const copies = servers(SERVERS, Vault.none)
    let ran = 0

    try {
      const running = first?.runPromise(
        replayable(
          claim,
          Effect.promise(() => slow.held).pipe(
            Effect.tap(() => Effect.sync(() => ran++)),
            Effect.as(Response.json({ ok: 'slow' }, { status: 201 })),
          ),
          { renewEvery: '20 millis' },
        ),
      )

      await Bun.sleep(40)

      // As if a minute had passed since the claim was made: only its renewal keeps it.
      await db.update(
        IdempotentRequest,
        { where: { key: claim.key } },
        { createdAt: new Date(Date.now() - PENDING_MS - 1000) },
      )

      await Bun.sleep(100)

      const exits = await onAll(
        copies,
        replayable(
          claim,
          Effect.sync(() => ran++).pipe(Effect.as(Response.json({ ok: 'copy' }, { status: 201 }))),
        ),
        EACH,
      )

      expect(statusesOf(exits)).toEqual(Array.from({ length: SERVERS * EACH }, () => 409))
      slow.open()
      expect((await running)?.status).toBe(201)
      expect(ran).toBe(1)
    } finally {
      slow.open()
      await shutDown([...copies, ...(first ? [first] : [])])
    }
  })

  test('a stopped server’s claim is taken over by exactly one, and its late failure releases only its own', async () => {
    const claim = claimOf(freshKey())
    const stalledWork = gate()
    const newWork = gate()
    const [stopped] = servers(1, Vault.none)
    const copies = servers(SERVERS, Vault.none)
    let ran = 0

    try {
      // Never renewed while the test runs: it is the server that stopped.
      const stalled = stopped?.runPromise(
        replayable(
          claim,
          Effect.promise(() => stalledWork.held).pipe(
            Effect.as(Response.json({ ok: 'late' }, { status: 503 })),
          ),
          { renewEvery: '1 hour' },
        ),
      )

      await Bun.sleep(40)

      await db.update(
        IdempotentRequest,
        { where: { key: claim.key } },
        { createdAt: new Date(Date.now() - PENDING_MS - 1000) },
      )

      const racing = onAll(
        copies,
        replayable(
          claim,
          Effect.promise(() => newWork.held).pipe(
            Effect.tap(() => Effect.sync(() => ran++)),
            Effect.as(Response.json({ ok: 'new' }, { status: 201 })),
          ),
        ),
        EACH,
      )

      await Bun.sleep(150)

      // The stopped server wakes and fails: it lets go of its own claim, which is no longer there.
      stalledWork.open()
      expect((await stalled)?.status).toBe(503)

      const pending = await db.find(IdempotentRequest, { where: { key: claim.key } })
      expect(pending).toHaveLength(1)
      expect(pending[0]?.status).toBe(0)

      newWork.open()
      expect(statusesOf(await racing)).toEqual(oneRan)
      expect(ran).toBe(1)

      const [row] = await db.find(IdempotentRequest, { where: { key: claim.key } })
      expect(row?.status).toBe(201)
    } finally {
      stalledWork.open()
      newWork.open()
      await shutDown([...copies, ...(stopped ? [stopped] : [])])
    }
  })
})

describe('kept answers', () => {
  test('are sealed by the vault, for their own row and caller', async () => {
    answer = () => Response.json({ secret: 'kept' }, { status: 201 })
    const key = freshKey()
    await send(key)

    const [row] = await db.find(IdempotentRequest, { where: { key } })
    expect(row?.sealed).toBe(true)
    expect(row?.answer).not.toContain('kept')

    const again = await send(key)
    expect(await again.json()).toEqual({ secret: 'kept' })

    // Moved to another caller (by someone who can write to the database), it opens for nobody.
    const { ids } = await import('./portal-world')

    await db.update(
      IdempotentRequest,
      { where: { key } },
      { caller: `portal:crew:${ids.eve}:${users.eve.id}` },
    )

    const original = console.error
    console.error = () => undefined

    try {
      const moved = await send(key, { note: 'hi' }, tokens.eve)
      expect(moved.status).toBe(500)
    } finally {
      console.error = original
    }
  })
})

describe('without a vault', () => {
  test('no body is kept: a repeat is the status, an empty body and what the body was', async () => {
    await installWorld()
    answer = () => Response.json({ secret: 'kept' }, { status: 201 })
    const key = freshKey()
    const first = await send(key)
    const text = await first.text()

    const [row] = await db.find(IdempotentRequest, { where: { key } })
    expect(row?.answer).toBeNull()
    expect(row?.sealed).toBe(false)
    expect(row?.answerDigest).toBe(new Bun.CryptoHasher('sha256').update(text).digest('hex'))

    const again = await send(key)
    expect(again.status).toBe(201)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(again.headers.get('idempotent-body')).toBe('withheld')
    expect(again.headers.get('idempotent-body-sha256')).toBe(row?.answerDigest ?? '')
    expect(await again.text()).toBe('')
    expect(runs).toBe(1)
  })
})

describe('what a key is for', () => {
  test('the query is part of the endpoint: the same key on ?a=1 and ?a=2 is two requests', async () => {
    const key = freshKey()

    const at = (query: string) =>
      write({
        request: crewRequest(`/api/crew/log?${query}`, { token: tokens.cara, key, body: {} }),
        params: {},
      })

    expect((await at('a=1')).headers.get('idempotent-replayed')).toBeNull()
    expect((await at('a=2')).headers.get('idempotent-replayed')).toBeNull()
    expect((await at('a=1')).headers.get('idempotent-replayed')).toBe('true')
    expect(runs).toBe(2)
  })

  test('the caller is the member and the sign-in both', async () => {
    const key = freshKey()
    await send(key)
    const [row] = await db.find(IdempotentRequest, { where: { key } })
    const { ids } = await import('./portal-world')
    expect(row?.caller).toBe(`portal:crew:${ids.cara}:${users.cara.id}`)
  })

  test('a running claim is renewed, so a slow request is not taken over', async () => {
    const claim = {
      caller: 'portal:crew:slow',
      endpoint: 'POST /slow',
      key: freshKey(),
      body: '{}',
    }

    let finish: () => void = () => undefined

    const held = new Promise<void>((resolve) => {
      finish = resolve
    })

    const slow = run(
      replayable(claim, Effect.promise(() => held).pipe(Effect.as(Response.json({ ok: 'slow' }))), {
        renewEvery: '20 millis',
      }),
    )

    await Bun.sleep(30)

    // As if a minute had passed since it was last renewed.
    await db.update(
      IdempotentRequest,
      { where: { key: claim.key } },
      { createdAt: new Date(Date.now() - PENDING_MS - 1000) },
    )

    await Bun.sleep(80)
    const copy = await run(replayable(claim, Effect.succeed(Response.json({ ok: 'copy' }))))
    expect(copy.status).toBe(409)
    expect(await copy.json()).toEqual({ error: 'in_progress' })

    finish()
    expect(await (await slow).json()).toEqual({ ok: 'slow' })
  })

  test('a request whose claim was taken over neither answers nor lets go of the new one', async () => {
    const claim = { caller: 'portal:crew:taken', endpoint: 'POST /t', key: freshKey(), body: '{}' }
    let finish: () => void = () => undefined

    const held = new Promise<void>((resolve) => {
      finish = resolve
    })

    // Never renewed while the test runs: it is the server that stopped.
    const stalled = run(
      replayable(
        claim,
        Effect.promise(() => held).pipe(Effect.as(Response.json({ ok: 'late' }, { status: 503 }))),
        { renewEvery: '1 hour' },
      ),
    )

    await Bun.sleep(30)

    await db.update(
      IdempotentRequest,
      { where: { key: claim.key } },
      { createdAt: new Date(Date.now() - PENDING_MS - 1000) },
    )

    let finishNew: () => void = () => undefined

    const newHeld = new Promise<void>((resolve) => {
      finishNew = resolve
    })

    const taken = run(
      replayable(
        claim,
        Effect.promise(() => newHeld).pipe(
          Effect.as(Response.json({ ok: 'new' }, { status: 201 })),
        ),
      ),
    )

    await Bun.sleep(30)

    // The first one ends with a failure, which lets go of its key: of its own claim, which is gone.
    finish()
    expect((await stalled).status).toBe(503)
    expect(await db.find(IdempotentRequest, { where: { key: claim.key } })).toHaveLength(1)

    finishNew()
    expect((await taken).status).toBe(201)

    const [row] = await db.find(IdempotentRequest, { where: { key: claim.key } })
    expect(row?.status).toBe(201)
  })
})

describe('apiRoute', () => {
  test('takes the same option for teammates', async () => {
    let ran = 0

    const route = apiRoute(
      'test.staff',
      () => {
        ran++
        return Response.json({ ran }, { status: 201 })
      },
      { idempotency: {} },
    )

    const request = () =>
      new Request('https://crm.fitout.example/api/staff', {
        method: 'POST',
        headers: { [SIGNED_IN_AS]: users.olive.id, 'idempotency-key': 'staff-key-0001' },
        body: '{}',
      })

    await route({ request: request(), params: {} })
    const again = await route({ request: request(), params: {} })
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(await again.json()).toEqual({ ran: 1 })
    expect(ran).toBe(1)
  })
})
