import { randomUUID } from 'node:crypto'

import { Cause, Effect } from 'effect'
import { z } from 'zod'

import { canSee } from './object-access'
import { asSystem } from './scopes'
import { spoolConfig, objectTable } from './spool'
import type { SpoolValue } from './store/objects'
import { oneOf } from './store/query'
import { afterCommit, Store } from './store/store'
import { ChangeSignal } from './store/tables'

/**
 * Change signals: a "last changed" mark for each object and each record, so a
 * page that shows them can ask, cheaply and often, whether what it shows has
 * changed, and refresh only then (the operation `changes.since`).
 *
 * The data layer touches a record's mark, its object's, and (with `signals:
 * { also }` on the object) the marks of the records its relations point at,
 * after every create, change and delete, and every activity, task and note on
 * a record. A touch runs once what it marks is kept (`afterCommit`), and never
 * fails the change: a mark that couldn't be written is logged, and a page
 * finds the change on its next full load.
 *
 * A mark is a stamp made anew each time, never a time: two changes in one
 * millisecond, or on two servers whose clocks differ, are still two changes.
 */

/** A record as the store gives it back, or the values a write sent. */
type Row = Readonly<Record<string, SpoolValue>>

/** A record's key: "<object>:<id>". An object's key is its own. */
export const recordKey = (objectKey: string, id: string): string => `${objectKey}:${id}`

const relationId = z.string().min(1)

/** The keys a change to a record touches: the record's, its object's, and those of the records its `signals.also` relations point at. */
function keysOf(
  objectKey: string,
  id: string,
  rows: readonly (Row | null | undefined)[],
): string[] {
  const keys = new Set([objectKey, recordKey(objectKey, id)])

  const obj = Object.hasOwn(spoolConfig().objects, objectKey)
    ? spoolConfig().objects[objectKey]
    : undefined

  for (const field of obj?.signals?.also ?? []) {
    const def = obj?.fields[field]

    for (const row of rows) {
      const other = relationId.safeParse(row?.[`${field}Id`]).data

      if (def?.type === 'relation' && other !== undefined) {
        keys.add(recordKey(def.to, other))
      }
    }
  }

  return [...keys]
}

/** Writes new stamps for these keys, making any mark not yet there. Never fails: a failure is logged. */
const stamp = (keys: readonly string[]) =>
  Effect.gen(function* () {
    const store = yield* Store
    const fresh = randomUUID().slice(0, 12)
    const there = yield* store.find(ChangeSignal, { filter: oneOf('key', keys), select: ['key'] })
    const known = new Set(there.map((row) => row.key))

    if (known.size > 0) {
      yield* store.update(ChangeSignal, { filter: oneOf('key', [...known]) }, { stamp: fresh })
    }

    for (const key of keys.filter((k) => !known.has(k))) {
      // Two changes made the same mark at once: the other one's insert stands, and gets this stamp.
      yield* store
        .insert(ChangeSignal, { key, stamp: fresh })
        .pipe(
          Effect.catchTag('DatabaseError', () =>
            Effect.asVoid(store.update(ChangeSignal, { where: { key } }, { stamp: fresh })),
          ),
        )
    }
  }).pipe(
    asSystem,
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logWarning('[signals] could not mark a change', Cause.pretty(cause)),
    ),
  )

/**
 * Touches the marks of a record that changed, once the change is kept. `rows`
 * are the record as it was and as it is (either may be missing), for the
 * records its `signals.also` relations point at, before and after.
 */
export const touchRecord = Effect.fn('signals.touchRecord')(function* (
  objectKey: string,
  id: string,
  ...rows: (Row | null | undefined)[]
) {
  const store = yield* Store
  const keys = keysOf(objectKey, id, rows)
  yield* afterCommit(`signals:${keys.join(' ')}`, Effect.provideService(stamp(keys), Store, store))
})

/**
 * Touches the marks of a record something was added to or changed on (an
 * activity, a task, a note). Its `signals.also` relations are read from it,
 * when its object has any.
 */
export const touchHanging = Effect.fn('signals.touchHanging')(function* (
  objectKey: string | null | undefined,
  id: string | null | undefined,
) {
  if (!objectKey || !id || !Object.hasOwn(spoolConfig().objects, objectKey)) {
    return
  }

  const also = spoolConfig().objects[objectKey]?.signals?.also ?? []
  const store = yield* Store

  const row =
    also.length === 0
      ? null
      : yield* asSystem(store.first(objectTable(objectKey), { where: { id } })).pipe(
          Effect.orElseSucceed(() => null),
        )

  yield* touchRecord(objectKey, id, row)
})

/** What `changedSince` answers: the token to send next time, and which of the keys moved since the one sent. */
export type ChangedSince = { token: string; changed: string[] }

/** The stamps of these keys, in their order ("0" for a key never touched). */
const stampsOf = Effect.fn('signals.stampsOf')(function* (keys: readonly string[]) {
  const store = yield* Store

  const rows =
    keys.length === 0
      ? []
      : yield* asSystem(
          store.find(ChangeSignal, { filter: oneOf('key', keys), select: ['key', 'stamp'] }),
        )

  const stamps = new Map(rows.map((row) => [row.key, row.stamp]))
  return keys.map((key) => stamps.get(key) ?? '0')
})

/**
 * Which of these keys changed since `token` (what the last call answered, for
 * the same keys in the same order), and the token to send next time. One read
 * of an indexed table, however many keys. Without a token nothing is said to
 * have changed: the caller has just loaded what it shows.
 *
 * Says nothing of who may read what: for code that has checked that already
 * (another boundary of the app's own). Teammates' pages use `changedSinceFor`.
 */
export const changedSince = Effect.fn('signals.changedSince')(function* (
  keys: readonly string[],
  token?: string,
) {
  const stamps = yield* stampsOf(keys)
  const before = token?.split('.') ?? []

  const answer: ChangedSince = {
    token: stamps.join('.'),
    changed: token === undefined ? [] : keys.filter((_, i) => before[i] !== stamps[i]),
  }

  return answer
})

/** Keys a page may ask about: an object's, or one of its records' (`recordKey`). */
const keyInput = z.string().regex(/^[a-z][a-zA-Z0-9]*(:[0-9a-f-]{36})?$/)

/** A teammate's question: up to ten keys, and the token their last answer gave. */
export const changedSinceInput = z.object({
  keys: z.array(keyInput).min(1).max(10),
  token: z.string().max(400).optional(),
})

/** A key as `changedSinceFor` hands it to an app's own check: an object, and a record of it or none. */
export type SignalKey = { readonly objectKey: string; readonly recordId: string | null }

/** The answer for `input` with the keys not allowed saying nothing (a stamp of `-`, never changed). */
const narrowed = Effect.fn('signals.narrowed')(function* (
  input: z.output<typeof changedSinceInput>,
  allowed: readonly boolean[],
) {
  const said = yield* changedSince(input.keys, input.token)
  const stamps = said.token.split('.').map((s, i) => (allowed[i] ? s : '-'))

  const answer: ChangedSince = {
    token: stamps.join('.'),
    changed: said.changed.filter((key) => allowed[input.keys.indexOf(key)]),
  }

  return answer
})

const keyOf = (key: string): SignalKey => {
  const [objectKey = '', id] = key.split(':')
  return { objectKey, recordId: id ?? null }
}

/**
 * `changedSince` for whoever is asking, a teammate's page or the app's own
 * code on their behalf: a key they may not read says nothing, as if it never
 * changed. That is an object their roles keep from them, a record out of
 * their record scope, or one that isn't there. A mark is never the way to
 * learn that a record exists, or what happens to it.
 */
export const changedSinceFor = Effect.fn('signals.changedSinceFor')(function* (
  input: z.output<typeof changedSinceInput>,
) {
  const store = yield* Store

  const allowed = yield* Effect.forEach(input.keys, (key) =>
    Effect.gen(function* () {
      const { objectKey, recordId } = keyOf(key)

      if (!Object.hasOwn(spoolConfig().objects, objectKey) || !(yield* canSee(objectKey))) {
        return false
      }

      // Read as whoever asks: the scope guard narrows it as it narrows their pages.
      const found =
        recordId === null
          ? 1
          : yield* store
              .count(objectTable(objectKey), { where: { id: recordId } })
              .pipe(Effect.catchTag('ScopeRefused', () => Effect.succeed(0)))

      return found > 0
    }),
  )

  return yield* narrowed(input, allowed)
})

/**
 * `changedSince` for someone the app's own code has already decided about
 * (a caller of its own endpoint, checked by its own rules): `mayRead` says,
 * key by key, whether they may know of it. A key it refuses says nothing, as
 * if it never changed; an object the config doesn't have says nothing either.
 * The answer is the app's to have decided: nothing here asks who is calling.
 */
export const changedSinceAs = Effect.fn('signals.changedSinceAs')(function* (
  input: z.output<typeof changedSinceInput>,
  mayRead: (key: SignalKey) => Effect.Effect<boolean>,
) {
  const allowed = yield* Effect.forEach(input.keys, (key) => {
    const asked = keyOf(key)

    return Object.hasOwn(spoolConfig().objects, asked.objectKey)
      ? mayRead(asked)
      : Effect.succeed(false)
  })

  return yield* narrowed(input, allowed)
})
