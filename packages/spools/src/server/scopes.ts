import { createHmac, timingSafeEqual } from 'node:crypto'

import { Clock, Context, Effect, Layer, Predicate } from 'effect'
import { z } from 'zod'

import {
  accessFrom,
  DEFAULT_GRANT_MINUTES,
  EVERY_SCOPE,
  everyonesNow,
  holdableScopes,
  NO_ACCESS,
  type ScopeAccess,
  type ScopeGrant,
  type ScopeInfo,
  scopeKey,
  type ScopeSession,
  SYSTEM_ACCESS,
} from '../crm/scopes'
import type { RecordInput } from './records'
import {
  type BoundRecord,
  CurrentAccess,
  CurrentObjectAccess,
  CurrentPerson,
  CurrentPortal,
  CurrentRecord,
  NamedLift,
  PortalWriter,
} from './runtime/access'
import * as config from './runtime/config'
import {
  type AuthError,
  type ExtensionError,
  fromHook,
  Invalid,
  ScopeRefused,
  type Timeout,
} from './runtime/errors'
import { crmConfig, objectTable, spool } from './spool'
import type { CrmRecord } from './store/objects'
import type { CrmUser } from './users'

/**
 * Record scopes on the server: who holds which scope (`Scopes`), and running a
 * program as someone (`asUser`), as the server itself (`asSystem`) or with an
 * access worked out some other way (`withAccess`). What a scope is, is in
 * src/crm/scopes.ts; where it is enforced, in src/server/store/scope.ts.
 *
 */

type Failure = AuthError | Timeout | ExtensionError

/**
 * Who holds which scope, and every scope there is. Answered by `scopes` in the
 * app's src/app/extensions.ts when it has one, else by the auth adapter (Clerk
 * organizations), else nobody holds anything. Tests use `Scopes.layerTest`.
 */
export class Scopes extends Context.Service<
  Scopes,
  {
    /** The scopes a person holds, each with a role from `scopes.roles` in the config. */
    readonly grants: (user: CrmUser) => Effect.Effect<ScopeGrant[], Failure>
    /** Every scope, for the switcher of someone whose role reaches all of them. */
    readonly list: Effect.Effect<ScopeInfo[], Failure>
  }
>()('spools/Scopes') {
  /** The app's own resolver (`scopes` in src/app/extensions.ts), read each time it is asked. */
  static readonly layer = Layer.succeed(
    Scopes,
    Scopes.of({
      grants: (user) => {
        const own = spool().extensions.scopes
        return own ? fromHook('scopes.grants', () => own.grants(user)) : Effect.succeed([])
      },
      list: Effect.suspend(() => {
        const own = spool().extensions.scopes?.list
        return own ? fromHook('scopes.list', () => own()) : Effect.succeed([])
      }),
    }),
  )

  /**
   * The same answers, kept for a minute per person (as the access list is), so a
   * provider that is asked over the network is not asked on every server
   * function. A change at the provider shows within the minute; switching scope
   * is not kept at all, since it is not the provider's answer.
   */
  static readonly cached = (inner: Layer.Layer<Scopes>, ttlMs = 60_000) =>
    Layer.effect(
      Scopes,
      Effect.gen(function* () {
        const scopes = yield* Scopes
        const held = new Map<string, { grants: ScopeGrant[]; expires: number }>()
        let listed: { scopes: ScopeInfo[]; expires: number } | undefined

        return Scopes.of({
          grants: Effect.fn('Scopes.grants')(function* (user) {
            const now = yield* Clock.currentTimeMillis
            const hit = held.get(user.id)

            if (hit && hit.expires > now) {
              return hit.grants
            }

            const grants = yield* scopes.grants(user)
            held.set(user.id, { grants, expires: now + ttlMs })
            return grants
          }),
          list: Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis

            if (listed && listed.expires > now) {
              return listed.scopes
            }

            const all = yield* scopes.list
            listed = { scopes: all, expires: now + ttlMs }
            return all
          }),
        })
      }),
    ).pipe(Layer.provide(inner))

  /**
   * The same answers, with only the scopes there are in this Spool
   * (`holdableScopes` in src/crm/scopes.ts): a scope a person holds counts
   * only when it is one, and the list is only of those. Every resolver is
   * behind this (runtime/app.ts), so nothing downstream has to ask again, and a
   * scope someone got themselves handed at the sign-in provider (an
   * organization they created) gives them nothing: not its own records, of
   * which there are none, and not the right to change what is shared, which
   * goes to whoever writes some scope. A role that reaches every scope is not a
   * scope's, and counts as the resolver says: where it may be held from is the
   * resolver's to keep (`everyScopeFrom` for Clerk).
   */
  static readonly holdable = (inner: Layer.Layer<Scopes>) =>
    Layer.effect(
      Scopes,
      Effect.gen(function* () {
        const scopes = yield* Scopes

        return Scopes.of({
          grants: Effect.fn('Scopes.holdable.grants')(function* (user) {
            const roles = crmConfig().scopes?.roles ?? {}
            const granted = yield* scopes.grants(user)
            const everywhere = (role: string) => Object.hasOwn(roles, role) && roles[role]?.all

            // Nothing to ask the list about when every grant is head office's, or there are none.
            if (granted.every((grant) => everywhere(grant.role))) {
              return granted
            }

            const listed = yield* scopes.list

            const holdable = holdableScopes(
              crmConfig(),
              listed.map((each) => each.key),
            )

            return granted.filter((grant) => everywhere(grant.role) || holdable(grant.scope))
          }),
          list: Effect.map(scopes.list, (listed) => {
            const holdable = holdableScopes(
              crmConfig(),
              listed.map((each) => each.key),
            )

            return listed.filter((each) => holdable(each.key))
          }),
        })
      }),
    ).pipe(Layer.provide(inner))

  /** These people hold these scopes, by user id, and nobody else holds any (tests, the development sign-in). */
  static readonly layerTest = (
    holding:
      | Readonly<Record<string, readonly ScopeGrant[]>>
      | (() => Readonly<Record<string, readonly ScopeGrant[]>>),
    scopes: readonly ScopeInfo[] = [],
  ) =>
    Layer.succeed(
      Scopes,
      Scopes.of({
        grants: (user) =>
          Effect.sync(() => {
            const held = Predicate.isFunction(holding) ? holding() : holding
            return [...(Object.hasOwn(held, user.id) ? (held[user.id] ?? []) : [])]
          }),
        list: Effect.sync(() => [...scopes]),
      }),
    )
}

/**
 * The access of work done for one record, with nobody signed in: a sequence's
 * next email, which reads its record and writes on its timeline. It reaches the
 * record's scope and nothing else. A row with no scope (written before scopes
 * were turned on, and not backfilled) gives no access at all: its work is held
 * until `spools scopes backfill` has said whose it is.
 */
export const scopeOnly = (scope: string | null): ScopeAccess =>
  scope === null
    ? NO_ACCESS
    : { read: [scope], write: [scope], active: scope === EVERY_SCOPE ? null : scope }

/**
 * Refuses a change the person can't make, before anything else is done about
 * it: the app's `before` hooks run, a workflow starts and an email is sent
 * only for a change that can go ahead. The store refuses it too; this is so
 * nothing outside the database has happened by then. `record` is the record
 * being changed, or nothing for a new one, and `values` what the change says:
 * a scope it names (a new record's, or the one a record is moved to) has to be
 * one the person may write as well.
 *
 * With nobody said it refuses, as the store does for every record, a shared
 * object's included: work with nobody signed in says it is the system's
 * (`asSystem`), or carries a grant.
 */
export const mustWrite = Effect.fn('scopes.mustWrite')(function* (
  objectKey: string,
  record?: CrmRecord,
  values?: RecordInput,
) {
  if (!scopesOn()) {
    return undefined
  }

  const access = yield* CurrentAccess

  if (!access) {
    return yield* new ScopeRefused({
      message: `Nothing said whose work this is, so ${objectKey} can't be changed. Work with nobody signed in runs inside asSystem(...), or carries a grant.`,
    })
  }

  if (access.write === 'all') {
    return undefined
  }

  const scope = record ? recordScope(objectKey, record) : null
  const writes = scope === null ? access.write.length > 0 : access.write.includes(scope)

  if (!writes) {
    return yield* new Invalid({ message: 'You can look at these records, but not change them.' })
  }

  const marker = Object.hasOwn(crmConfig().objects, objectKey)
    ? objectTable(objectKey).scope
    : undefined

  const named = marker?.kind === 'own' && values ? values[marker.column] : undefined

  // What the scope may be is the store's to say ("*", a value the field doesn't offer). Here it
  // is only whether a scope the store would take is one this person may write.
  if (Predicate.isString(named) && named !== '' && named !== scope && offered(objectKey, named)) {
    const label = (crmConfig().scopes?.label ?? 'scope').toLowerCase()

    return access.write.includes(named)
      ? undefined
      : yield* new Invalid({
          message: record
            ? `You can't move records to that ${label}.`
            : `You can't add records to that ${label}.`,
        })
  }

  return undefined
})

/** Whether a value could be a record's scope at all: not "*", and one of the options when the scope field is a select. */
const offered = (objectKey: string, scope: string): boolean => {
  const crm = crmConfig()
  const fieldKey = crm.scopes?.objects[objectKey]
  const field = fieldKey === undefined ? undefined : crm.objects[objectKey]?.fields[fieldKey]

  return (
    scope !== EVERY_SCOPE &&
    (field?.type !== 'select' || field.options.some((option) => option.value === scope))
  )
}

/**
 * Refuses a scope for a record that the resolver doesn't list: a mistyped key
 * would make a record that only a role reaching every scope ever sees. The
 * store has already refused "*" and, for a select field, a value that isn't an
 * option (store/scope.ts); this is for a scope kept as text or as a relation,
 * which only the resolver can name. A resolver that lists no scopes (an app's
 * own with no `list`) is not asked: there is nothing to check against. Nor is
 * it asked about the scope a record already has (`record`): a record filed
 * under a scope that has since gone can still be changed, and moved out of it.
 */
export const mustBeScope = Effect.fn('scopes.mustBeScope')(function* (
  objectKey: string,
  values: RecordInput,
  record?: CrmRecord,
) {
  const marker =
    scopesOn() && Object.hasOwn(crmConfig().objects, objectKey)
      ? objectTable(objectKey).scope
      : undefined

  const scope = marker?.kind === 'own' ? values[marker.column] : undefined

  if (
    !Predicate.isString(scope) ||
    scope === '' ||
    (record && scope === recordScope(objectKey, record))
  ) {
    return undefined
  }

  const known = yield* (yield* Scopes).list

  return known.length === 0 || known.some((each) => each.key === scope)
    ? undefined
    : yield* new Invalid({
        message: `There is no ${(crmConfig().scopes?.label ?? 'scope').toLowerCase()} "${scope}".`,
      })
})

/**
 * What to say at start-up when an object's scope is kept in a text or relation
 * field and no scope is listed: the config names none for such a field, so
 * nobody holds one, and its records are only there for a role that reaches
 * every scope. Null when there is nothing to say.
 */
export const unlistedNotice = (listed: number): string | null => {
  const crm = crmConfig()

  const open = Object.entries(crm.scopes?.objects ?? {}).flatMap(([objectKey, fieldKey]) =>
    crm.objects[objectKey]?.fields[fieldKey]?.type === 'select' ? [] : [objectKey],
  )

  return open.length > 0 && listed === 0
    ? `[scopes] No scope is listed, and the scope of ${open.join(', ')} is kept in a text or relation field, which names none: nobody holds one of theirs. List the scopes there are (clerk({ scopesFrom }), devAuth({ scopes: { list } }), or "list" in your own scopes resolver).`
    : null
}

/** Says so at start-up. A resolver that can't be asked (the provider is down) is not this check's to report. */
export const reportUnlisted = Effect.fn('scopes.reportUnlisted')(function* () {
  if (!scopesOn()) {
    return
  }

  const listed = yield* (yield* Scopes).list.pipe(Effect.orElseSucceed((): ScopeInfo[] => []))
  const notice = unlistedNotice(listed.length)

  if (notice !== null) {
    yield* Effect.logWarning(notice)
  }
})

/**
 * Whether whoever this work is for can change nothing at all, in a Spool with
 * record scopes: a read-only role, or nobody's role. False when nobody is said
 * (a schedule's tick, a workflow's answer): there is no person to ask about.
 */
export const changesNothing = Effect.map(
  CurrentAccess,
  (access) => scopesOn() && !!access && access.write !== 'all' && access.write.length === 0,
)

/**
 * Refuses a change to what is no record's (a marketing post, a connection the
 * team shares) for a person who can change nothing. A role says what someone
 * may do with records, and someone who may change none of them changes nothing
 * else of the business's either: they read Marketing and Integrations, and
 * every write and everything sent out from there is refused before it
 * happens, in `said`'s words. Nothing to check in a Spool without scopes.
 */
export const mustChange = Effect.fn('scopes.mustChange')(function* (said: string) {
  return (yield* changesNothing) ? yield* new Invalid({ message: said }) : undefined
})

/** Whether this Spool has scopes at all (`scopes` in crm.config.json). */
export const scopesOn = (): boolean => crmConfig().scopes !== undefined

/** Runs a program with this access, whatever was set outside it. */
export const withAccess =
  (access: ScopeAccess) =>
  <A, E, R>(program: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(program, CurrentAccess, access)

/**
 * Runs a program as the server itself: every scope, read and write. For work
 * nobody is signed in for (finding the sequence emails that are due, a
 * backfill, a seed script). Each use is a place where scopes don't apply, so
 * there should be few, and each should say why.
 *
 * Inside a portal member's request it lifts the portal's field allowlist too
 * (store/portal.ts): the server's own work is not the member's. It is the one
 * escape an app's portal route uses, so a search for `asSystem` finds every
 * place a portal route reaches past what its members may.
 *
 * And it lifts role access (object-access.ts): nothing is kept from the
 * server's own work, whichever teammate's request it runs in. The promise
 * `asSystem` of `@swirls/spools/extensions` does the same.
 */
export const asSystem = <A, E, R>(program: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  withAccess(SYSTEM_ACCESS)(
    program.pipe(
      Effect.provideService(CurrentPortal, null),
      Effect.provideService(PortalWriter, null),
      Effect.provideService(CurrentObjectAccess, null),
      // Asked for by name: the app's code may run inside it (access.ts `appCodeMayRun`).
      Effect.provideService(NamedLift, 'system'),
    ),
  )

/**
 * The framework's own bookkeeping inside a portal member's request: the line
 * on the timeline that says the member changed a record, the record read back
 * before a change and handed to the app's hooks, a record's folder found for
 * an upload. It lifts the portal's field allowlist (store/portal.ts) and
 * nothing else: unlike `asSystem` it keeps the member's own access, so record
 * scopes still hold for it. A sibling of `asSystem`, not the same function,
 * because bookkeeping done for a member must never reach a scope the member
 * doesn't hold. Never hand what it reads to the member unprojected.
 */
export const portalBookkeeping = <A, E, R>(
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.flatMap(Effect.all([CurrentPortal, PortalWriter]), ([member, writer]) =>
    program.pipe(
      Effect.provideService(CurrentPortal, null),
      // Whose bookkeeping it is stays known: a refusal is still worded for them (PortalWriter).
      Effect.provideService(PortalWriter, member ?? writer),
    ),
  )

/**
 * The config's automations after a portal member's change, as the server's
 * own work: they are the Spool's, written in crm.config.json, and may run the
 * app's `local:` handlers, which then reach past the member's portal (its
 * fields and rows lifted, as after a teammate's change; the member's record
 * scope kept). Nothing they produce is handed to the member: the record the
 * change answers with is projected before (service.ts). The one place the
 * framework runs the app's code with a member's portal lifted, named so a
 * search finds it. They run inside the member's request, as a teammate's do:
 * not after the answer, where a serverless host may freeze the work and a
 * failure would be told to nobody.
 */
export const automationsAsServer = <A, E, R>(
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  program.pipe(
    Effect.provideService(CurrentPortal, null),
    Effect.provideService(PortalWriter, null),
    Effect.provideService(NamedLift, 'automations'),
  )

/** What a person may reach, working in `wanted`: from what `Scopes` says they hold and the config's roles. */
export const accessOf = Effect.fn('scopes.accessOf')(function* (
  user: CrmUser,
  wanted?: string | null,
) {
  const grants = yield* (yield* Scopes).grants(user)
  return accessFrom(crmConfig().scopes?.roles ?? {}, grants, wanted)
})

/**
 * Runs a program as a person: with what `Scopes` says they hold, narrowed to
 * the scope they asked to work in (`wanted`: a scope key, or null for all of
 * theirs). A scope they don't hold is never taken on their word: they get the
 * first one they do hold. The boundary does this for every signed-in request.
 * In a Spool without scopes there is nothing to narrow, and nobody is asked.
 */
export const asUser =
  (user: CrmUser, wanted?: string | null) =>
  <A, E, R>(program: Effect.Effect<A, E, R>): Effect.Effect<A, E | Failure, R | Scopes> =>
    scopesOn()
      ? Effect.flatMap(accessOf(user, wanted), (access) =>
          // A grant minted while this runs is this person's (`grantFor`).
          Effect.provideService(withAccess(access)(program), CurrentPerson, user.id),
        )
      : program

/** The cookie that says which scope a person asked to work in. A preference, never proof: `asUser` checks it against what they hold. */
export const SCOPE_COOKIE = 'spools-scope'

/**
 * The scope a request asks to work in, from its `SCOPE_COOKIE`: a scope's key,
 * null for "all of mine" (`*`), undefined when it doesn't say.
 */
export const wantedScope = (headers: Headers): string | null | undefined => {
  for (const part of (headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=')

    if (at < 0 || part.slice(0, at).trim() !== SCOPE_COOKIE) {
      continue
    }

    const raw = part.slice(at + 1).trim()

    try {
      const value = decodeURIComponent(raw)
      return value === EVERY_SCOPE ? null : value || undefined
    } catch {
      return undefined
    }
  }

  return undefined
}

/**
 * What the browser is told about a person's scopes, with the session: the ones
 * they may switch between, the one that is active, and whether they can write.
 * Null in a Spool without scopes.
 */
export const scopeSession = Effect.fn('scopes.scopeSession')(function* (
  user: CrmUser,
  wanted?: string | null,
) {
  const roles = crmConfig().scopes?.roles

  if (!roles) {
    return null
  }

  const scopes = yield* Scopes
  const grants = yield* scopes.grants(user)
  const access = accessFrom(roles, grants, wanted)
  const known = yield* scopes.list
  const named = (key: string): ScopeInfo => known.find((s) => s.key === key) ?? { key, label: key }
  // Every scope this person could work in: all of them for a role that reaches all, else the ones held.
  const all = accessFrom(roles, grants, null)

  const session: ScopeSession = {
    held: all.read === 'all' ? [...known] : all.read.map(named),
    active: access.active,
    key: scopeKey(access),
    canWrite: access.write === 'all' || access.write.length > 0,
    writes: access.write === 'all' ? 'all' : [...access.write],
  }

  return session
})

/** The header a call to the tool API carries its grant in. */
export const GRANT_HEADER = 'x-spools-grant'

/** How long a grant is good for: `scopes.grantMinutes` in crm.config.json, a quarter of an hour unless it says. */
const grantTtlMs = () => (crmConfig().scopes?.grantMinutes ?? DEFAULT_GRANT_MINUTES) * 60_000

/**
 * What a grant says, as it is signed: what can be read and written, the active
 * scope, who it was made for, the record it was made for (`o`, `i`), what
 * started the work (`t`), and when it ends.
 */
const grantPayload = z.object({
  r: z.union([z.literal('all'), z.array(z.string()).max(500)]),
  w: z.union([z.literal('all'), z.array(z.string()).max(500)]),
  a: z.string().nullable(),
  u: z.string().optional(),
  o: z.string().optional(),
  i: z.string().optional(),
  t: z.string().max(200).optional(),
  e: z.number(),
})

/** What a grant states, once it has been checked. */
export type Grant = {
  readonly access: ScopeAccess
  /** The person it was made for, if it was made for one. The tool route refuses it once they are off the access list. */
  readonly userId: string | null
  /** The record it was made for, if it was made for one. The tool API then answers about that record and no other. */
  readonly record: BoundRecord | null
  /** What started the work it was made for: a workflow's trigger. Stated, and signed; a tool call says nothing to check it against. */
  readonly trigger: string | null
}

/** The key grants are signed with. A deployment without one makes and takes none. */
const grantSecret = Effect.gen(function* () {
  const secret = yield* config.variable('APP_SECRET')

  if (!secret || secret.length < 32) {
    return yield* new Invalid({
      message: 'APP_SECRET must be set (32+ characters) to sign scope grants',
    })
  }

  return secret
})

const signed = (secret: string, payload: string) =>
  createHmac('sha256', secret).update(`scope-grant:${payload}`).digest('base64url')

/**
 * A signed, short-lived statement of an access, for a call that has nobody
 * signed in: the tool API. The server makes one when it starts a workflow, and
 * the workflow sends it back in `GRANT_HEADER` with each call it makes.
 * Signed with `APP_SECRET`, like an unsubscribe link, so neither a workflow nor
 * a model can widen it; and nothing but this header carries a scope, so nothing
 * a model can put in a tool call switches one. It never carries the system's
 * own access. It can say who it was made for and which record: both are
 * checked when it comes back (`toolRoute`, src/server/tools.ts).
 */
export const mintGrant = Effect.fn('scopes.mintGrant')(function* (
  access: ScopeAccess,
  options: { userId?: string; record?: BoundRecord; trigger?: string; ttlMs?: number } = {},
) {
  const secret = yield* grantSecret
  const now = yield* Clock.currentTimeMillis

  const payload = Buffer.from(
    JSON.stringify({
      r: access.read,
      w: access.write,
      a: access.active,
      u: options.userId,
      o: options.record?.objectKey,
      i: options.record?.recordId,
      t: options.trigger?.slice(0, 200),
      e: now + (options.ttlMs ?? grantTtlMs()),
    }),
  ).toString('base64url')

  return `${payload}.${signed(secret, payload)}`
})

/** What a grant states, or null when it isn't one this server signed, or has run out. */
export const openGrant = Effect.fn('scopes.openGrant')(function* (grant: string | null) {
  const [payload, signature, ...rest] = (grant ?? '').split('.')

  if (!payload || !signature || rest.length > 0) {
    return null
  }

  const secret = yield* Effect.option(grantSecret)

  if (secret._tag === 'None') {
    return null
  }

  const expected = Buffer.from(signed(secret.value, payload))
  const given = Buffer.from(signature)

  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return null
  }

  const said = yield* Effect.sync(() => {
    try {
      return grantPayload.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString())).data
    } catch {
      return undefined
    }
  })

  // Half a record is no record: a grant that names one must name all of it.
  if (
    !said ||
    said.e <= (yield* Clock.currentTimeMillis) ||
    (said.o === undefined) !== (said.i === undefined)
  ) {
    return null
  }

  const stated: Grant = {
    access: { read: said.r, write: said.w, active: said.a },
    userId: said.u ?? null,
    record:
      said.o === undefined || said.i === undefined ? null : { objectKey: said.o, recordId: said.i },
    trigger: said.t ?? null,
  }

  return stated
})

/** The access a grant states, or null when it isn't one this server signed, or has run out. */
export const readGrant = (grant: string | null) =>
  Effect.map(openGrant(grant), (stated) => stated?.access ?? null)

/**
 * Runs a program with what a grant states: its access, for the person it was
 * made for, and about the record it was made for. The tool route does this
 * once it has checked the person is still on the access list.
 */
export const withGrant =
  (grant: Grant) =>
  <A, E, R>(program: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    program.pipe(
      withAccess(grant.access),
      Effect.provideService(CurrentPerson, grant.userId),
      Effect.provideService(CurrentRecord, grant.record),
    )

/**
 * The scope of a record of an object, as its row holds it: null for a shared
 * object's, and for one with none. "*" is none: it stands for every scope, and
 * no record is filed under it (`ownScope` in store/scope.ts).
 */
export const recordScope = (objectKey: string, record: CrmRecord) => {
  const marker = Object.hasOwn(crmConfig().objects, objectKey)
    ? objectTable(objectKey).scope
    : undefined

  const value = marker?.kind === 'own' ? record[marker.column] : null
  return Predicate.isString(value) && value !== '' && value !== EVERY_SCOPE ? value : null
}

/** What a row that hangs off a record says of itself: its scope, and the record it is on. */
type Hung = {
  readonly scope: string | null
  readonly objectKey: string | null
  readonly recordId: string | null
}

/**
 * The scope a hanging row is to be taken as belonging to. Its own, unless that
 * is "*" on a record of an object that is no longer shared (`everyonesNow` in
 * src/crm/scopes.ts): such a row has no scope anyone can be given it by, as a
 * row written before scopes were turned on has none, until the backfill.
 */
export const hungScope = (row: Hung): string | null =>
  row.scope === EVERY_SCOPE && !everyonesNow(crmConfig(), row.objectKey, row.recordId)
    ? null
    : row.scope

/**
 * The grant a workflow started for a record is handed: the record's scope, to
 * read, and to write only if whoever started it could. It is made for that
 * record, so a call that carries it is answered about that record and no
 * other, and for the person whose work this is (`CurrentPerson`), so it stops
 * when they leave. Null in a Spool without scopes, and when nobody said whose
 * work this is: a workflow then has no grant, and its calls to the tool API
 * reach no scoped record.
 */
export const grantFor = Effect.fn('scopes.grantFor')(function* (
  objectKey: string,
  record: CrmRecord,
  options: { userId?: string; trigger?: string; ttlMs?: number } = {},
) {
  const access = yield* CurrentAccess

  if (!scopesOn() || !access) {
    return null
  }

  const scope = recordScope(objectKey, record)
  const reads = scope !== null && (access.read === 'all' || access.read.includes(scope))
  const writes = scope !== null && (access.write === 'all' || access.write.includes(scope))
  const userId = options.userId ?? (yield* CurrentPerson) ?? undefined

  return yield* mintGrant(
    { read: reads && scope ? [scope] : [], write: writes && scope ? [scope] : [], active: scope },
    { ...options, userId, record: { objectKey, recordId: record.id } },
  )
})
