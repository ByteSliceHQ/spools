import { createHash } from 'node:crypto'

import { Clock, Effect, Layer } from 'effect'

import { CurrentPortal } from '../../../server/runtime/access'
import { policies, withPolicy } from '../../../server/runtime/policies'
import {
  checkedLimiter,
  type Hit,
  type Limit,
  RateLimiter,
  type RateLimitAdapter,
  secondsUntil,
  untilNextWindow,
  windowOf,
} from '../../../server/runtime/rate-limit'
import { and, gt, gte, lte } from '../../../server/store/query'
import { Store } from '../../../server/store/store'
import {
  createdAt,
  defineTable,
  id,
  integer,
  text,
  timestamp,
  updatedAt,
  withDefault,
} from '../../../server/store/table'

/**
 * Rate limits counted in the Spool's own database, so every server instance
 * sees the same counts.
 *
 * A key has `max` slots, rows numbered 0 to max - 1, each holding when it was
 * last used. A hit takes a slot that was last used before the window began, by
 * a change that checks and changes in one step (or, for a slot not used yet,
 * an insert the unique index lets only one caller make). So every hit that
 * goes through holds a slot nobody else took inside the window, and no more
 * than `max` go through in any window, on any number of instances at once. A
 * hit that finds no free slot is refused, and told when the oldest one frees.
 * Racing hits contend slot by slot: the winners go through and the rest try
 * the next slot, so a burst is never refused as a whole.
 *
 * Keys are kept as a SHA-256, so the table holds no address or user id. A key
 * holds at most `max` rows. Before a new row is made, the bucket's rows that
 * have left the window are swept, and a bucket holds at most `rowsPerBucket`
 * rows in a window: past that a hit that needs a new row is refused (a
 * `record` counts nothing), so a flood of new keys (addresses, made-up user
 * ids) can't grow the table without bound. A full bucket makes no new row for
 * any key, so the cap is also the most hits a bucket lets through in a window
 * (200,000 unless it says: a portal's requests, or its failed checks). The
 * rows of buckets nobody has hit for a day are swept now and then too.
 */

export const RateLimitSlot = defineTable({
  model: 'RateLimitSlot',
  name: 'rate_limit_slots',
  doc: 'One slot of a rate limit (src/adapters/rate-limits/store): when it was last used. A key has as many as its limit.',
  columns: {
    id: id(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    bucket: text(),
    key: text({ doc: 'A SHA-256 of what is counted (a user id, an address), in hex.' }),
    slot: integer(),
    at: timestamp({ doc: 'When the slot was last used; for a quota, when its window began.' }),
    used: withDefault(
      integer({ doc: "A quota's count in its window (a negative slot); 0 for a slot." }),
      0,
    ),
  },
  unique: [['bucket', 'key', 'slot']],
  indexes: [['at']],
})

const hashed = (key: string) => createHash('sha256').update(key).digest('hex')

/** A call of the limiter's own: its table is nobody's, a portal member's request included. */
const limited = <A, E>(name: string, work: Effect.Effect<A, E>) =>
  work.pipe(
    Effect.provideService(CurrentPortal, null),
    withPolicy(policies.rateLimits, () => false),
    Effect.withSpan(`RateLimiter.${name}`),
  )

/** One sweep of slots nobody has used for a day, about every this many hits. */
const SWEEP_EVERY = 500

/** A bucket's rows past the window are swept at most this often by one instance. */
const SWEEP_GAP_MS = 1000
const DAY_MS = 86_400_000

type Slot = { readonly slot: number; readonly at: Date }

/** Seconds until a slot frees, from the slots a key holds: 0 when one is free now. */
const waitOf = (slots: readonly Slot[], limit: Limit, now: number) => {
  const busy = slots.filter((s) => s.slot < limit.max && now - s.at.getTime() < limit.windowMs)

  if (busy.length < limit.max) {
    return 0
  }

  const oldest = Math.min(...busy.map((s) => s.at.getTime()))
  return secondsUntil(oldest, limit.windowMs, now)
}

/** How many rows one bucket may hold in a window unless `storeRateLimits` says. */
export const ROWS_PER_BUCKET = 200_000

const layerOf = (rowsPerBucket: number) =>
  Layer.effect(
    RateLimiter,
    Effect.gen(function* () {
      const store = yield* Store
      let hits = 0

      const slotsOf = (bucket: string, key: string) =>
        store.find(RateLimitSlot, {
          where: { bucket, key },
          filter: gte('slot', 0),
          select: ['slot', 'at'],
          order: [{ by: 'slot', dir: 'asc' }],
        })

      /** When this instance last swept each bucket. */
      const swept = new Map<string, number>()

      /**
       * Removes a bucket's rows that left the window, at most once a second per
       * bucket on this instance: not on every new row, so a burst of new keys
       * doesn't line up behind deletes of the same rows. Rows past the window
       * are free anyway; sweeping only keeps the table small.
       */
      const sweepBucket = (bucket: string, freeBefore: Date, now: number) => {
        if (now - (swept.get(bucket) ?? 0) < SWEEP_GAP_MS) {
          return Effect.void
        }

        swept.set(bucket, now)

        while (swept.size > 10_000) {
          const first = swept.keys().next()

          if (first.done) {
            break
          }

          swept.delete(first.value)
        }

        return Effect.ignore(
          store.remove(RateLimitSlot, { where: { bucket }, filter: lte('at', freeBefore) }),
        )
      }

      /** How many of `hit`'s rows a bucket holds that are inside the window (a quota's counters aside). */
      const inWindow = (bucket: string, freeBefore: Date) =>
        store.count(RateLimitSlot, {
          where: { bucket },
          filter: and(gte('slot', 0), gt('at', freeBefore)),
        })

      /** Sweeps a bucket now and then, and says whether it has room for one more row. */
      const room = Effect.fn('RateLimiter.room')(function* (
        bucket: string,
        freeBefore: Date,
        now: number,
      ) {
        yield* sweepBucket(bucket, freeBefore, now)
        return (yield* inWindow(bucket, freeBefore)) < rowsPerBucket
      })

      /** Whether a bucket holds more rows inside the window than its cap. */
      const overfull = (bucket: string, freeBefore: Date) =>
        Effect.map(inWindow(bucket, freeBefore), (rows) => rows > rowsPerBucket)

      /** Takes a free slot for a hit at `now`, or says none was free and when one will be. */
      const take = Effect.fn('RateLimiter.take')(function* (
        bucket: string,
        key: string,
        limit: Limit,
        now: number,
      ) {
        const slots = yield* slotsOf(bucket, key)
        const at = new Date(now)
        const freeBefore = new Date(now - limit.windowMs)

        for (let slot = 0; slot < limit.max; slot++) {
          const held = slots.find((s) => s.slot === slot)

          if (held && now - held.at.getTime() < limit.windowMs) {
            continue
          }

          // A new row: the bucket's rows past the window go first, and a full bucket makes none.
          if (!held && !(yield* room(bucket, freeBefore, now))) {
            return {
              allowed: false,
              retryAfter: secondsUntil(now, limit.windowMs, now),
            } satisfies Hit
          }

          // Used before the window began, or never: taken by whoever changes or makes it first.
          const taken = held
            ? yield* store.update(
                RateLimitSlot,
                { where: { bucket, key, slot }, filter: lte('at', freeBefore) },
                { at },
              )
            : yield* store.insert(RateLimitSlot, { bucket, key, slot, at }).pipe(
                Effect.as(1),
                // Another hit made this slot a moment ago: try the next.
                Effect.catchTag('DatabaseError', () => Effect.succeed(0)),
              )

          // A new row is counted after it is made, too: hits racing past the check above all made
          // theirs, and those that find the bucket over its cap take theirs back. So the bucket
          // holds no more than the cap once they are done, however many raced (a flood may then
          // be refused more than it had to be, never let past).
          if (taken > 0 && !held && (yield* overfull(bucket, freeBefore))) {
            yield* store.remove(RateLimitSlot, { where: { bucket, key, slot, at } })
            return {
              allowed: false,
              retryAfter: secondsUntil(now, limit.windowMs, now),
            } satisfies Hit
          }

          if (taken > 0) {
            return { allowed: true } satisfies Hit
          }
        }

        const later = yield* Clock.currentTimeMillis
        const wait = waitOf(yield* slotsOf(bucket, key), limit, later)
        return { allowed: false, retryAfter: Math.max(1, wait) } satisfies Hit
      })

      /**
       * A quota's counter (`consume`): one row per key and window, its slot the
       * window's number made negative (so it is never one of `hit`'s slots), its
       * `at` the window's start (so it is swept once the window has passed), and
       * `used` what was counted. Changed by an update that names the count it
       * read, so of two racing calls one changes it and the other reads again:
       * nothing is counted twice, and a refusal counts nothing. Counters are not
       * held to the bucket's cap: a key has one a window.
       */
      const counted = Effect.fn('RateLimiter.counted')(function* (
        bucket: string,
        key: string,
        amount: number,
        limit: Limit,
        now: number,
      ) {
        const window = windowOf(now, limit.windowMs)
        const slot = -(window + 1)

        const refused = {
          allowed: false,
          retryAfter: untilNextWindow(now, limit.windowMs),
        } satisfies Hit

        if (amount > limit.max) {
          return refused
        }

        for (let tries = 0; tries < 100; tries++) {
          const row = yield* store.first(RateLimitSlot, {
            where: { bucket, key, slot },
            select: ['used'],
          })

          if (!row) {
            // The window's first: its counter is made with the amount, by whoever makes it first.
            const made = yield* store
              .insert(RateLimitSlot, {
                bucket,
                key,
                slot,
                at: new Date(window * limit.windowMs),
                used: amount,
              })
              .pipe(
                Effect.as(true),
                Effect.catchTag('DatabaseError', () => Effect.succeed(false)),
              )

            if (made) {
              yield* sweepBucket(bucket, new Date(now - limit.windowMs), now)
              return { allowed: true } satisfies Hit
            }

            continue
          }

          if (row.used + amount > limit.max) {
            return refused
          }

          const changed = yield* store.update(
            RateLimitSlot,
            { where: { bucket, key, slot, used: row.used } },
            { used: row.used + amount },
          )

          if (changed > 0) {
            return { allowed: true } satisfies Hit
          }
        }

        // Others changed it first every time: they were counted, this is not.
        return refused
      })

      const sweep = (now: number) =>
        ++hits % SWEEP_EVERY === 0
          ? Effect.ignore(
              store.remove(RateLimitSlot, { filter: lte('at', new Date(now - DAY_MS)) }),
            )
          : Effect.void

      return checkedLimiter({
        wait: (bucket, raw, limit) =>
          limited(
            'wait',
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              return waitOf(yield* slotsOf(bucket, hashed(raw)), limit, now)
            }),
          ),
        // Counted when a slot is free; when none is, the key is at its limit already.
        record: (bucket, raw, limit) =>
          limited(
            'record',
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              yield* take(bucket, hashed(raw), limit, now)
            }),
          ),
        hit: (bucket, raw, limit) =>
          limited(
            'hit',
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              const answer = yield* take(bucket, hashed(raw), limit, now)
              yield* sweep(now)
              return answer
            }),
          ),
        consume: (bucket, raw, amount, limit) =>
          limited(
            'consume',
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              return yield* counted(bucket, hashed(raw), amount, limit, now)
            }),
          ),
      })
    }),
  )

/**
 * Rate limits counted in the Spool's database, the same on every server
 * instance. Adds the `rate_limit_slots` table: run `bun run crm:gen` and
 * `bun run db:push` after choosing it.
 */
export const storeRateLimits = (
  options: {
    /** The most rows one bucket holds in a window (`ROWS_PER_BUCKET`): past it, new keys are refused. */
    rowsPerBucket?: number
  } = {},
): RateLimitAdapter => ({
  id: 'store',
  label: 'Rate limits in the database',
  layer: layerOf(options.rowsPerBucket ?? ROWS_PER_BUCKET),
  tables: [RateLimitSlot],
})
