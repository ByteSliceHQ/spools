import { beforeEach, describe, expect, test } from 'bun:test'

import { type Duration, Effect, Exit } from 'effect'

import * as api from '../../src/server/extension-api'
import { apiRoute } from '../../src/server/handlers'
import { type Claim, KEEP_BODY_BYTES, PENDING_MS, replayable } from '../../src/server/idempotency'
import type { AppServices } from '../../src/server/runtime/app'
import { DatabaseError } from '../../src/server/runtime/errors'
import { Vault } from '../../src/server/runtime/vault'
import { Store } from '../../src/server/store/store'
import { IdempotentRequest } from '../../src/server/store/tables'
import { db, run } from '../../src/testing/run'
import { MANY_CONNECTIONS } from '../support/fixture-store'
import { onAll, servers, shutDown } from '../support/servers'
import {
  doorWorld,
  installWorld,
  outsideRequest,
  SIGNED_IN_AS,
  users,
  worldSql,
} from './door-world'

// A write sent with an Idempotency-Key runs once (`idempotent` in @swirls/spools/extensions, and
// `apiRoute`'s option): the first answer below 500 is given again, a key used for another body is
// refused, a copy that arrives while the first runs is told to wait, and a failure lets the key
// go. On a Postgres store the copies that race are sent by servers of the test's own, each with
// its own pool (tests/support/servers.ts): they meet only in the database.

doorWorld()

let runs = 0
let answer: () => Response | Promise<Response> = () => Response.json({ ok: true })

/** The app's own endpoint: its caller is the verified user id, and its work runs once per key. */
const write = (request: Request, caller: string): Promise<Response> =>
  api
    .idempotent(
      request,
      { caller: api.verifiedCaller('outside', caller) },
      async (_again, body) => {
        runs++
        const response = await answer()
        return response.status === 299 ? Response.json({ echo: JSON.parse(body) }) : response
      },
    )
    // What the app's route answers when its work throws.
    .catch(() => Response.json({ error: 'server_error' }, { status: 500 }))

const send = (
  key: string | undefined,
  body: unknown = { note: 'hi' },
  caller: string = users.ada.id,
) => write(outsideRequest('/api/outside/log', { key, body }), caller)

/** The caller a key of `send` is kept under. */
const adaCaller = `app:outside:${users.ada.id}`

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

  test('belongs to its caller: another caller’s same key is theirs to use', async () => {
    const key = freshKey()
    await send(key)
    const ben = await send(key, { note: 'hi' }, users.ben.id)
    expect(ben.headers.get('idempotent-replayed')).toBeNull()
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
      caller: 'app:race',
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
      caller: adaCaller,
      endpoint: 'POST /api/outside/log',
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
    const caller = adaCaller

    await db.insert(IdempotentRequest, {
      caller,
      endpoint: 'POST /api/outside/log',
      key,
      fingerprint: 'old',
      status: 201,
      answer: '{"old":true}',
      expiresAt: new Date(Date.now() - 1000),
    })

    await db.insert(IdempotentRequest, {
      caller,
      endpoint: 'POST /api/outside/other',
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

    // The copy that runs holds its work until every other copy has had its answer, so each of
    // them arrives while it is still running however slow the machine is. A copy that never
    // answers lets it go after a while, and the statuses then say what went wrong.
    let answered = 0
    let letGo: () => void = () => undefined

    const others = new Promise<void>((resolve) => {
      letGo = resolve
    })

    const patience = setTimeout(letGo, 20_000)

    const work = Effect.sync(() => {
      ran++
      inside++
      most = Math.max(most, inside)
    }).pipe(
      // Long enough to ask who is connected while it runs.
      Effect.delay('150 millis'),
      Effect.tap(() => Effect.promise(() => others)),
      Effect.tap(() => Effect.sync(() => inside--)),
      Effect.as(Response.json({ ok: true }, { status: 201 })),
    )

    const copy = replayable(claim, work).pipe(
      Effect.onExit(() =>
        Effect.sync(() => {
          answered++

          if (answered >= SERVERS * EACH - 1) {
            letGo()
          }
        }),
      ),
    )

    const running = servers(SERVERS, Vault.none)

    try {
      const racing = onAll(running, copy, EACH)
      // Halfway through the first copy's work: who is connected to the world's database.
      await Bun.sleep(75)
      const connections = MANY_CONNECTIONS ? await connectedNow() : 0
      const exits = await racing
      const statuses = exits.map((exit) => (Exit.isSuccess(exit) ? exit.value.status : 0))
      return { statuses: statuses.toSorted(), ran, most, connections }
    } finally {
      clearTimeout(patience)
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
    caller: 'app:racer',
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

      /** Waits, however busy the machine, until the claim's row is as `ready` says. */
      const until = async (ready: (rows: { createdAt: Date }[]) => boolean) => {
        for (let tries = 0; tries < 500; tries++) {
          if (ready(await db.find(IdempotentRequest, { where: { key: claim.key } }))) {
            return
          }

          await Bun.sleep(10)
        }

        throw new Error('the claim never got there')
      }

      // The stopped server has made its claim.
      await until((rows) => rows.length === 1)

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

      // One copy has taken the stale claim over: its row is fresh again.
      await until((rows) =>
        rows.some((row) => new Date(row.createdAt).getTime() > Date.now() - PENDING_MS / 2),
      )

      // The stopped server wakes and fails: it lets go of its own claim, which is no longer there.
      stalledWork.open()
      expect((await stalled)?.status).toBe(503)

      const pending = await db.find(IdempotentRequest, { where: { key: claim.key } })
      expect(pending).toHaveLength(1)
      expect(pending[0]?.status).toBe(0)

      newWork.open()

      // One copy ran it; every other was told it was running, or (arriving after it was done, on a
      // slow machine) given its answer again. None ran it a second time.
      const answers = (await racing).flatMap((exit) =>
        Exit.isSuccess(exit)
          ? [exit.value.headers.get('idempotent-replayed') ? 'replayed' : exit.value.status]
          : ['failed'],
      )

      expect(answers.filter((answer) => answer === 201)).toHaveLength(1)
      expect(answers.every((answer) => [201, 409, 'replayed'].includes(answer))).toBe(true)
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
    await db.update(
      IdempotentRequest,
      { where: { key } },
      { caller: `app:outside:${users.ben.id}` },
    )

    const moved = await send(key, { note: 'hi' }, users.ben.id)
    expect(moved.headers.get('idempotent-body')).toBe('withheld')
    expect(await moved.text()).not.toContain('kept')
  })
})

describe('a kept answer changed in the database', () => {
  test('is not given, and the work is not run again', async () => {
    answer = () => Response.json({ secret: 'kept' }, { status: 201 })
    const key = freshKey()
    await send(key)
    const before = runs

    // By someone who can write to the database: another answer's text, or anything at all.
    for (const tampered of ['sealed:not-what-was-sealed', '{"secret":"forged"}', '']) {
      await db.update(IdempotentRequest, { where: { key } }, { answer: tampered })

      const again = await send(key)
      expect(again.status).toBe(201)
      expect(again.headers.get('idempotent-replayed')).toBe('true')
      expect(again.headers.get('idempotent-body')).toBe('withheld')
      expect(await again.text()).not.toContain('forged')
    }

    // An answer marked as kept in the clear is not given either.
    await db.update(
      IdempotentRequest,
      { where: { key } },
      { answer: '{"secret":"forged"}', sealed: false },
    )

    const clear = await send(key)
    expect(clear.status).toBe(201)
    expect(clear.headers.get('idempotent-body')).toBe('withheld')
    expect(await clear.text()).not.toContain('forged')

    expect(runs).toBe(before)
  })
})

describe('without a vault', () => {
  test('no body is kept: a repeat is the status, a fixed body that says so and what the body was', async () => {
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
    expect(again.headers.get('content-type')).toBe('application/json')
    expect(await again.json()).toEqual({ replayed: true, body: 'withheld' })
    expect(runs).toBe(1)
  })
})

describe('once the work is done', () => {
  /** A store whose idempotency writes do what `change` says: fail, die or go through. */
  const storeWhose = (change: (changes: Record<string, unknown>) => 'fail' | 'die' | 'go') =>
    Effect.gen(function* () {
      const real = yield* Store

      return Store.of({
        ...real,
        // Decided each time it runs, as a database's answer is: a retry asks again.
        update: (table, which, changes) =>
          Effect.suspend(() => {
            const what = table === IdempotentRequest ? change(changes) : 'go'

            return what === 'fail'
              ? Effect.fail(new DatabaseError({ cause: 'the database went away' }))
              : what === 'die'
                ? Effect.die(new Error('a bug'))
                : real.update(table, which, changes)
          }),
      })
    })

  const claimOf = (): Claim => ({
    caller: 'app:after',
    endpoint: 'POST /after',
    key: freshKey(),
    body: '{}',
  })

  /** Runs `program` with the store `broken` makes in place of the real one. */
  const withStore = <A, E>(
    broken: ReturnType<typeof storeWhose>,
    program: Effect.Effect<A, E, AppServices>,
  ) => run(Effect.provideServiceEffect(program, Store, broken))

  test('a vault that breaks while sealing: the caller still gets the answer, and a repeat a withheld one', async () => {
    const broken = {
      encrypt: () => Promise.reject(new Error('the vault broke')),
      decrypt: async (text: string) => text,
    }

    await installWorld({ vault: Vault.layerTest(broken) })
    const original = console.error
    console.error = () => undefined

    try {
      const key = freshKey()
      expect((await send(key)).status).toBe(201)
      const again = await send(key)
      expect(again.headers.get('idempotent-body')).toBe('withheld')
      expect(runs).toBe(1)
    } finally {
      console.error = original
    }
  })

  test('a body still streaming, or too large to keep, is withheld, and the caller gets it whole', async () => {
    let ran = 0
    const claim = claimOf()

    const streaming = Effect.sync(() => {
      ran++

      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode('data: one\n\n'))
          // Never closed: an event stream.
        },
      })

      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/plain' } })
    })

    const started = Date.now()
    const first = await run(replayable(claim, streaming))
    expect(first.status).toBe(200)
    // Known for a stream at once: nothing waits on a clock to decide it.
    expect(Date.now() - started).toBeLessThan(1000)

    const again = await run(replayable(claim, streaming))
    expect(again.headers.get('idempotent-body')).toBe('withheld')
    expect(ran).toBe(1)

    const big = claimOf()
    const text = 'x'.repeat(KEEP_BODY_BYTES + 1)

    const whole = await run(
      replayable(
        big,
        Effect.sync(() => new Response(text)),
      ),
    )

    expect((await whole.text()).length).toBe(text.length)

    const [row] = await db.find(IdempotentRequest, { where: { key: big.key } })
    expect(row?.answer).toBeNull()
    expect(row?.status).toBe(200)
  })

  test('a small body that says its length is kept, however slowly it comes', async () => {
    let ran = 0
    const claim = claimOf()
    const parts = ['{"ok":', 'true}'].map((part) => new TextEncoder().encode(part))
    const length = parts.reduce((sum, part) => sum + part.byteLength, 0)

    const slow = Effect.sync(() => {
      ran++

      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          controller.enqueue(parts[0] ?? new Uint8Array())

          // Slower than any clock a busy machine could lose a race to.
          setTimeout(() => {
            controller.enqueue(parts[1] ?? new Uint8Array())
            controller.close()
          }, 2500)
        },
      })

      return new Response(body, {
        status: 201,
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(length) },
      })
    })

    expect((await run(replayable(claim, slow))).status).toBe(201)
    const again = await run(replayable(claim, slow))
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(again.headers.get('idempotent-body')).toBeNull()
    expect(await again.json()).toEqual({ ok: true })
    expect(ran).toBe(1)
  }, 10_000)

  test('a JSON answer built in memory is kept, while the server is too busy to run a timer', async () => {
    const claim = claimOf()

    // The server is stuck on other work for longer than any wait on a clock, as a loaded one is.
    const busy = Effect.sync(() => {
      setTimeout(() => Bun.sleepSync(2500), 0)
      return Response.json({ saved: true }, { status: 201 })
    })

    expect((await run(replayable(claim, busy))).status).toBe(201)
    const again = await run(replayable(claim, busy))
    expect(again.headers.get('idempotent-body')).toBeNull()
    expect(await again.json()).toEqual({ saved: true })
  }, 10_000)

  test('a store that fails to keep the answer a few times is tried again, and the change is never made twice', async () => {
    let failures = 2
    let ran = 0
    const claim = claimOf()

    const flaky = storeWhose((changes) =>
      'status' in changes && changes['status'] !== 0 && failures-- > 0 ? 'fail' : 'go',
    )

    const work = Effect.sync(() => {
      ran++
      return Response.json({ ok: true }, { status: 201 })
    })

    expect((await withStore(flaky, replayable(claim, work))).status).toBe(201)
    expect((await run(replayable(claim, work))).headers.get('idempotent-replayed')).toBe('true')
    expect(ran).toBe(1)
  })

  test('a store that can’t keep the answer at all: the caller still gets it, not a 500', async () => {
    const claim = claimOf()
    const original = console.error
    console.error = () => undefined

    try {
      const down = storeWhose((changes) => ('status' in changes ? 'die' : 'go'))

      const answered = await withStore(
        down,
        replayable(claim, Effect.succeed(Response.json({ ok: true }, { status: 201 }))),
      )

      expect(answered.status).toBe(201)
    } finally {
      console.error = original
    }
  })

  test('a renewal that breaks neither ends nor interrupts the work', async () => {
    const claim = claimOf()

    const renewalDies = storeWhose((changes) =>
      Object.keys(changes).length === 1 && 'createdAt' in changes ? 'die' : 'go',
    )

    const slow = Effect.sleep('120 millis').pipe(
      Effect.as(Response.json({ ok: 'slow' }, { status: 201 })),
    )

    const answered = await withStore(
      renewalDies,
      replayable(claim, slow, { renewEvery: '10 millis' }),
    )

    expect(answered.status).toBe(201)
    expect(await answered.json()).toEqual({ ok: 'slow' })
  })
})

describe('what a key is for', () => {
  test('the query is part of the endpoint: the same key on ?a=1 and ?a=2 is two requests', async () => {
    const key = freshKey()

    const at = (query: string) =>
      write(outsideRequest(`/api/outside/log?${query}`, { key, body: {} }), users.ada.id)

    expect((await at('a=1')).headers.get('idempotent-replayed')).toBeNull()
    expect((await at('a=2')).headers.get('idempotent-replayed')).toBeNull()
    expect((await at('a=1')).headers.get('idempotent-replayed')).toBe('true')
    expect(runs).toBe(2)
  })

  test('the caller is the app’s, kept apart from the framework’s, and must be one', async () => {
    const key = freshKey()
    await send(key)
    const [row] = await db.find(IdempotentRequest, { where: { key } })
    expect(row?.caller).toBe(adaCaller)

    // The same key from a teammate's apiRoute (`staff:<id>`) is never the app's caller's.
    expect(row?.caller.startsWith('staff:')).toBe(false)

    // Only a caller `verifiedCaller` made: an empty part, a separator inside one, or no id is refused.
    expect(() => api.verifiedCaller('outside', '')).toThrow()
    expect(() => api.verifiedCaller('outside', 'a:b')).toThrow()
    expect(() => api.verifiedCaller('out side', 'a')).toThrow()

    expect(String(api.verifiedCaller('outside', users.ada.id, 'rec_1'))).toBe(
      `outside:${users.ada.id}:rec_1`,
    )

    // And at runtime, for a caller that only claims to be one: a plain user id is no caller.
    const plain: unknown = users.ada.id

    await expect(
      api.idempotent(
        outsideRequest('/x', { key, body: {} }),
        { caller: plain as api.VerifiedCaller },
        async () => Response.json({}),
      ),
    ).rejects.toThrow()
  })

  test('a running claim is renewed, so a slow request is not taken over', async () => {
    const claim = {
      caller: 'app:slow',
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
    const claim = { caller: 'app:taken', endpoint: 'POST /t', key: freshKey(), body: '{}' }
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

describe('a route’s own numbers', () => {
  test('a `bodyLimit` or `keepFor` that isn’t one fails the request, and never reads or keeps without a bound', async () => {
    const original = console.error
    console.error = () => undefined

    try {
      const unbounded = api.idempotent(
        outsideRequest('/nan', { body: {} }),
        { caller: api.verifiedCaller('outside', users.ada.id), bodyLimit: Number.NaN },
        async () => Response.json({ ok: true }),
      )

      await expect(unbounded).rejects.toThrow()

      for (const keepFor of [0, -5, 'nonsense' as Duration.Input]) {
        const claim = {
          caller: 'app:keep',
          endpoint: 'POST /k',
          key: freshKey(),
          body: '{}',
        }

        const exit = await run(
          Effect.exit(replayable(claim, Effect.succeed(Response.json({})), { keepFor })),
        ).catch(() => null)

        expect(exit === null || Exit.isFailure(exit)).toBe(true)
      }
    } finally {
      console.error = original
    }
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

test("a repeat by a caller whose access has changed gets the first answer's status and not its body", async () => {
  const claim = { caller: 'app:narrowed', endpoint: 'POST /narrowed', key: freshKey(), body: '{}' }
  const work = Effect.sync(() => Response.json({ secret: 'north' }, { status: 201 }))

  expect((await run(replayable({ ...claim, access: 'north' }, work))).status).toBe(201)

  // The same access: the answer as it was.
  const same = await run(replayable({ ...claim, access: 'north' }, work))
  expect(await same.json()).toEqual({ secret: 'north' })

  // Narrowed since: the change was made once, and what it showed is withheld.
  const narrowed = await run(replayable({ ...claim, access: 'none' }, work))
  expect(narrowed.status).toBe(201)
  expect(narrowed.headers.get('idempotent-replayed')).toBe('true')
  expect(narrowed.headers.get('idempotent-body')).toBe('withheld')
  expect(await narrowed.text()).not.toContain('north')
})
