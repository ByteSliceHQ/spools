import { Effect, Predicate as Is } from 'effect'

import { EVERY_SCOPE, sharedObjectKeys } from '../core/scopes'
import { hasFeature } from './features'
import * as config from './runtime/config'
import type { DatabaseError, ScopeRefused, Timeout } from './runtime/errors'
import { asSystem } from './scopes'
import { spoolConfig, objectTable } from './spool'
import { and, asc, eq, gt, isNull, neq, notNull, oneOf, or, type Predicate } from './store/query'
import { Store } from './store/store'
import {
  Activity,
  Favorite,
  FileUpload,
  Note,
  RecordFolder,
  SequenceRun,
  Task,
} from './store/tables'

/**
 * Gives the rows that hang off a record (its timeline, tasks, notes,
 * favourites, folder, uploads and sequence runs) their record's scope,
 * wherever the copy a row carries is not what its record holds now:
 *
 * - rows with no scope, written before `scopes` was added to spool.config.json.
 *   Until this has run they are only there for a role that reaches every scope;
 * - rows stamped "*" (everyone's) on a record of an object that has since been
 *   named in `scopes.objects`. The guard no longer takes that stamp at its word
 *   (store/scope.ts), so until this has run they too are only there for a role
 *   that reaches every scope;
 * - rows that carry a scope on a record of an object that has since been taken
 *   out of `scopes.objects`. The record is everyone's now, by the config's own
 *   word, and its rows are given "*" as a new row on it would be. Until this has
 *   run they stay with the scope they had;
 * - rows that carry another scope than their record's: what a change of which
 *   field holds an object's scope leaves behind, where the two fields use the
 *   same scopes for different records. Until this has run, the people of the
 *   scope a row still carries read and change that row, though its record is
 *   no longer theirs. The guard can't tell: a row's copy is all it has, and
 *   that copy is a scope someone holds. The server says at start-up when it
 *   finds such rows among the ones it looks at (`scopesWaiting`).
 *
 * `spools scopes backfill` runs it; it is safe to run again, and is to be run
 * after every change to `scopes.objects`.
 *
 * A row on no record (a task or a note of its own) is left as it is: nothing
 * says which scope it was for. So is a row whose record is gone (a deleted
 * record's folder stays its scope's), and a row on an object the config no
 * longer has. A row on a record that has no scope itself is given none.
 *
 * It reads and writes every scope, so it must be run as the system
 * (`asSystem`); as anyone else the store refuses it.
 */

/** What a hanging row needs read of it. */
type Hanging = {
  id: string
  objectKey: string | null
  recordId: string | null
  scope: string | null
}

type Reads<A> = Effect.Effect<A, DatabaseError | Timeout | ScopeRefused>

/** One hanging table: a page of its rows, a sample of them, and how to give rows a scope. */
type Source = {
  name: string
  page: (after: string) => Reads<Hanging[]>
  stamp: (
    rows: Predicate,
    scope: string | null,
  ) => Effect.Effect<number, DatabaseError | ScopeRefused>
  waiting: Reads<Hanging | null>
  sample: Reads<Hanging[]>
}

const PAGE = 500

/** How many rows of each table the start-up check compares with their records. */
const SAMPLE = 200

const onRecord = and(notNull('objectKey'), notNull('recordId'))

/** Rows stamped as everyone's on a record of an object that is scoped now. */
const staleStar = (scoped: readonly string[]) =>
  and(eq('scope', EVERY_SCOPE), onRecord, oneOf('objectKey', scoped))

/**
 * Rows on a record that have no scope work can be done under: none at all, or
 * the stale "*". A sequence's next email is held for as long as its run is one
 * of these (campaigns.ts), not sent as the system.
 */
export const withoutStandingScope = (): Predicate =>
  or(isNull('scope'), staleStar(Object.keys(spoolConfig().scopes?.objects ?? {})))

/** Rows that carry a scope on a record of an object that is shared now. */
const staleScope = (shared: readonly string[]) =>
  and(notNull('scope'), neq('scope', EVERY_SCOPE), onRecord, oneOf('objectKey', shared))

/**
 * The next page of a table's rows, in id order: every row on a record of an
 * object the config has, and every row with no scope (to count the ones left).
 */
const everyRow = (after: string, known: readonly string[]) => ({
  filter: and(gt('id', after), or(isNull('scope'), and(onRecord, oneOf('objectKey', known)))),
  order: [asc('id')],
  limit: PAGE,
})

/** These rows, where they carry anything but `scope`. Part of the change: a row that is right already is not written. */
const unlike = (rows: readonly string[], scope: string | null) =>
  and(
    oneOf('id', rows),
    scope === null ? notNull('scope') : or(isNull('scope'), neq('scope', scope)),
  )

export type Backfilled = { table: string; stamped: number; left: number }

/** The hanging tables, each read and written through the store as itself. */
const sources = Effect.fn('scopes.backfill.sources')(function* () {
  const store = yield* Store
  const cfg = spoolConfig()
  const shared = sharedObjectKeys(cfg)
  const scoped = Object.keys(cfg.scopes?.objects ?? {})
  const known = Object.keys(cfg.objects)
  const page = (after: string) => everyRow(after, known)

  // Rows this would change, or would if their record had a scope: on a record of an object the config has.
  const first = {
    filter: or(
      and(isNull('scope'), onRecord, oneOf('objectKey', known)),
      staleStar(scoped),
      staleScope(shared),
    ),
  }

  // Some rows that carry a scope on a scoped object's record, to hold against their records.
  const some = {
    filter: and(notNull('scope'), neq('scope', EVERY_SCOPE), onRecord, oneOf('objectKey', scoped)),
    order: [asc('id')],
    limit: SAMPLE,
  }

  const runs: Source = {
    name: SequenceRun.name,
    page: (after) => store.find(SequenceRun, page(after)),
    stamp: (filter, scope) => store.update(SequenceRun, { filter }, { scope }),
    waiting: store.first(SequenceRun, first),
    sample: store.find(SequenceRun, some),
  }

  const all: Source[] = [
    {
      name: Activity.name,
      page: (after) => store.find(Activity, page(after)),
      stamp: (filter, scope) => store.update(Activity, { filter }, { scope }),
      waiting: store.first(Activity, first),
      sample: store.find(Activity, some),
    },
    {
      name: Task.name,
      page: (after) => store.find(Task, page(after)),
      stamp: (filter, scope) => store.update(Task, { filter }, { scope }),
      waiting: store.first(Task, first),
      sample: store.find(Task, some),
    },
    {
      name: Note.name,
      page: (after) => store.find(Note, page(after)),
      stamp: (filter, scope) => store.update(Note, { filter }, { scope }),
      waiting: store.first(Note, first),
      sample: store.find(Note, some),
    },
    {
      name: Favorite.name,
      page: (after) => store.find(Favorite, page(after)),
      stamp: (filter, scope) => store.update(Favorite, { filter }, { scope }),
      waiting: store.first(Favorite, first),
      sample: store.find(Favorite, some),
    },
    {
      name: RecordFolder.name,
      page: (after) => store.find(RecordFolder, page(after)),
      stamp: (filter, scope) => store.update(RecordFolder, { filter }, { scope }),
      waiting: store.first(RecordFolder, first),
      sample: store.find(RecordFolder, some),
    },
    {
      name: FileUpload.name,
      page: (after) => store.find(FileUpload, page(after)),
      stamp: (filter, scope) => store.update(FileUpload, { filter }, { scope }),
      waiting: store.first(FileUpload, first),
      sample: store.find(FileUpload, some),
    },
    // A sequence's runs are there only in a Spool with email sequences.
    ...(hasFeature('sequences') ? [runs] : []),
  ]

  return { all, scoped }
})

/**
 * What each of these records of one object holds as its scope, by id: "*" for
 * a shared object's record, the scope for a scoped one's, null for one that has
 * none ("*" in a record's own field is none). A record that isn't there is not
 * in the answer.
 */
const scopesOf = Effect.fn('scopes.backfill.scopesOf')(function* (
  objectKey: string,
  recordIds: readonly string[],
) {
  const store = yield* Store
  const found = new Map<string, string | null>()

  if (!Object.hasOwn(spoolConfig().objects, objectKey)) {
    return found
  }

  const table = objectTable(objectKey)
  const column = table.scope?.kind === 'own' ? table.scope.column : undefined

  const records = yield* store.find(table, {
    filter: oneOf('id', [...recordIds]),
    select: column ? ['id', column] : ['id'],
  })

  for (const record of records) {
    const scope = column === undefined ? EVERY_SCOPE : record[column]

    found.set(
      record.id,
      Is.isString(scope) && scope !== '' && (column === undefined || scope !== EVERY_SCOPE)
        ? scope
        : null,
    )
  }

  return found
})

/**
 * The hanging tables that hold rows the backfill is waiting to be run for. Two
 * kinds, each cheap enough to ask as the server starts:
 *
 * - `unsettled`: a row on a record with no scope, or with one that no longer
 *   stands ("*" on a scoped object's record, a scope on a shared object's).
 *   One row is looked for in each table, by the indexes the tables have. None
 *   of these is read by anyone it shouldn't be;
 * - `astray`: a row that carries another scope than its record's, as after a
 *   change of which field holds an object's scope. These are read by the scope
 *   they still carry, so they are looked for too: a few hundred rows of each
 *   table are held against their records. It is a sample, not a proof: rows it
 *   didn't look at may be astray when it finds none. The backfill looks at all.
 *
 * Empty in a Spool without scopes. As the backfill does, it reads every scope,
 * so it is run as the system.
 */
export type Waiting = { unsettled: string[]; astray: string[] }

export const scopesWaiting = Effect.fn('scopes.waiting')(function* () {
  const waiting: Waiting = { unsettled: [], astray: [] }

  if (!spoolConfig().scopes) {
    return waiting
  }

  const { all } = yield* sources()

  for (const source of all) {
    if (yield* source.waiting) {
      waiting.unsettled.push(source.name)
    }

    const byObject = new Map<string, Hanging[]>()

    for (const row of yield* source.sample) {
      const objectKey = row.objectKey ?? ''
      byObject.set(objectKey, [...(byObject.get(objectKey) ?? []), row])
    }

    for (const [objectKey, rows] of byObject) {
      const held = yield* scopesOf(objectKey, [...new Set(rows.map((r) => r.recordId ?? ''))])

      // A row whose record is gone is left alone by the backfill, and is not astray.
      if (rows.some((r) => held.has(r.recordId ?? '') && held.get(r.recordId ?? '') !== r.scope)) {
        waiting.astray.push(source.name)
        break
      }
    }
  }

  return waiting
})

/** What the server says when rows are waiting for the backfill, a line for each kind, or nothing when none are. */
export const waitingNotices = (waiting: {
  readonly unsettled: readonly string[]
  readonly astray: readonly string[]
}): string[] => [
  ...(waiting.unsettled.length === 0
    ? []
    : [
        `[scopes] Rows of ${waiting.unsettled.join(', ')} carry no record scope, or one from before "scopes.objects" last changed. Until they are given their record's, only a role that reaches every scope sees them. Run "spools scopes backfill" (bun run db:scopes).`,
      ]),
  ...(waiting.astray.length === 0
    ? []
    : [
        `[scopes] Rows of ${waiting.astray.join(', ')} carry another scope than their record's, as after a change of which field holds an object's scope. Until they are given their record's, whoever holds the scope a row still carries reads and changes that row (a record's timeline, tasks, notes, folder and files), though the record is no longer theirs. Run "spools scopes backfill" (bun run db:scopes) now.`,
      ]),
]

/**
 * Says at start-up when rows are waiting for the backfill. Asked once, as the
 * system; a database that can't be asked (it is down, or has no tables yet) is
 * not this check's to report. Not asked on a serverless host, which starts too
 * often to look through its tables each time: there the backfill is run after
 * every change to `scopes.objects` without being told.
 */
export const reportScopesWaiting = Effect.fn('scopes.reportWaiting')(function* () {
  if (!spoolConfig().scopes || (yield* config.serverless)) {
    return
  }

  const waiting = yield* asSystem(scopesWaiting()).pipe(
    Effect.orElseSucceed(() => ({ unsettled: [], astray: [] })),
  )

  for (const notice of waitingNotices(waiting)) {
    yield* Effect.logWarning(notice)
  }
})

/** The rows among these that carry anything but what their record holds, by the scope they are to take. */
const astray = (rows: readonly Hanging[], held: ReadonlyMap<string, string | null>) => {
  const taking = new Map<string | null, string[]>()

  for (const row of rows) {
    const scope = held.get(row.recordId ?? '')

    if (scope !== undefined && scope !== row.scope) {
      taking.set(scope, [...(taking.get(scope) ?? []), row.id])
    }
  }

  return taking
}

export const backfillScopes = Effect.fn('scopes.backfill')(function* () {
  const store = yield* Store
  const results: Backfilled[] = []

  if (!spoolConfig().scopes) {
    return results
  }

  const { all, scoped } = yield* sources()

  /**
   * Gives the rows on one object's records their record's scope, where they
   * carry another. For a scoped object the records are held while it is done,
   * and read again once they are: a record that is moving has its rows moved
   * with it in one transaction that holds it (`restamp` in store/scope.ts), so
   * this waits for a move that is under way and then finds what it left, and a
   * move that comes after waits for this and takes the rows on. Either way no
   * row is left with a scope its record has gone from. A shared object's
   * record has no scope to move between, and is not held.
   */
  const settle = Effect.fn('scopes.backfill.settle')(function* (
    source: Source,
    objectKey: string,
    rows: readonly Hanging[],
  ) {
    const recordIds = [...new Set(rows.map((r) => r.recordId ?? ''))]

    const stamp = (taking: ReadonlyMap<string | null, string[]>) =>
      Effect.forEach([...taking], ([scope, ids]) => source.stamp(unlike(ids, scope), scope)).pipe(
        Effect.map((stamped) => stamped.reduce((sum, n) => sum + n, 0)),
      )

    // Read without holding anything first: when every row is right already, nothing is held at all.
    const held = yield* scopesOf(objectKey, recordIds)
    const seen = astray(rows, held)

    // Rows with no scope anyone can be given them by, whose record is gone or has none to give.
    const left = rows.filter(
      (row) =>
        (row.scope === null || (row.scope === EVERY_SCOPE && scoped.includes(objectKey))) &&
        (held.get(row.recordId ?? '') ?? null) === null,
    ).length

    if (seen.size === 0) {
      return { stamped: 0, left }
    }

    if (!scoped.includes(objectKey)) {
      return { stamped: yield* stamp(seen), left }
    }

    const wrong = new Set([...seen.values()].flat())
    const again = rows.filter((row) => wrong.has(row.id))
    const table = objectTable(objectKey)

    const stamped = yield* store.transaction(
      Effect.gen(function* () {
        const ids = [...new Set(again.map((r) => r.recordId ?? ''))]
        yield* store.lock(table, { filter: oneOf('id', ids) })
        return yield* stamp(astray(again, yield* scopesOf(objectKey, ids)))
      }),
    )

    return { stamped, left }
  })

  for (const source of all) {
    const result: Backfilled = { table: source.name, stamped: 0, left: 0 }

    for (let after = ''; ;) {
      const rows = yield* source.page(after)
      const last = rows.at(-1)

      if (!last) {
        break
      }

      after = last.id
      const byObject = new Map<string, Hanging[]>()

      for (const row of rows) {
        if (row.objectKey && row.recordId) {
          byObject.set(row.objectKey, [...(byObject.get(row.objectKey) ?? []), row])
        } else {
          result.left++
        }
      }

      for (const [objectKey, onRecords] of byObject) {
        const settled = yield* settle(source, objectKey, onRecords)
        result.stamped += settled.stamped
        result.left += settled.left
      }

      if (rows.length < PAGE) {
        break
      }
    }

    results.push(result)
  }

  return results
})
