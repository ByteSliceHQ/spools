import { describe, expect, test } from 'bun:test'

import { PGlite } from '@electric-sql/pglite'
import { Effect, Layer } from 'effect'
import { TestClock } from 'effect/testing'

import { pglite } from '../../src/adapters/database/pglite/server'
import { memoryRateLimits } from '../../src/adapters/rate-limits/memory/server'
import { RateLimitSlot, storeRateLimits } from '../../src/adapters/rate-limits/store/server'
import { httpLayer } from '../../src/server/runtime/http'
import { memoryLimiter, RateLimiter } from '../../src/server/runtime/rate-limit'
import { schemaSql } from '../../src/server/store/schema-sql'
import { Store } from '../../src/server/store/store'
import { testRuntime } from '../../src/testing/run'

// The rate limiter port: a sliding window, kept in memory per instance, or in
// the database the same on every instance.

const limit = { max: 3, windowMs: 60_000 }

describe('in memory', () => {
  const rt = () => testRuntime(Layer.mergeAll(RateLimiter.memory, TestClock.layer()))

  test('lets the limit through in any window, then says how long until one more would go', async () => {
    const answers = await rt().runPromise(
      Effect.gen(function* () {
        const limiter = yield* RateLimiter
        const seen = []

        for (let i = 0; i < 3; i++) {
          seen.push(yield* limiter.hit('b', 'k', limit))
          yield* TestClock.adjust('10 seconds')
        }

        // 30 s in: the first hit leaves the window at 60 s.
        seen.push(yield* limiter.hit('b', 'k', limit))
        // Another key, another count.
        seen.push(yield* limiter.hit('b', 'other', limit))
        yield* TestClock.adjust('31 seconds')
        seen.push(yield* limiter.hit('b', 'k', limit))
        return seen
      }),
    )

    expect(answers).toEqual([
      { allowed: true },
      { allowed: true },
      { allowed: true },
      { allowed: false, retryAfter: 30 },
      { allowed: true },
      { allowed: true },
    ])
  })

  test('`wait` counts nothing, `record` counts whatever the limit', async () => {
    const answers = await rt().runPromise(
      Effect.gen(function* () {
        const limiter = yield* RateLimiter
        const before = yield* limiter.wait('f', 'addr', limit)

        for (let i = 0; i < 5; i++) {
          yield* limiter.record('f', 'addr', limit)
        }

        return [before, yield* limiter.wait('f', 'addr', limit)]
      }),
    )

    expect(answers[0]).toBe(0)
    expect(answers[1]).toBeGreaterThan(0)
  })

  test('keeps a bounded number of keys, dropping the longest idle', () => {
    const limiter = memoryLimiter(2)

    const result = Effect.runSync(
      Effect.gen(function* () {
        yield* limiter.hit('b', 'one', { max: 1, windowMs: 60_000 })
        yield* limiter.hit('b', 'two', { max: 1, windowMs: 60_000 })
        yield* limiter.hit('b', 'three', { max: 1, windowMs: 60_000 })
        // `one` was dropped, so it is let through again: a flood of keys costs memory for none.
        return yield* limiter.hit('b', 'one', { max: 1, windowMs: 60_000 })
      }),
    )

    expect(result).toEqual({ allowed: true })
  })

  test('a quota takes what fits whole, refuses the rest spending nothing, and starts again each window', async () => {
    const answers = await rt().runPromise(
      Effect.gen(function* () {
        const limiter = yield* RateLimiter
        const day = { max: 10, windowMs: 86_400_000 }

        const seen = [
          yield* limiter.consume('q', 'k', 6, day),
          yield* limiter.consume('q', 'k', 5, day),
          yield* limiter.consume('q', 'k', 4, day),
          yield* limiter.consume('q', 'other', 10, day),
        ]

        yield* TestClock.adjust('1 day')
        seen.push(yield* limiter.consume('q', 'k', 10, day))
        return seen.map((hit) => hit.allowed)
      }),
    )

    expect(answers).toEqual([true, false, true, true, true])
  })

  test('refuses a limit, window or amount that isn’t a whole number above 0, and counts nothing for it', async () => {
    const answers = await rt().runPromise(
      Effect.gen(function* () {
        const limiter = yield* RateLimiter
        const day = { max: 10, windowMs: 86_400_000 }
        const refused = []

        for (const amount of [Number.NaN, -1, 0, 1.5, Number.POSITIVE_INFINITY]) {
          refused.push((yield* Effect.flip(limiter.consume('q', 'k', amount, day)))._tag)
        }

        refused.push((yield* Effect.flip(limiter.hit('h', 'k', { max: 0, windowMs: 1000 })))._tag)

        refused.push(
          (yield* Effect.flip(limiter.hit('h', 'k', { max: 3, windowMs: Number.NaN })))._tag,
        )

        // The quota is as it was: 10 still fits, and 1 more doesn't.
        return {
          refused,
          after: [
            (yield* limiter.consume('q', 'k', 10, day)).allowed,
            (yield* limiter.consume('q', 'k', 1, day)).allowed,
          ],
        }
      }),
    )

    expect(answers.refused.every((tag) => tag === 'Invalid')).toBe(true)
    expect(answers.refused).toHaveLength(7)
    expect(answers.after).toEqual([true, false])
  })

  test('is what a Spool gets unless it chooses another', () => {
    expect(memoryRateLimits().layer).toBe(RateLimiter.memory)
  })
})

describe('in the database', () => {
  const made = async (options: Parameters<typeof storeRateLimits>[0] = {}) => {
    const client = await PGlite.create()

    for (const statement of schemaSql([RateLimitSlot])) {
      await client.exec(statement)
    }

    const store = pglite({ client }).layer

    return testRuntime(
      Layer.mergeAll(
        Layer.provideMerge(storeRateLimits(options).layer, store),
        TestClock.layer(),
      ).pipe(Layer.provide(httpLayer())),
    )
  }

  test('lets the limit through in any window, refuses past it with when to try again', async () => {
    const rt = await made()

    const answers = await rt.runPromise(
      Effect.gen(function* () {
        const limiter = yield* RateLimiter
        const seen = []

        for (let i = 0; i < 3; i++) {
          seen.push(yield* limiter.hit('b', 'user_1', limit))
          yield* TestClock.adjust('10 seconds')
        }

        seen.push(yield* limiter.hit('b', 'user_1', limit))
        seen.push(yield* limiter.hit('b', 'user_other', limit))
        yield* TestClock.adjust('31 seconds')
        seen.push(yield* limiter.hit('b', 'user_1', limit))
        // The slot just taken was the oldest's: the next frees ten seconds on.
        seen.push(yield* limiter.hit('b', 'user_1', limit))
        return { seen, slots: yield* (yield* Store).count(RateLimitSlot) }
      }),
    )

    expect(answers.seen).toEqual([
      { allowed: true },
      { allowed: true },
      { allowed: true },
      { allowed: false, retryAfter: 30 },
      { allowed: true },
      { allowed: true },
      { allowed: false, retryAfter: 9 },
    ])

    // A key holds no more rows than its limit.
    expect(answers.slots).toBe(4)
  })

  test('hits racing each other let exactly the limit through, never more and never none', async () => {
    const rt = await made()

    const answers = await rt.runPromise(
      Effect.forEach(
        Array.from({ length: 10 }, (_, i) => i),
        () => RateLimiter.use((limiter) => limiter.hit('race', 'user_2', limit)),
        { concurrency: 'unbounded' },
      ),
    )

    expect(answers.filter((a) => a.allowed).length).toBe(3)
  })

  test('`wait` and `record` count failures as `hit` counts hits', async () => {
    const rt = await made()

    const waits = await rt.runPromise(
      Effect.gen(function* () {
        const limiter = yield* RateLimiter
        const before = yield* limiter.wait('f', 'addr', limit)

        for (let i = 0; i < 5; i++) {
          yield* limiter.record('f', 'addr', limit)
        }

        return [before, yield* limiter.wait('f', 'addr', limit)]
      }),
    )

    expect(waits[0]).toBe(0)
    expect(waits[1]).toBe(60)
  })

  test('a flood of new keys can’t grow the table past its cap; rows past the window are swept', async () => {
    const rt = await made({ rowsPerBucket: 3 })

    const seen = await rt.runPromise(
      Effect.gen(function* () {
        const limiter = yield* RateLimiter
        const store = yield* Store
        const answers = []

        for (const address of ['a', 'b', 'c', 'd']) {
          answers.push((yield* limiter.hit('flood', address, limit)).allowed)
        }

        // A full bucket makes no new row for anyone, a key already counted included; a failure is not kept.
        answers.push((yield* limiter.hit('flood', 'a', limit)).allowed)
        yield* limiter.record('flood', 'e', limit)
        const full = yield* store.count(RateLimitSlot, { where: { bucket: 'flood' } })

        // Once the window has passed, a new key's first hit sweeps the bucket and is counted.
        yield* TestClock.adjust('61 seconds')
        answers.push((yield* limiter.hit('flood', 'f', limit)).allowed)
        const swept = yield* store.count(RateLimitSlot, { where: { bucket: 'flood' } })

        return { answers, full, swept }
      }),
    )

    expect(seen.answers).toEqual([true, true, true, false, false, true])
    expect(seen.full).toBe(3)
    expect(seen.swept).toBe(1)
  })

  test('refuses an amount that isn’t a whole number above 0 before the database is asked', async () => {
    const rt = await made()

    const outcome = await rt.runPromise(
      Effect.gen(function* () {
        const limiter = yield* RateLimiter
        const day = { max: 10, windowMs: 86_400_000 }
        const tag = (yield* Effect.flip(limiter.consume('qn', 'k', Number.NaN, day)))._tag
        return {
          tag,
          rows: yield* (yield* Store).count(RateLimitSlot, { where: { bucket: 'qn' } }),
        }
      }),
    )

    expect(outcome).toEqual({ tag: 'Invalid', rows: 0 })
  })

  test('keeps no address or user id, only a hash of it', async () => {
    const rt = await made()

    const rows = await rt.runPromise(
      Effect.gen(function* () {
        yield* (yield* RateLimiter).record('f', '203.0.113.9', limit)
        return yield* (yield* Store).find(RateLimitSlot)
      }),
    )

    expect(rows[0]?.key).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(rows)).not.toContain('203.0.113.9')
  })
})
