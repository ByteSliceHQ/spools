import { Effect } from 'effect'
import { z } from 'zod'

import { Invalid } from './runtime/errors'
import { type Limit, RateLimiter } from './runtime/rate-limit'

/**
 * Rate limits for an app's own code (`hitLimit`, `consumeLimit` in
 * `@swirls/spools/extensions`), counted by the Spool's `RateLimiter`: in
 * memory per instance, or in the database with `storeRateLimits()`.
 *
 * An app's buckets are counted apart from the framework's: a bucket the app
 * names is counted as `app:<bucket>`, so no app counter adds to or empties
 * one of the framework's, whatever it is called. Numbers that aren't a
 * whole count above 0 are refused (`Invalid`) by the limiter itself.
 */

/** A bucket or key an app names: 1 to 200 characters. */
const NAME = z.string().trim().min(1).max(200)

const appBucket = (bucket: string, key: string) =>
  NAME.safeParse(bucket).success && NAME.safeParse(key).success
    ? Effect.succeed(`app:${bucket}`)
    : Effect.fail(
        new Invalid({ message: 'Name the limit and what it counts: 1 to 200 characters each.' }),
      )

/** Counts one for `key` when it is under `limit`, and says whether it was (`retryAfter` in seconds when not). */
export const hitLimit = Effect.fn('appLimits.hit')(function* (
  bucket: string,
  key: string,
  limit: Limit,
) {
  const limiter = yield* RateLimiter
  return yield* limiter.hit(yield* appBucket(bucket, key), key, limit)
})

/**
 * Counts `amount` against `key` in the fixed window that now is in, when all of
 * it fits under `limit.max`, and nothing when it doesn't.
 */
export const consumeLimit = Effect.fn('appLimits.consume')(function* (
  bucket: string,
  key: string,
  amount: number,
  limit: Limit,
) {
  const limiter = yield* RateLimiter
  return yield* limiter.consume(yield* appBucket(bucket, key), key, amount, limit)
})

/**
 * Seconds until `key` is under `limit` in its sliding window (0: now), counting
 * nothing: to refuse an over-limit caller before doing work, and count the hit
 * with `hitLimit` only once the work is worth it.
 */
export const peekLimit = Effect.fn('appLimits.peek')(function* (
  bucket: string,
  key: string,
  limit: Limit,
) {
  const limiter = yield* RateLimiter
  return yield* limiter.wait(yield* appBucket(bucket, key), key, limit)
})
