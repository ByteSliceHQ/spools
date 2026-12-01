import { Clock, Context, Effect, Layer } from 'effect'

import type { Adapter } from './adapter'
import type { DatabaseError, ScopeRefused, Timeout } from './errors'

/**
 * Rate limits: at most `max` hits for one key in any `windowMs`, a sliding
 * window. Portals count each member's requests and each address's failed
 * sign-in checks with it (src/server/portals.ts).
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

type Call<A> = Effect.Effect<A, DatabaseError | Timeout | ScopeRefused>

export class RateLimiter extends Context.Service<
  RateLimiter,
  {
    /** Counts a hit for `key` when it is under the limit, and says whether it was. */
    readonly hit: (bucket: string, key: string, limit: Limit) => Call<Hit>
    /** Seconds until `key` is under the limit, 0 when it is now. Counts nothing. */
    readonly wait: (bucket: string, key: string, limit: Limit) => Call<number>
    /** Counts a hit for `key` whether or not it is under the limit (a failed sign-in check). */
    readonly record: (bucket: string, key: string, limit: Limit) => Call<void>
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

  return RateLimiter.of({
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
  })
}
