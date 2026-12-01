import { Clock, Context, Effect, Layer } from 'effect'

import type { Adapter } from './adapter'
import { type DatabaseError, Invalid, type ScopeRefused, type Timeout } from './errors'

/**
 * Rate limits: at most `max` hits for one key in any `windowMs`, a sliding
 * window. An app counts its own with it (`hitLimit`, `consumeLimit` in
 * @swirls/spools/extensions), apart from the framework's buckets.
 *
 * Adapters are in src/adapters/rate-limits/. Without one a Spool uses
 * `RateLimiter.memory`, kept in this server's memory: on a host that runs
 * several instances each keeps its own count, so N instances allow up to N
 * times the limit. `storeRateLimits()` counts in the Spool's database instead,
 * the same on every instance.
 */

export type Limit = { readonly max: number; readonly windowMs: number }

/** Whether a hit went through, and when it didn't, how many seconds until one would. */
export type Hit =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfter: number }

type Call<A> = Effect.Effect<A, DatabaseError | Timeout | ScopeRefused | Invalid>

/** A whole number above 0, as every limit, window and amount is: `NaN`, `Infinity`, 0, fractions and negatives are not. */
export const isCount = (value: number): boolean => Number.isSafeInteger(value) && value > 0

/** Refuses a limit or an amount that isn't one, before anything is counted: a bad number never spoils a count. */
const mustCount = (limit: Limit, amount = 1): Effect.Effect<void, Invalid> =>
  isCount(limit.max) && isCount(limit.windowMs) && isCount(amount)
    ? Effect.void
    : Effect.fail(
        new Invalid({
          message:
            'A rate limit counts whole numbers above 0: its limit, its window and an amount.',
        }),
      )

/**
 * A limiter that checks every limit and amount before the one it wraps counts
 * anything (`isCount`). Both built-in limiters are wrapped; wrap one of your own
 * with it too.
 */
export const checkedLimiter = (limiter: RateLimiter['Service']): RateLimiter['Service'] =>
  RateLimiter.of({
    hit: (bucket, key, limit) => Effect.andThen(mustCount(limit), limiter.hit(bucket, key, limit)),
    wait: (bucket, key, limit) =>
      Effect.andThen(mustCount(limit), limiter.wait(bucket, key, limit)),
    record: (bucket, key, limit) =>
      Effect.andThen(mustCount(limit), limiter.record(bucket, key, limit)),
    consume: (bucket, key, amount, limit) =>
      Effect.andThen(mustCount(limit, amount), limiter.consume(bucket, key, amount, limit)),
  })

export class RateLimiter extends Context.Service<
  RateLimiter,
  {
    /** Counts a hit for `key` when it is under the limit, and says whether it was. */
    readonly hit: (bucket: string, key: string, limit: Limit) => Call<Hit>
    /** Seconds until `key` is under the limit, 0 when it is now. Counts nothing. */
    readonly wait: (bucket: string, key: string, limit: Limit) => Call<number>
    /** Counts a hit for `key` whether or not it is under the limit (a failed sign-in check). */
    readonly record: (bucket: string, key: string, limit: Limit) => Call<void>
    /**
     * A quota: counts `amount` against `key` in the fixed window of `windowMs`
     * that now is in (counted from the epoch: a day from midnight UTC, a minute
     * on the minute), when the whole of it fits under `max`, and nothing when it
     * doesn't. One counter per key and window, changed in one step, so racing
     * calls never take more than `max` together and a refusal spends nothing.
     * For what is counted in amounts (megabytes) or in large numbers, where
     * `hit`'s one slot per hit would not do.
     */
    readonly consume: (bucket: string, key: string, amount: number, limit: Limit) => Call<Hit>
  }
>()('spools/RateLimiter') {
  /**
   * Counts kept in this server's memory, per instance. Keys idle longest are
   * dropped past `maxKeys` per bucket, so a flood of keys can't grow memory.
   */
  static readonly memory = Layer.sync(RateLimiter, () => memoryLimiter())

  /** A limiter for tests: in memory, on the Effect clock (so `TestClock` moves it). */
  static readonly layerTest = RateLimiter.memory
}

export type RateLimitAdapter = Adapter<RateLimiter>

/** Seconds until the oldest of the hits that must go has left the window: at least 1. */
export const secondsUntil = (at: number, windowMs: number, now: number): number =>
  Math.max(1, Math.ceil((at + windowMs - now) / 1000))

const waitFor = (hits: readonly number[], limit: Limit, now: number): number => {
  if (hits.length < limit.max) {
    return 0
  }

  const oldest = hits[hits.length - limit.max] ?? now
  return secondsUntil(oldest, limit.windowMs, now)
}

export function memoryLimiter(maxKeys = 10_000): RateLimiter['Service'] {
  const buckets = new Map<string, Map<string, number[]>>()
  /** Quotas (`consume`): by bucket and window, what each key has used. */
  const quotas = new Map<string, Map<string, number>>()

  const recent = (bucket: string, key: string, windowMs: number, now: number): number[] => {
    const hits = buckets.get(bucket)?.get(key) ?? []
    return hits.filter((at) => now - at < windowMs)
  }

  const keep = (bucket: string, key: string, hits: number[]) => {
    let keys = buckets.get(bucket)

    if (!keys) {
      keys = new Map()
      buckets.set(bucket, keys)
    }

    // Re-inserted, so the map's order is least recently hit first.
    keys.delete(key)

    if (hits.length > 0) {
      keys.set(key, hits)
    }

    while (keys.size > maxKeys) {
      const first = keys.keys().next()

      if (first.done) {
        break
      }

      keys.delete(first.value)
    }
  }

  return checkedLimiter({
    wait: (bucket, key, limit) =>
      Effect.map(Clock.currentTimeMillis, (now) =>
        waitFor(recent(bucket, key, limit.windowMs, now), limit, now),
      ),
    record: (bucket, key, limit) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        keep(bucket, key, [...recent(bucket, key, limit.windowMs, now), now])
      }),
    hit: (bucket, key, limit) =>
      Effect.map(Clock.currentTimeMillis, (now): Hit => {
        const hits = recent(bucket, key, limit.windowMs, now)
        const wait = waitFor(hits, limit, now)

        if (wait > 0) {
          keep(bucket, key, hits)
          return { allowed: false, retryAfter: wait }
        }

        keep(bucket, key, [...hits, now])
        return { allowed: true }
      }),
    consume: (bucket, key, amount, limit) =>
      Effect.map(Clock.currentTimeMillis, (now): Hit => {
        const counter = `${bucket}\n${windowOf(now, limit.windowMs)}`
        const used = quotas.get(counter)?.get(key) ?? 0

        if (used + amount > limit.max) {
          return { allowed: false, retryAfter: untilNextWindow(now, limit.windowMs) }
        }

        let keys = quotas.get(counter)

        if (!keys) {
          // A window that has passed is let go whole: what is counted is only ever this one's.
          for (const [old] of quotas) {
            if (old.startsWith(`${bucket}\n`)) {
              quotas.delete(old)
            }
          }

          keys = new Map()
          quotas.set(counter, keys)
        }

        keys.delete(key)
        keys.set(key, used + amount)

        while (keys.size > maxKeys) {
          const first = keys.keys().next()

          if (first.done) {
            break
          }

          keys.delete(first.value)
        }

        return { allowed: true }
      }),
  })
}

/** Which fixed window of `windowMs` a moment is in, counted from the epoch. */
export const windowOf = (now: number, windowMs: number): number => Math.floor(now / windowMs)

/** Seconds until the next fixed window of `windowMs` begins: at least 1. */
export const untilNextWindow = (now: number, windowMs: number): number =>
  Math.max(1, Math.ceil(((windowOf(now, windowMs) + 1) * windowMs - now) / 1000))
