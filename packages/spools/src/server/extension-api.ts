import { Effect, Predicate } from 'effect'

import type { ModuleTable } from '../crm/modules'
import { SYSTEM_ACCESS } from '../crm/scopes'
import type { RunContext, RunResult } from './actions'
import * as actions from './actions'
import * as appLimits from './app-limits'
import * as appVault from './app-vault'
import * as files from './files'
import * as integrations from './integrations'
import * as kept from './kept'
import * as portals from './portals'
import type { CrmValue, RecordInput } from './records'
import * as records from './records'
import {
  carriedPerson,
  carriedPortalRequest,
  carrying,
  CurrentPortal,
  CurrentRecord,
} from './runtime/access'
import { type AppServices, filesProblems, runServer } from './runtime/app'
import { Invalid, portalRefused, type ScopeRefused } from './runtime/errors'
import type { Hit, Limit } from './runtime/rate-limit'
import * as service from './service'
import * as signals from './signals'
import { spool } from './spool'
import type { Query, Which } from './store/query'
import { Store } from './store/store'
import { Users } from './users'
import * as workspace from './workspace'

/**
 * The framework, as promises, for code that isn't written with Effect: an
 * app's `src/app/extensions.ts` (hooks, handlers, run targets) and scripts.
 * Each function runs the Effect version on the server's runtime. A failure
 * rejects with the typed error itself, whose `message` is written for staff.
 *
 * Import from here, not from the modules: those export Effects, and
 * `await`ing an Effect does nothing (see docs/server-code.md).
 */

export type { RecordRef } from './files'
export type { Connection, ConnectionGroup, IntegrationProvider } from './integrations'
export type { ActivityInput, CrmRecord, ListQuery } from './records'
export { runServer } from './runtime/app'
export type { CrmUser } from './users'

/**
 * Runs your code as the server itself: every scope, read and write, in a
 * Spool with record scopes, and every object, whatever the roles of the
 * teammate it was called for. For a script (a seed, an import, a migration) and for
 * the rare hook that must reach beyond whoever caused it. Inside a hook your
 * code already works with the access of the person who caused it; anywhere
 * else nothing is assumed, and a scoped record is refused until the code says
 * whose work it is. Each use is a place where scopes don't apply: keep them few.
 *
 *   await asSystem(() => createRecord('contacts', { name: 'Ada', branch: 'north' }, null))
 */
export const asSystem = <A>(work: () => Promise<A>): Promise<A> =>
  // The system is bound to no record: saying so lifts a grant's one record with its scope, and a
  // portal member's fields. Inside a portal route it is the one way to reach past them.
  carrying(SYSTEM_ACCESS, work, carriedPerson(), null, null, null, carriedPortalRequest(), 'system')

/**
 * What a function here is about, for work that is bound to one record. A
 * workflow started for a record calls the tool API under a grant made for that
 * record, and a change it makes there runs your hooks and automations: what
 * they do through these functions is about that record too, as the tool call
 * was (`BOUND_DECISIONS` in tools.ts).
 *
 * - a record (its object and id): run when it is the bound one, refused otherwise;
 * - `others`: it reaches other records, or can't say which it is about, so it is refused;
 * - `free`: it reaches no record, and writes nothing in the CRM.
 *
 * `getAccessToken` and `findConnections` are free, on purpose. They hand your
 * code a credential for another service, the team's included, and a hook that
 * a workflow's write-back sets off is exactly where an app pushes a changed
 * record to the books or the phone system. A token is no way into the CRM's
 * records, and what your code sends with it is your code's to decide: the
 * binding keeps the CRM's own records to one, not what leaves for a service
 * you connected. Nothing here writes to Marketing, which every scope reads.
 *
 * Every function has to say, so a new one doesn't build until it does. Work
 * that is bound to no record (someone signed in, a script, `asSystem`) runs
 * them all as before.
 */
type About =
  | 'free'
  | 'others'
  | { objectKey: string | null | undefined; recordId: string | null | undefined }

/**
 * What a portal member's request may reach of these functions (docs/portals.md):
 * records, through the portal's fields (store/portal.ts), and a module's own
 * private tables, which are its bookkeeping and never CRM records
 * (`moduleTables`: a module ships a portal with the tables its routes keep). The
 * rest reach the team, credentials, the timeline, tasks, notes, folders or
 * actions, which are no portal's, and are refused until the code says `asSystem`.
 */
const OPEN_TO_PORTALS = new Set([
  'getRecord',
  'listRecords',
  'countMatching',
  'createRecord',
  'updateRecord',
  // Only where the portal says `delete: true`, of records in the member's reach to write.
  'deleteRecord',
  'startPortalUpload',
  'finishPortalUpload',
  'portalFileLink',
  'listPortalFiles',
  'readPortalFile',
  // An app's own counters, apart from the framework's (app-limits.ts).
  'hitLimit',
  'consumeLimit',
  // Says nothing of a key the member can't read (signals.ts `changedSinceFor`).
  'changedSince',
  'moduleTables.find',
  'moduleTables.first',
  'moduleTables.count',
  'moduleTables.insert',
  'moduleTables.update',
  'moduleTables.remove',
])

const bound = <A, E>(
  name: string,
  about: About,
  program: Effect.Effect<A, E, AppServices>,
): Effect.Effect<A, E | Invalid | ScopeRefused, AppServices> =>
  Effect.gen(function* () {
    const member = yield* CurrentPortal

    if (member && !OPEN_TO_PORTALS.has(name)) {
      return yield* portalRefused(
        `${name} is not open to a portal member's request (the portal "${member.portal}"). Code that must reach it says so with asSystem(...).`,
      )
    }

    const record = yield* CurrentRecord

    const within =
      !record ||
      about === 'free' ||
      (about !== 'others' &&
        about.objectKey === record.objectKey &&
        about.recordId === record.recordId)

    if (!within) {
      return yield* new Invalid({
        message: `This work was started under a grant made for one record, and ${name} ${about === 'others' ? 'reaches others' : 'was asked about another'}. It was not run. Work that must reach further says so with asSystem(...).`,
      })
    }

    return yield* program
  })

/** Whether the Spool has a file store and it is set up. Answers at once. */
export const filesConfigured = (): boolean => filesProblems().length === 0

/** A record's own folder in the file store, made the first time it is asked for. */
export const recordFolder = (
  objectKey: string,
  recordId: string,
): Promise<{ folderId: string; path: string }> =>
  runServer(bound('recordFolder', { objectKey, recordId }, files.recordFolder(objectKey, recordId)))

/** Give one record another record's folder (a won deal handing over to a job). */
export const shareRecordFolder = (from: files.RecordRef, to: files.RecordRef): Promise<void> =>
  runServer(bound('shareRecordFolder', 'others', files.shareRecordFolder(from, to)))

/** Everyone who may use the CRM, by name. */
export const listCrmUsers = () =>
  runServer(
    bound(
      'listCrmUsers',
      'free',
      Users.use((users) => users.team),
    ),
  )

/** A person some code is acting for: `ctx.actor` in a handler, or their id. `null` is nobody (a script, an automation that ran by itself). */
type For = string | { id: string } | null

/** The person's id, or null for nobody. A value that is missing where a person was asked for is nobody too. */
const idOf = (person: For | undefined) =>
  person === undefined || person === null ? null : Predicate.isString(person) ? person : person.id

/**
 * A current access token for an account connected on the Integrations page
 * (refreshed when it is about to expire). For an app's handlers that call the
 * provider's API.
 *
 *   getAccessToken(id, { as: ctx.actor })   for whoever pressed the button
 *   getAccessToken(id)                      for code nobody is behind: a schedule, a webhook
 *
 * With `as`, the token is only given if that person is on the access list and
 * the connection is theirs or is shared. If `as` turns out to be nobody
 * (`ctx.actor` is `null` when an automation or a script ran the handler), the
 * call is refused: it is never taken to mean "trusted". To act with no person
 * behind the call, say so by leaving the second argument out.
 */
export const getAccessToken = (connectionId: string, options?: { as: For }): Promise<string> =>
  runServer(
    bound(
      'getAccessToken',
      'free',
      options === undefined
        ? integrations.getAccessToken(connectionId)
        : integrations.getAccessToken(connectionId, undefined, idOf(options.as)),
    ),
  )

/**
 * Connections, to find which account to act with. Never return these to a browser.
 *
 *   findConnections({ provider: 'books', shared: 'team' })     the company's
 *   findConnections({ provider: 'books', group: 'north' })     one branch's
 *   findConnections({ provider: 'phone', userId })             a teammate's own
 *
 * `usableBy` keeps only what that person may use. When it is there and names
 * nobody (`usableBy: ctx.actor` with no actor), nothing is found. Leave it out
 * in code nobody is behind.
 */
export const findConnections = (
  filter: Omit<integrations.ConnectionFilter, 'usableBy'> & { usableBy?: For } = {},
) => {
  const { usableBy, ...rest } = filter

  return runServer(
    bound(
      'findConnections',
      'free',
      integrations.findConnections(
        Object.hasOwn(filter, 'usableBy') ? { ...rest, usableBy: idOf(usableBy) } : rest,
      ),
    ),
  )
}

/** Run a config target (`"swirls:<name>"`, `"campaign:<name>"`, `"local:<name>"`, or an app's own kind). */
export const runTarget = (target: string, ctx: RunContext): Promise<RunResult> =>
  runServer(
    bound(
      'runTarget',
      { objectKey: ctx.objectKey, recordId: ctx.record.id },
      actions.runTarget(target, ctx),
    ),
  )

/**
 * A framework function, as a promise, with what it is about for work bound to
 * one record (`About`). Looked up when called, not when this file loads:
 * src/app/extensions.ts imports this file, and the modules here import
 * extensions.ts, so at load time they may not be ready yet.
 */
const promised =
  <Args extends unknown[], A, E>(
    name: string,
    f: () => (...args: Args) => Effect.Effect<A, E, AppServices>,
    about: (...args: Args) => About,
  ) =>
  (...args: Args): Promise<A> =>
    runServer(bound(name, about(...args), f()(...args)))

/** The record a filter names, or `others` when it names none: a list of everything in reach. */
const named = (filter?: { objectKey?: string | null; recordId?: string | null }): About =>
  filter?.objectKey && filter.recordId
    ? { objectKey: filter.objectKey, recordId: filter.recordId }
    : 'others'

// ── Records: writes go through the service, so hooks, the timeline and automations run ──

/** Create a record as `actor`: validated against the config, with its hooks, timeline entry and automations. */
export const createRecord = promised(
  'createRecord',
  () => service.createRecord,
  () => 'others',
)

/** Change a record as `actor`. Null when it no longer exists. */
export const updateRecord = promised(
  'updateRecord',
  () => service.updateRecord,
  (objectKey, recordId) => ({ objectKey, recordId }),
)

/** Delete a record as `actor`. False when it was already gone. */
export const deleteRecord = promised(
  'deleteRecord',
  () => service.deleteRecord,
  (objectKey, recordId) => ({ objectKey, recordId }),
)

/** One record with its related records, or null. */
export const getRecord = promised(
  'getRecord',
  () => records.getRecord,
  (objectKey, recordId) => ({ objectKey, recordId }),
)

/** A page of an object's records: text search, `where`, filters, sort. */
export const listRecords = promised(
  'listRecords',
  () => records.listRecords,
  () => 'others',
)

/** How many records match a query. */
export const countMatching = promised(
  'countMatching',
  () => records.countMatching,
  () => 'others',
)

// ── The timeline ────────────────────────────────────────────────────────────

/** Put an entry on a record's timeline. */
export const addActivity = promised('addActivity', () => records.addActivity, named)

/** A record's timeline, newest first. */
export const listActivities = promised(
  'listActivities',
  () => records.listActivities,
  (objectKey, recordId) => ({ objectKey, recordId }),
)

// ── Tasks and notes ─────────────────────────────────────────────────────────

export const listTasks = promised('listTasks', () => workspace.listTasks, named)
export const createTask = promised('createTask', () => workspace.createTask, named)

/** By the task's id, which doesn't say whose record it is on: refused for work bound to one record. */
export const updateTask = promised(
  'updateTask',
  () => workspace.updateTask,
  () => 'others',
)

export const deleteTask = promised(
  'deleteTask',
  () => workspace.deleteTask,
  () => 'others',
)

export const listNotes = promised('listNotes', () => workspace.listNotes, named)
export const createNote = promised('createNote', () => workspace.createNote, named)

// ── A module's private tables ───────────────────────────────────────────────

/**
 * A module's own table, when this Spool uses the module: the table itself, or
 * a refusal that names the module. A table of another kind (a system table, an
 * object's) isn't a module's and doesn't type-check here.
 */
const installedTable = <Row, Insert>(table: ModuleTable<string, Row, Insert>) => {
  const using = spool().installed.some(
    (module) =>
      module.name === table.module && module.tables.some((own) => own.name === table.name),
  )

  return using
    ? Effect.succeed(table)
    : Effect.fail(
        new Invalid({
          message: `The table "${table.name}" is module "${table.module}"'s, which this Spool doesn't use (or which doesn't list it in "tables").`,
        }),
      )
}

/**
 * A module's private tables (`moduleTable` in `@swirls/spools/module`), as
 * promises: what a module's hooks, handlers and pages read and write them with.
 * They go through the store, so they work on every database, with no SQL. The
 * tables are no record's and have no scope: in a Spool with record scopes they
 * are shared, as an adapter's tables are, and under a grant made for one
 * record they are as reachable as a connection's token (`About` above: they
 * hold no record).
 *
 *   await moduleTables.insert(Decisions, { requestId, decision: 'approved', decidedBy: actor?.id ?? null })
 *   const made = await moduleTables.find(Decisions, { where: { requestId }, order: [{ by: 'createdAt', dir: 'desc' }] })
 */
export const moduleTables = {
  /** The rows that match, in order. */
  find: <Row, Insert, S extends keyof Row = keyof Row>(
    table: ModuleTable<string, Row, Insert>,
    query?: Query<Row, S>,
  ) =>
    runServer(
      bound(
        'moduleTables.find',
        'free',
        Effect.flatMap(installedTable(table), (own) =>
          Store.use((store) => store.find(own, query)),
        ),
      ),
    ),
  /** The first row that matches, or null. */
  first: <Row, Insert, S extends keyof Row = keyof Row>(
    table: ModuleTable<string, Row, Insert>,
    query: Query<Row, S>,
  ) =>
    runServer(
      bound(
        'moduleTables.first',
        'free',
        Effect.flatMap(installedTable(table), (own) =>
          Store.use((store) => store.first(own, query)),
        ),
      ),
    ),
  /** How many rows match. */
  count: <Row, Insert>(table: ModuleTable<string, Row, Insert>, which?: Which<Row>) =>
    runServer(
      bound(
        'moduleTables.count',
        'free',
        Effect.flatMap(installedTable(table), (own) =>
          Store.use((store) => store.count(own, which)),
        ),
      ),
    ),
  /** Add a row, and get it back as stored. */
  insert: <Row, Insert>(table: ModuleTable<string, Row, Insert>, values: Insert) =>
    runServer(
      bound(
        'moduleTables.insert',
        'free',
        Effect.flatMap(installedTable(table), (own) =>
          Store.use((store) => store.insert(own, values)),
        ),
      ),
    ),
  /** Change every row that matches, in one step, and say how many there were. */
  update: <Row, Insert>(
    table: ModuleTable<string, Row, Insert>,
    which: Which<Row>,
    changes: Partial<Insert>,
  ) =>
    runServer(
      bound(
        'moduleTables.update',
        'free',
        Effect.flatMap(installedTable(table), (own) =>
          Store.use((store) => store.update(own, which, changes)),
        ),
      ),
    ),
  /** Delete every row that matches, and say how many there were. */
  remove: <Row, Insert>(table: ModuleTable<string, Row, Insert>, which: Which<Row>) =>
    runServer(
      bound(
        'moduleTables.remove',
        'free',
        Effect.flatMap(installedTable(table), (own) =>
          Store.use((store) => store.remove(own, which)),
        ),
      ),
    ),
}

// ── Portals (docs/portals.md) ────────────────────────────────────────────────

export type { PortalUpload, PortalUploadRules, PortalUploadTicket } from './portals'

/**
 * Reserves an upload by the portal member a route is running for, into one
 * folder of a record's folder that their portal names, of a type the route
 * accepts and no larger than it takes. The member's device then PUTs the bytes
 * to `url` with `headers`, and the route calls `finishPortalUpload`.
 */
export const startPortalUpload = (
  upload: portals.PortalUpload,
  rules: portals.PortalUploadRules,
): Promise<portals.PortalUploadTicket> =>
  runServer(bound('startPortalUpload', 'free', portals.startPortalUpload(upload, rules)))

/** Confirms a portal member's own upload. Null while the store is still working on it: ask again. */
export const finishPortalUpload = (uploadId: string) =>
  runServer(bound('finishPortalUpload', 'free', portals.finishPortalUpload(uploadId)))

/**
 * A link to one file for the portal member a route is running for: a file in
 * a folder of a record's folder their portal names, on a record they read.
 * Members are never handed a store link but through this.
 */
export const portalFileLink = (file: {
  objectKey: string
  recordId: string
  folder: string
  fileId: string
}) => runServer(bound('portalFileLink', 'free', portals.portalFileLink(file)))

// ── Rate limits for an app's own code (src/server/app-limits.ts) ───────────

export type { Hit, Limit } from './runtime/rate-limit'

/**
 * Counts one for `key` in your own `bucket` when it is under `limit`
 * (`{ max, windowMs }`). `{ allowed: false, retryAfter }` (seconds) when it
 * isn't. Counted apart from the framework's limits, by the Spool's
 * `RateLimiter`. Open in a portal member's request too.
 */
export const hitLimit = (bucket: string, key: string, limit: Limit): Promise<Hit> =>
  runServer(bound('hitLimit', 'free', appLimits.hitLimit(bucket, key, limit)))

/**
 * Counts `amount` against `key` in your own `bucket`, in the fixed window of
 * `limit.windowMs` now is in, when all of it fits under `limit.max`; nothing
 * when it doesn't.
 */
export const consumeLimit = (
  bucket: string,
  key: string,
  amount: number,
  limit: Limit,
): Promise<Hit> =>
  runServer(bound('consumeLimit', 'free', appLimits.consumeLimit(bucket, key, amount, limit)))

// ── Kept fields (src/server/kept.ts) ───────────────────────────────────────

/**
 * Writes fields the server keeps on a record for itself (only fields the
 * config marks `readonly`): no timeline line, hooks or automations, as the
 * server. With `when`, only if the record still holds those values once held.
 * The record as written, or null when it is gone or `when` no longer holds.
 * Not open to a portal member's request but through `asSystem`.
 */
export const writeKeptFields = (
  objectKey: string,
  recordId: string,
  values: RecordInput,
  options?: { when?: Record<string, CrmValue> },
) =>
  runServer(
    bound(
      'writeKeptFields',
      { objectKey, recordId },
      kept.writeKeptFields(objectKey, recordId, values, options),
    ),
  )

// ── The vault, for an app's own secrets (src/server/app-vault.ts) ──────────

/**
 * Seal text for `owner` (a name for where it is kept, such as
 * `propertyRecords:<id>:gateCode`) before storing it. Refused without a vault:
 * nothing is ever stored in the clear. Not open to a portal member's request
 * but through `asSystem`.
 */
export const sealText = (text: string, owner: string): Promise<string> =>
  runServer(bound('sealText', 'free', appVault.sealText(text, owner)))

/** The text `sealText` sealed for the same `owner`. Text in the clear, or sealed for another owner, is refused. */
export const openText = (sealed: string, owner: string): Promise<string> =>
  runServer(bound('openText', 'free', appVault.openText(sealed, owner)))

/** Why the vault can't seal, or null when it can. */
export const vaultProblem = (): Promise<string | null> =>
  runServer(bound('vaultProblem', 'free', appVault.vaultProblem))

export type { PortalFile, PortalFileBytes, PortalFolderFiles } from './portals'
export { PORTAL_READ_MAX_BYTES } from './portals'

/**
 * The files in a record's folders that the member's portal names (`folder`
 * alone, or every one), for a record they read: name, size, type and when it
 * was added, never who added it or where it is in the store.
 */
export const listPortalFiles = (where: {
  objectKey: string
  recordId: string
  folder?: string | undefined
}): Promise<readonly portals.PortalFolderFiles[]> =>
  runServer(bound('listPortalFiles', 'free', portals.listPortalFiles(where)))

/**
 * One file's bytes for the member's route to look at, under the same reach as
 * `portalFileLink`, refused past `maxBytes` (at most `PORTAL_READ_MAX_BYTES`).
 */
export const readPortalFile = (
  file: { objectKey: string; recordId: string; folder: string; fileId: string },
  options: { maxBytes: number },
): Promise<portals.PortalFileBytes> =>
  runServer(bound('readPortalFile', 'free', portals.readPortalFile(file, options)))

// ── Change signals (src/server/signals.ts) ──────────────────────────────────

export type { ChangedSince } from './signals'

/**
 * Which of these keys changed since `token` (what the last call answered, for
 * the same keys in the same order), and the token to send next time: for a
 * front end of the app's own that refreshes live, such as a portal's. A key is
 * an object's (`"jobs"`) or a record's (`"jobs:<id>"`), up to ten. It answers
 * for whoever the code runs for: in a `portalRoute`, a key of an object the
 * member's portal reads nothing of, or of a record they can't read, says
 * nothing (as if it never changed); for a teammate, the same by their roles
 * and scopes. Outside both it is the server's, and says what changed.
 */
export const changedSince = (
  keys: readonly string[],
  token?: string,
): Promise<signals.ChangedSince> => {
  const asked = Effect.gen(function* () {
    const input = signals.changedSinceInput.safeParse({ keys, token })

    if (!input.success) {
      return yield* new Invalid({
        message: 'changedSince takes up to ten keys, each an object key or "<object>:<record id>"',
      })
    }

    return yield* signals.changedSinceFor(input.data)
  })

  return runServer(bound('changedSince', 'free', asked))
}
