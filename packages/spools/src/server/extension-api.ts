import { Effect, Predicate } from 'effect'
import { z } from 'zod'

import type { ModuleTable } from '../core/modules'
import { SYSTEM_ACCESS } from '../core/scopes'
import type { RunContext, RunResult } from './actions'
import * as actions from './actions'
import * as appLimits from './app-limits'
import * as appVault from './app-vault'
import * as callers from './callers'
import * as files from './files'
import * as integrations from './integrations'
import * as kept from './kept'
import type { SpoolValue, RecordInput } from './records'
import * as records from './records'
import { carriedPerson, carrying, CurrentRecord } from './runtime/access'
import { type AppServices, filesProblems, runServer } from './runtime/app'
import * as boundary from './runtime/boundary'
import type { IdempotentOptions } from './runtime/boundary'
import { fromHook, Invalid, type ScopeRefused } from './runtime/errors'
import type { Hit, Limit } from './runtime/rate-limit'
import { isVerifiedCaller, type VerifiedCaller } from './runtime/verified-caller'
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
export type { ActivityInput, SpoolRecord, ListQuery } from './records'
export { runServer } from './runtime/app'
export type { StaffUser } from './users'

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
  // The system is bound to no record: saying so lifts a grant's one record with its scope.
  carrying(SYSTEM_ACCESS, work, carriedPerson(), null, null, true)

/**
 * What a function here is about, for work that is bound to one record. A
 * workflow started for a record calls the tool API under a grant made for that
 * record, and a change it makes there runs your hooks and automations: what
 * they do through these functions is about that record too, as the tool call
 * was (`BOUND_DECISIONS` in tools.ts).
 *
 * - a record (its object and id): run when it is the bound one, refused otherwise;
 * - `others`: it reaches other records, or can't say which it is about, so it is refused;
 * - `free`: it reaches no record, and writes nothing in the Spool.
 *
 * `getAccessToken` and `findConnections` are free, on purpose. They hand your
 * code a credential for another service, the team's included, and a hook that
 * a workflow's write-back sets off is exactly where an app pushes a changed
 * record to the books or the phone system. A token is no way into the Spool's
 * records, and what your code sends with it is your code's to decide: the
 * binding keeps the Spool's own records to one, not what leaves for a service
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

const bound = <A, E>(
  name: string,
  about: About,
  program: Effect.Effect<A, E, AppServices>,
): Effect.Effect<A, E | Invalid | ScopeRefused, AppServices> =>
  Effect.gen(function* () {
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

/** Everyone who may use the Spool, by name. */
export const listStaffUsers = () =>
  runServer(
    bound(
      'listStaffUsers',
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
 * A current access token for an account connected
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

/**
 * Change the record that holds these values of the fields `by`, or make it when
 * there is none. `by` is the fields of one of the object's `unique` rules (one
 * with no `where`), which is what says there is one such record at most. Says
 * the record, and whether it was made.
 */
export const upsertRecord = promised(
  'upsertRecord',
  () => service.upsertRecord,
  () => 'others',
)

/**
 * Several record writes as one: all of them are kept, or none. Each is a
 * `create`, an `update`, an `upsert` or a `delete`, with its hooks, timeline
 * lines and automations. A new record can be named (`as`) and pointed at by a
 * later write: `{ create: 'lines', values: { jobId: { ref: 'job' } } }`. Every
 * `before` hook runs first, then every write in one transaction, then every
 * `after` hook and automation. Says the record each write left, in order, and
 * null for a delete. docs/extending.md#several-writes-as-one
 */
export const writeTogether = promised(
  'writeTogether',
  () => service.writeTogether,
  () => 'others',
)

export type { Write } from './service'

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

/** Put an entry on a record's timeline: for whoever may change the record (role access). */
export const addActivity = promised('addActivity', () => workspace.addActivityFor, named)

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

// ── Your own door: callers outside the team (docs/extending.md#building-your-own-door) ──

export { bearerToken, trustedHops } from './callers'
export { isVerifiedCaller, verifiedCaller } from './runtime/verified-caller'
export type { VerifiedCaller } from './runtime/verified-caller'
export type { IdempotentOptions } from './runtime/boundary'

/**
 * The user id a sign-in token was issued to, checked by the auth adapter
 * (locally: no network call per token), or null. `authorizedParties` are the
 * origins of the front ends whose tokens are taken; with none, only a
 * developer's or a test's server takes any.
 */
export const verifyToken = (
  token: string,
  options: { authorizedParties: readonly string[] },
): Promise<string | null> =>
  runServer(bound('verifyToken', 'free', callers.verifyToken(token, options)))

/**
 * The address a request came from, trusting as many proxies as `TRUST_PROXY`
 * says, or null when it can't be known: never count a limit by null.
 */
export const callerAddress = (headers: Headers): Promise<string | null> =>
  runServer(bound('callerAddress', 'free', callers.callerAddress(headers)))

/**
 * Runs `work` once per `Idempotency-Key` header for `caller`, and gives its
 * first answer below 500 again to every repeat of the same request (docs/
 * extending.md#idempotent-requests). The body is read first, up to
 * `bodyLimit` bytes, and `work` is handed a request that carries it again,
 * and the body as text. `caller` is made with `verifiedCaller` from identities
 * the app has verified (a user id from `verifyToken`): never anything the
 * request says of itself. It is kept apart from the framework's own callers
 * (as `app:<caller>`).
 */
export const idempotent = (
  request: Request,
  options: Omit<IdempotentOptions, 'caller'> & { readonly caller: VerifiedCaller },
  work: (request: Request, body: string) => Promise<Response>,
): Promise<Response> =>
  runServer(
    bound(
      'idempotent',
      'free',
      Effect.flatMap(appCaller(options.caller), (caller) =>
        boundary.idempotent(request, { ...options, caller }, (again, body) =>
          fromHook('idempotent', () => work(again, body)),
        ),
      ),
    ),
  )

/** An app's caller, apart from the framework's: only one `verifiedCaller` made, checked at runtime too. */
const appCaller = (caller: string) =>
  isVerifiedCaller(caller)
    ? Effect.succeed(`app:${caller}`)
    : Effect.fail(
        new Invalid({
          message: 'Say whose request this is with verifiedCaller(namespace, ...verifiedIds).',
        }),
      )

// ── Rate limits for an app's own code (src/server/app-limits.ts) ───────────

export type { Hit, Limit } from './runtime/rate-limit'

/**
 * Counts one for `key` in your own `bucket` when it is under `limit`
 * (`{ max, windowMs }`). `{ allowed: false, retryAfter }` (seconds) when it
 * isn't. Counted apart from the framework's limits, by the Spool's
 * `RateLimiter`.
 */
export const hitLimit = (bucket: string, key: string, limit: Limit): Promise<Hit> =>
  runServer(bound('hitLimit', 'free', appLimits.hitLimit(bucket, key, limit)))

/**
 * Seconds until `key` is under `limit` in your own `bucket` (0: now), counting
 * nothing: refuse an over-limit caller before doing any work.
 */
export const peekLimit = (bucket: string, key: string, limit: Limit): Promise<number> =>
  runServer(bound('peekLimit', 'free', appLimits.peekLimit(bucket, key, limit)))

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
 */
export const writeKeptFields = (
  objectKey: string,
  recordId: string,
  values: RecordInput,
  options?: { when?: Record<string, SpoolValue> },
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
 * nothing is ever stored in the clear.
 */
export const sealText = (text: string, owner: string): Promise<string> =>
  runServer(bound('sealText', 'free', appVault.sealText(text, owner)))

/** The text `sealText` sealed for the same `owner`. Text in the clear, or sealed for another owner, is refused. */
export const openText = (sealed: string, owner: string): Promise<string> =>
  runServer(bound('openText', 'free', appVault.openText(sealed, owner)))

/** Why the vault can't seal, or null when it can. */
export const vaultProblem = (): Promise<string | null> =>
  runServer(bound('vaultProblem', 'free', appVault.vaultProblem))

// ── Change signals (src/server/signals.ts) ──────────────────────────────────

export type { ChangedSince } from './signals'

export type { SignalKey } from './signals'

/** What says yes to a check of the app's: `true`, and nothing else. */
const onlyTrue = z.literal(true)

/** The keys checked and refused in one place, for both forms. */
const signalInput = (keys: readonly string[], token: string | undefined) => {
  const input = signals.changedSinceInput.safeParse({ keys, token })

  return input.success
    ? Effect.succeed(input.data)
    : Effect.fail(
        new Invalid({
          message:
            'changedSince takes up to ten keys, each an object key or "<object>:<record id>"',
        }),
      )
}

/**
 * Which of these keys changed since `token` (what the last call answered, for
 * the same keys in the same order), and the token to send next time: for a
 * front end of the app's own that refreshes live. A key is an object's
 * (`"jobs"`) or a record's (`"jobs:<id>"`), up to ten. It answers for whoever
 * the code runs for: for a teammate, a key of an object their roles keep from
 * them or a record out of their scope says nothing (as if it never changed).
 * With nobody said it is the server's, and says what changed: for a caller of
 * your own endpoint, use `changedSinceAs` with your own check.
 */
export const changedSince = (
  keys: readonly string[],
  token?: string,
): Promise<signals.ChangedSince> =>
  runServer(
    bound(
      'changedSince',
      'free',
      Effect.flatMap(signalInput(keys, token), signals.changedSinceFor),
    ),
  )

/**
 * `changedSince` for a caller your own code has already decided about:
 * `mayRead` says, key by key, whether they may know of it, and a key it
 * refuses says nothing, as if it never changed.
 */
export const changedSinceAs = (
  keys: readonly string[],
  token: string | undefined,
  mayRead: (key: signals.SignalKey) => boolean | Promise<boolean>,
): Promise<signals.ChangedSince> =>
  runServer(
    bound(
      'changedSinceAs',
      'free',
      Effect.flatMap(signalInput(keys, token), (input) =>
        signals.changedSinceAs(input, (key) =>
          fromHook('changedSinceAs', () => mayRead(key)).pipe(
            // Only `true` says yes, whatever the app's JavaScript hands back; a check that fails says no.
            Effect.map((said) => onlyTrue.safeParse(said).success),
            Effect.orElseSucceed(() => false),
          ),
        ),
      ),
    ),
  )
