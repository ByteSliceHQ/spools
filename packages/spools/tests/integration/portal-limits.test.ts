import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'

import { Effect, Exit } from 'effect'

import { RateLimitSlot, storeRateLimits } from '../../src/adapters/rate-limits/store/server'
import { portalRoute } from '../../src/server/runtime/boundary'
import { type Hit, type Limit, RateLimiter } from '../../src/server/runtime/rate-limit'
import { db } from '../../src/testing/run'
import { onAll, servers, shutDown } from '../support/servers'
import {
  crewRequest,
  installWorld,
  installWorldCountingInDatabase,
  portalWorld,
  tokens,
} from './portal-world'

// Rate limits counted in the database (src/adapters/rate-limits/store), the
// same on every server: hits that race from several servers at once let
// exactly the limit through, never more, and never refuse one while a slot is
// free. On a Postgres store each server is a pool of its own
// (tests/support/servers.ts), so the hits meet only in the database.

portalWorld()

const SERVERS = 6

let keys = 0
const freshKey = () => `limits-${Date.now()}-${++keys}`

/** Every server hits the one key `each` times at once; says which went through. */
async function burst(key: string, limit: Limit, each: number): Promise<Hit[]> {
  const running = servers(SERVERS, storeRateLimits().layer)

  try {
    const exits = await onAll(
      running,
      RateLimiter.use((limiter) => limiter.hit('test', key, limit)),
      each,
    )

    return exits.map((exit) => {
      if (Exit.isFailure(exit)) {
        throw new Error(`a hit failed: ${String(exit.cause)}`)
      }

      return exit.value
    })
  } finally {
    await shutDown(running)
  }
}

const allowed = (hits: readonly Hit[]) => hits.filter((hit) => hit.allowed).length

describe('the database limiter, from many servers at once', () => {
  test('more hits than the limit: exactly the limit go through, the rest are told when to retry', async () => {
    const hits = await burst(freshKey(), { max: 5, windowMs: 60_000 }, 4)
    expect(hits).toHaveLength(SERVERS * 4)
    expect(allowed(hits)).toBe(5)

    for (const hit of hits.filter((h) => !h.allowed)) {
      expect(hit).toMatchObject({ allowed: false })
      expect(hit.allowed ? 0 : hit.retryAfter).toBeGreaterThan(0)
    }
  })

  test('a burst no larger than the limit all goes through: none is refused while a slot is free', async () => {
    for (let round = 0; round < 3; round++) {
      const hits = await burst(freshKey(), { max: SERVERS * 2, windowMs: 60_000 }, 2)
      expect(allowed(hits)).toBe(SERVERS * 2)
    }
  })

  test('slots used before the window began are taken again, by exactly the limit', async () => {
    const key = freshKey()
    const limit = { max: 4, windowMs: 60_000 }
    expect(allowed(await burst(key, limit, 2))).toBe(4)
    expect(allowed(await burst(key, limit, 2))).toBe(0)

    // The window moves on: every slot was last used before it began.
    const hashed = createHash('sha256').update(key).digest('hex')

    const moved = await db.update(
      RateLimitSlot,
      { where: { bucket: 'test', key: hashed } },
      { at: new Date(Date.now() - 61_000) },
    )

    expect(moved).toBe(4)

    // Now every slot is free again, and is changed (not made) by whoever takes it first.
    expect(allowed(await burst(key, limit, 3))).toBe(4)
    expect(await db.find(RateLimitSlot, { where: { bucket: 'test', key: hashed } })).toHaveLength(4)
  })

  test('a quota counted in amounts takes exactly what fits, in one row, and a refusal spends nothing', async () => {
    const key = freshKey()
    const bucket = `quota-${key}`
    const limit = { max: 10, windowMs: 86_400_000 }
    const running = servers(SERVERS, storeRateLimits({ rowsPerBucket: 1 }).layer)

    try {
      // Eighteen calls of 2 from six servers at once: exactly five fit in 10.
      const exits = await onAll(
        running,
        RateLimiter.use((limiter) => limiter.consume(bucket, key, 2, limit)),
        3,
      )

      const went = exits.filter((exit) => Exit.isSuccess(exit) && exit.value.allowed).length
      expect(went).toBe(5)

      const rows = await db.find(RateLimitSlot, { where: { bucket } })
      expect(rows).toHaveLength(1)
      expect(rows[0]?.used).toBe(10)

      // Over the cap of one row a bucket's slots may hold: a quota's counter is not held to it.
      const [one] = running

      const other = await one?.runPromise(
        RateLimiter.use((limiter) => limiter.consume(bucket, `${key}-b`, 7, limit)),
      )

      expect(other?.allowed).toBe(true)

      // More than is left is refused whole, and the counter stays as it was.
      const over = await one?.runPromise(
        RateLimiter.use((limiter) => limiter.consume(bucket, `${key}-b`, 4, limit)),
      )

      expect(over?.allowed).toBe(false)
      const left = await db.find(RateLimitSlot, { where: { bucket } })
      expect(left.map((row) => row.used).toSorted((a, b) => a - b)).toEqual([7, 10])
    } finally {
      await shutDown(running)
    }
  })

  test('a flood of new keys stops at the bucket’s cap, and rows past the window are swept', async () => {
    const bucket = `flood-${freshKey()}`
    const cap = 5
    const limit = { max: 3, windowMs: 60_000 }
    const running = servers(SERVERS, storeRateLimits({ rowsPerBucket: cap }).layer)
    let made = 0

    try {
      // Every server sends hits for keys nobody has sent before.
      const exits = await onAll(
        running,
        RateLimiter.use((limiter) => limiter.hit(bucket, `addr-${++made}`, limit)),
        3,
      )

      const went = exits.filter((exit) => Exit.isSuccess(exit) && exit.value.allowed).length
      const rows = (await db.find(RateLimitSlot, { where: { bucket } })).length

      // However many raced, the bucket holds no more than its cap, and every row is a hit let through.
      expect(rows).toBe(went)
      expect(rows).toBeLessThanOrEqual(cap)

      // Filled one by one, it takes new keys up to its cap and refuses the next, from any server.
      const [one] = running

      const hit = (key: string) =>
        one?.runPromise(RateLimiter.use((limiter) => limiter.hit(bucket, key, limit)))

      for (let at = rows; at < cap; at++) {
        expect((await hit(`addr-top-${at}`))?.allowed).toBe(true)
      }

      expect((await hit('addr-late'))?.allowed).toBe(false)
      expect(await db.find(RateLimitSlot, { where: { bucket } })).toHaveLength(cap)

      // The window moves on: rows past it count for nothing, so a new key goes through.
      await db.update(RateLimitSlot, { where: { bucket } }, { at: new Date(Date.now() - 61_000) })
      expect((await hit('addr-fresh'))?.allowed).toBe(true)

      // And they are swept by a new key's hit, once a second at most per bucket on an instance.
      await Bun.sleep(1100)
      expect((await hit('addr-fresh-2'))?.allowed).toBe(true)
      expect(await db.find(RateLimitSlot, { where: { bucket } })).toHaveLength(2)
    } finally {
      await shutDown(running)
    }
  })
})

describe('a portal on the database limiter', () => {
  test('a member past their limit is 429, however many requests race at once', async () => {
    await installWorldCountingInDatabase()

    try {
      const route = portalRoute('crew', 'test.limits', () =>
        Effect.succeed(Response.json({ ok: true })),
      )

      // The fixture allows 40 requests a minute.
      const answers = await Promise.all(
        Array.from({ length: 55 }, () =>
          route({ request: crewRequest('/x', { token: tokens.eve }), params: {} }),
        ),
      )

      const statuses = answers.map((r) => r.status)
      expect(statuses.filter((s) => s === 200)).toHaveLength(40)
      expect(statuses.filter((s) => s === 429)).toHaveLength(15)
    } finally {
      await installWorld()
    }
  })
})
