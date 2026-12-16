import { randomUUID } from 'node:crypto'

import { Cause, Clock, Effect, Exit, Option } from 'effect'
import { z } from 'zod'

import { defineModule, moduleTable, table } from '../module'
import { ReadOnlyCaller } from './runtime/access'
import { Invalid, OperationError, QuotaExceeded } from './runtime/errors'
import { isCount } from './runtime/rate-limit'
import { lte } from './store/query'
import { InTransaction, Store } from './store/store'

const Buckets = moduleTable('durable', {
  name: 'buckets',
  model: 'Bucket',
  columns: {
    id: table.id(),
    resource: table.text(),
    subject: table.text(),
    period: table.text(),
    starts: table.timestamp(),
  },
  unique: [['resource', 'subject', 'period', 'starts']],
})

const Attempts = moduleTable('durable', {
  name: 'attempts',
  model: 'Attempt',
  columns: {
    id: table.id(),
    createdAt: table.createdAt(),
    updatedAt: table.updatedAt(),
    actor: table.text(),
    operation: table.optional(table.text()),
    key: table.optional(table.text()),
    // Retained until delivery is known. A different request id cannot start
    // overlapping work for the same source while this one is unresolved.
    exclusive: table.optional(table.text()),
    state: table.text(),
    expires: table.optional(table.timestamp()),
    reference: table.optional(table.text()),
    bucketId: table.optional(table.text()),
    charged: table.boolean(),
    refundFailure: table.boolean(),
    refundUnknown: table.boolean(),
  },
  unique: [
    ['actor', 'operation', 'key'],
    ['actor', 'operation', 'exclusive'],
  ],
  indexes: [
    ['bucketId', 'charged'],
    ['state', 'expires'],
  ],
})

export const durable = defineModule({
  name: 'durable',
  label: 'Durable operations and quotas',
  tables: [Buckets, Attempts],
})

export type Quota = {
  resource: string
  subject: string
  limit: number
  windowMs: number
  onFailure?: 'consume' | 'release'
  onUncertain?: 'consume' | 'release'
}
export type Identity = { operation: string; actor: string; key: string }
type Outcome =
  | { state: 'succeeded'; reference?: string }
  | { state: 'failed' }
  | { state: 'uncertain' }

const label = z.string().min(1).max(256).regex(/\S/)
const valid = (value: string) => label.safeParse(value).success
const identitySchema = z.object({ actor: label, operation: label, key: label })

const denied = () =>
  new Invalid({ message: 'Reserve work outside transactions in a writable request.' })

const writable = Effect.gen(function* () {
  if ((yield* ReadOnlyCaller) || (yield* InTransaction)) {
    return yield* denied()
  }

  return undefined
})

const windowOf = Effect.fn('durable.windowOf')(function* (quota: Quota) {
  const { resource, subject, windowMs, limit } = quota

  if (
    !valid(resource) ||
    !valid(subject) ||
    !isCount(limit) ||
    !isCount(windowMs) ||
    windowMs > 31_536_000_000
  ) {
    return yield* new Invalid({
      message: 'Supply a resource, subject and positive whole limit and window (at most one year).',
    })
  }

  const now = yield* Clock.currentTimeMillis
  const start = now - (now % windowMs)
  return {
    where: { resource, subject, period: String(windowMs), starts: new Date(start) },
    resetAt: start + windowMs,
  }
})

export const remaining = Effect.fn('durable.remaining')(function* (quota: Quota) {
  const db = yield* Store
  const { where, resetAt } = yield* windowOf(quota)
  const bucket = yield* db.first(Buckets, { where })

  const used = bucket
    ? yield* db.count(Attempts, { where: { bucketId: bucket.id, charged: true } })
    : 0

  return { remaining: Math.max(0, quota.limit - used), resetAt }
})

// The first insert may race. Resolve a collision outside the reservation transaction.
const bucketFor = Effect.fn('durable.bucketFor')(function* (quota: Quota) {
  const db = yield* Store
  const { where, resetAt } = yield* windowOf(quota)
  const find = db.first(Buckets, { where })

  const bucket =
    (yield* find) ??
    (yield* db.insert(Buckets, where).pipe(
      Effect.catchTag('DatabaseError', (error) =>
        Effect.gen(function* () {
          const winner = yield* find

          if (!winner) {
            return yield* error
          }

          return winner
        }),
      ),
    ))

  return { id: bucket.id, resetAt, limit: quota.limit }
})

const identityOf = ({ actor, operation, key }: Identity) => ({ actor, operation, key })

const errorFor = (correlationId: string, reason: OperationError['reason']) =>
  new OperationError({
    correlationId,
    reason,
    message: 'Operation ' + reason + '. Check its status before submitting again.',
  })

const claim = Effect.fn('durable.claim')(function* (
  actor: string,
  quota?: Quota,
  work?: Identity & { timeoutMs: number; exclusive?: string },
) {
  yield* writable
  const db = yield* Store

  if (
    work &&
    (!valid(actor) ||
      !valid(work.operation) ||
      !valid(work.key) ||
      (work.exclusive !== undefined && !valid(work.exclusive)) ||
      !isCount(work.timeoutMs) ||
      work.timeoutMs > 86_400_000)
  ) {
    return yield* new Invalid({
      message: 'Supply an operation, actor, key and timeout in milliseconds up to one day.',
    })
  }

  const bucket = quota ? yield* bucketFor(quota) : null
  const id = randomUUID()
  return yield* db
    .transaction(
      Effect.gen(function* () {
        if (bucket) {
          const held = yield* db.lock(Buckets, { where: { id: bucket.id } })

          if (!held || (yield* Clock.currentTimeMillis) >= bucket.resetAt) {
            return yield* new Invalid({ message: 'Quota window changed. Reserve again.' })
          }

          const used = yield* db.count(Attempts, { where: { bucketId: bucket.id, charged: true } })

          if (used >= bucket.limit) {
            return yield* new QuotaExceeded({
              resetAt: bucket.resetAt,
              message: 'Usage limit reached.',
            })
          }
        }

        const now = yield* Clock.currentTimeMillis
        return yield* db.insert(Attempts, {
          id,
          actor,
          operation: work?.operation ?? null,
          key: work?.key ?? null,
          exclusive: work?.exclusive ?? null,
          state: work ? 'running' : 'reserved',
          expires: work ? new Date(now + work.timeoutMs + 60_000) : null,
          bucketId: bucket?.id ?? null,
          charged: !!bucket,
          refundFailure: quota?.onFailure === 'release',
          refundUnknown: quota?.onUncertain === 'release',
        })
      }),
    )
    .pipe(
      Effect.catchTag('DatabaseError', (failure) =>
        Effect.gen(function* () {
          if (work) {
            const winner =
              (yield* db.first(Attempts, { where: identityOf(work) })) ??
              (work.exclusive
                ? yield* db.first(Attempts, {
                    where: { actor, operation: work.operation, exclusive: work.exclusive },
                  })
                : null)

            if (winner) {
              return yield* errorFor(winner.id, 'duplicate')
            }
          }

          return yield* failure
        }),
      ),
    )
})

/** A standalone reservation is consumed immediately. Releasing it twice has no effect. */
export const reserve = Effect.fn('durable.reserve')(function* (quota: Quota) {
  return (yield* claim(quota.subject, quota)).id
})
export const release = Effect.fn('durable.release')(function* (id: string, subject: string) {
  yield* writable

  if (!valid(id) || !valid(subject)) {
    return yield* new Invalid({ message: 'Supply the reservation and its subject.' })
  }

  return (
    (yield* (yield* Store).update(
      Attempts,
      { where: { id, actor: subject, state: 'reserved' } },
      { state: 'released', charged: false },
    )) === 1
  )
})

export const status = Effect.fn('durable.status')(function* (identity: Identity) {
  if (!identitySchema.safeParse(identity).success) {
    return yield* new Invalid({ message: 'Supply an actor, operation and key.' })
  }

  return yield* (yield* Store).first(Attempts, {
    where: identityOf(identity),
    select: ['id', 'state', 'createdAt', 'updatedAt', 'expires', 'reference', 'charged'],
  })
})

const finish = Effect.fn('durable.finish')(function* (
  id: string,
  previous: 'running' | 'uncertain',
  outcome: Outcome,
) {
  const db = yield* Store
  const where = { id, state: previous }
  const row = yield* db.first(Attempts, { where })

  if (!row) {
    return yield* errorFor(id, 'changed')
  }

  const refund =
    outcome.state === 'failed'
      ? row.refundFailure
      : outcome.state === 'uncertain' && row.refundUnknown

  const count = yield* db.update(
    Attempts,
    { where },
    {
      state: outcome.state,
      exclusive: outcome.state === 'uncertain' ? row.exclusive : null,
      reference: outcome.state === 'succeeded' ? (outcome.reference ?? null) : null,
      charged: row.charged && !refund,
    },
  )

  if (count !== 1) {
    return yield* errorFor(id, 'changed')
  }

  return undefined
})

/** Sweep a bounded page for one trusted actor. Never infer non-delivery from age. */
export const recover = Effect.fn('durable.recover')(function* (actor: string) {
  yield* writable
  const db = yield* Store

  if (!valid(actor)) {
    return yield* new Invalid({ message: 'Supply an actor.' })
  }

  const stale = yield* db.find(Attempts, {
    where: { actor, state: 'running' },
    filter: lte('expires', new Date(yield* Clock.currentTimeMillis)),
    limit: 100,
  })

  const recovered = []

  for (const row of stale) {
    const changed = yield* finish(row.id, 'running', { state: 'uncertain' }).pipe(
      Effect.as(true),
      Effect.catchTag('OperationError', () => Effect.succeed(false)),
    )

    if (changed && row.operation && row.key) {
      recovered.push({ id: row.id, actor, operation: row.operation, key: row.key })
    }
  }

  return recovered
})

export const reconcile = Effect.fn('durable.reconcile')(function* (
  identity: Identity,
  outcome: Exclude<Outcome, { state: 'uncertain' }>,
) {
  yield* writable

  if (outcome.state !== 'succeeded' && outcome.state !== 'failed') {
    return yield* new Invalid({ message: 'Confirm success or failure.' })
  }

  const row = yield* status(identity)

  if (!row) {
    return yield* new Invalid({ message: 'Unknown operation.' })
  }

  yield* finish(row.id, 'uncertain', outcome)
  return undefined
})

type Work<A, E, R> = Identity & {
  timeoutMs: number
  exclusive?: string
  quota?: Quota
  /** Only explicit evidence of non-delivery makes a failure definitive. */
  rejected?: (error: E) => boolean
  execute: (context: {
    correlationId: string
    idempotencyKey: string
  }) => Effect.Effect<{ value: A; reference?: string }, E, R>
}

export const run = Effect.fn('durable.run')(function* <A, E, R>(work: Work<A, E, R>) {
  return yield* Effect.acquireUseRelease(
    claim(work.actor, work.quota, work),
    (row) =>
      // The persisted attempt id also separates deployments sharing a provider account.
      Effect.suspend(() => work.execute({ correlationId: row.id, idempotencyKey: row.id })).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterrupts(cause)) {
            return Effect.interrupt
          }

          // A rejection from one branch cannot prove another branch didn't send.
          const [only] = cause.reasons

          const rejected =
            cause.reasons.length === 1 &&
            only &&
            Cause.isFailReason(only) &&
            work.rejected?.(only.error)

          return Effect.fail(errorFor(row.id, rejected ? 'failed' : 'uncertain'))
        }),
        Effect.catchDefect(() => Effect.fail(errorFor(row.id, 'uncertain'))),
        Effect.timeoutOrElse({
          duration: work.timeoutMs,
          orElse: () => Effect.fail(errorFor(row.id, 'uncertain')),
        }),
      ),
    (row, exit) => {
      if (Exit.isSuccess(exit)) {
        return finish(row.id, 'running', { state: 'succeeded', reference: exit.value.reference })
      }

      const error = Cause.findErrorOption(exit.cause)

      const failed =
        exit.cause.reasons.length === 1 && Option.isSome(error) && error.value.reason === 'failed'

      return finish(row.id, 'running', { state: failed ? 'failed' : 'uncertain' })
    },
  ).pipe(Effect.map((result) => result.value))
})
