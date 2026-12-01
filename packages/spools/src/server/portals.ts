import { Cause, Effect, Predicate, Stream } from 'effect'
import { HttpClient } from 'effect/http'
import { z } from 'zod'

import { MAX_UPLOAD_BYTES } from '../crm/files'
import { type PortalConfig, portalColumns, portalOriginsVariable } from '../crm/portals'
import { NO_ACCESS, type ScopeAccess } from '../crm/scopes'
import { clientIp } from './client-ip'
import { servedAs } from './downloads'
import * as recordFiles from './files'
import { CurrentObjectAccess } from './object-access'
import { memberReaches, portalActorId, portalUploader } from './portal-access'
import { getRecord } from './records'
import { Roles } from './roles'
import {
  CurrentAccess,
  CurrentPerson,
  CurrentPortal,
  CurrentRecord,
  NamedLift,
  type PortalMember,
  PortalRequest,
} from './runtime/access'
import { Auth } from './runtime/auth'
import * as config from './runtime/config'
import { FilesError, fromHook, Invalid, NotFound, portalRefused } from './runtime/errors'
import { FileStore } from './runtime/files'
import { type Identity, PortalMemory } from './runtime/portal-memory'
import { isCount, RateLimiter } from './runtime/rate-limit'
import { Tokens } from './runtime/tokens'
import { asSystem, portalBookkeeping, scopeOnly, scopesOn } from './scopes'
import { crmConfig, objectTable, spool } from './spool'
import { Store } from './store/store'

/**
 * Portals: who is calling, for `portalRoute` (runtime/boundary.ts), and what a
 * member may do with files. A portal's front end forwards each member's own
 * sign-in token; the checks below run in order, each before the next and all
 * before any of the app's code:
 *
 *   1. the portal's front-end origins are set (every server that doesn't say
 *      it is a developer's or a test's refuses until they are, and says so
 *      once in the log);
 *   2. the address has not failed too many checks this minute (when there is
 *      no address to go by, only bad tokens are held back, after step 3);
 *   3. there is a bearer token, and the auth adapter says whose it is, for one
 *      of those front ends (`Tokens`; a session cookie counts for nothing);
 *   4. that person is under their limit this minute;
 *   5. their account still exists and, when the portal names one, holds its
 *      role (both kept about a minute; a failure a few seconds);
 *   6. exactly one roster record names them as its login, and it is active.
 *
 * Who they are from then on is that roster record (`PortalMember`), never a
 * teammate, and never a name the person can edit on their own account.
 */

/** Why a portal request was refused. The member is told the code and nothing else. */
export type Refusal = {
  readonly status: 401 | 403 | 429 | 503
  readonly code: 'unauthorized' | 'forbidden' | 'rate_limited' | 'unavailable'
  /** For 429: seconds until the member may try again. */
  readonly retryAfter?: number
}

/** What a member's requests count against: most routes, or the ones an offline queue floods when it catches up. */
export type Bucket = 'general' | 'sync'

const MINUTE = 60_000

/** Which front ends' tokens a portal takes, from `PORTAL_<KEY>_ORIGINS`. */
export type Origins =
  | { readonly kind: 'any' }
  | { readonly kind: 'only'; readonly parties: readonly string[] }
  | { readonly kind: 'refuse'; readonly reason: string }

/**
 * Whether this server says it is a developer's or a test's: `NODE_ENV` is
 * `development` or `test`, and Vercel doesn't say it is a deployment. Only
 * then may a portal's origins be left unset. Anything else (production, a
 * staging server, a build run with no `NODE_ENV` at all) is taken to be
 * reachable by people, and refuses.
 */
const isDevelopment = Effect.fn('portals.isDevelopment')(function* () {
  const node = yield* config.variable('NODE_ENV')
  const vercel = yield* config.variable('VERCEL_ENV')
  return (
    (node === 'development' || node === 'test') &&
    (vercel === undefined || vercel === 'development')
  )
})

/**
 * From the portal's variable (comma-separated origins of its front ends). It
 * must be set, or every request is refused: a token from any of the sign-in
 * provider's front ends, the CRM's own included, would otherwise do. Unset
 * takes any front end only on a server that says it is a developer's or a
 * test's (`isDevelopment`): fail-closed does not depend on `NODE_ENV=production`
 * being remembered.
 */
export const portalOrigins = Effect.fn('portals.origins')(function* (portalKey: string) {
  const variable = portalOriginsVariable(portalKey)

  const parties = ((yield* config.variable(variable)) ?? '')
    .split(',')
    .map((party) => party.trim().replace(/\/+$/, ''))
    .filter((party) => party.length > 0)

  if (parties.length > 0) {
    return { kind: 'only', parties } satisfies Origins
  }

  return (yield* isDevelopment())
    ? ({ kind: 'any' } satisfies Origins)
    : ({
        kind: 'refuse',
        reason: `[portals] ${variable} is not set: the portal "${portalKey}" refuses every request until it names its front end's origin (unset is taken only with NODE_ENV=development or test)`,
      } satisfies Origins)
})

/** The bearer token of a request, or null. */
export function bearerToken(headers: Headers): string | null {
  const header = headers.get('authorization')
  const match = header ? /^Bearer +(\S+) *$/i.exec(header) : null
  return match?.[1] ?? null
}

/** What a request's address is when nothing says: every such request is the same address. */
export const UNKNOWN_ADDRESS = 'unknown'

/**
 * The address a request came from, for the failed-check limit: from
 * `X-Forwarded-For`, trusting as many proxies as `TRUST_PROXY` says. Without
 * it, nothing tells callers apart: `UNKNOWN_ADDRESS`.
 */
export const clientAddress = Effect.fn('portals.clientAddress')(function* (headers: Headers) {
  const trusted = trustedHops(yield* config.variable('TRUST_PROXY'))
  return clientIp(headers.get('x-forwarded-for'), undefined, trusted) ?? UNKNOWN_ADDRESS
})

/** The most proxies `TRUST_PROXY` may say: more is a mistake, not a deployment. */
const MOST_HOPS = 10

/**
 * How many proxies `TRUST_PROXY` says are in front of the server: digits only,
 * 1 to 10. Anything else ("1abc", "-1", "1e3", "yes") is 0, no address, so a
 * mistyped value fails closed (the server refuses to start with portals).
 */
export function trustedHops(raw: string | undefined): number {
  const value = (raw ?? '').trim()

  if (!/^\d{1,2}$/.test(value)) {
    return 0
  }

  const hops = Number(value)
  return hops >= 1 && hops <= MOST_HOPS ? hops : 0
}

/** The setting a Spool with portals and no caller address sets to start all the same. */
export const PORTALS_ADDRESS_OPT_OUT = 'PORTALS_WITHOUT_CALLER_ADDRESS'

/** The value it takes: the platform in front of the server limits portal callers itself. */
export const PORTALS_ADDRESS_OPT_OUT_VALUE = 'platform-limits-callers'

/**
 * Whether a server may start with portals when it can't tell its callers'
 * addresses apart (`TRUST_PROXY` unset or not a whole number above 0), outside
 * development and tests. Without an address the per-address failed-check limit
 * can't hold anyone back, so the server refuses to start until `TRUST_PROXY` is
 * set, or until the app says, by `PORTALS_WITHOUT_CALLER_ADDRESS=platform-limits-callers`,
 * that the platform in front of it limits callers (it is then said at start).
 * Null when there is nothing to say. Read from the environment at start
 * (entry.ts), before any request.
 */
export function portalAddressCheck(
  hasPortals: boolean,
  env: Readonly<Record<string, string | undefined>>,
): { readonly refuse: string } | { readonly note: string } | null {
  const development =
    (env['NODE_ENV'] === 'development' || env['NODE_ENV'] === 'test') &&
    (env['VERCEL_ENV'] === undefined || env['VERCEL_ENV'] === 'development')

  if (!hasPortals || development || trustedHops(env['TRUST_PROXY']) > 0) {
    return null
  }

  if (env[PORTALS_ADDRESS_OPT_OUT] === PORTALS_ADDRESS_OPT_OUT_VALUE) {
    return {
      note: `[portals] TRUST_PROXY is not set, and ${PORTALS_ADDRESS_OPT_OUT}=${PORTALS_ADDRESS_OPT_OUT_VALUE} says the platform in front of this server limits portal callers: portals start without telling callers apart (no per-address limit on failed sign-in checks).`,
    }
  }

  return {
    refuse: `This Spool has portals, and TRUST_PROXY is not set, so callers' addresses can't be told apart and failed sign-in checks can't be limited per caller. Set TRUST_PROXY to the number of proxies in front of the server (1 on Vercel or behind one reverse proxy; see docs/deployment.md#portals), or, if the platform in front of the server limits portal callers itself, set ${PORTALS_ADDRESS_OPT_OUT}=${PORTALS_ADDRESS_OPT_OUT_VALUE}.`,
  }
}

/**
 * Says once, when the server starts in production, that a Spool with portals
 * can't tell its callers' addresses apart (`TRUST_PROXY` unset): the failed
 * check limit then counts everyone's bad tokens together. A valid token is never
 * held back by it (`portalCaller`), but a forger is limited by the whole
 * world's failures instead of their own. docs/deployment.md#portals.
 */
export const reportPortalAddresses = Effect.fn('portals.reportAddresses')(function* () {
  if (Object.keys(crmConfig().portals ?? {}).length === 0 || (yield* isDevelopment())) {
    return
  }

  if (trustedHops(yield* config.variable('TRUST_PROXY')) === 0) {
    yield* Effect.logWarning(
      "[portals] TRUST_PROXY is not set, so portal callers' addresses can't be told apart: failed sign-in checks are counted for everyone together. Set it to the number of proxies in front of the server (1 on Vercel or behind one reverse proxy). See docs/deployment.md.",
    )
  }
})

/** The portal a route names. A key the config doesn't have is a bug in the route, not the caller's. */
export const portalOf = (portalKey: string): Effect.Effect<PortalConfig> => {
  const portal = crmConfig().portals?.[portalKey]

  return portal
    ? Effect.succeed(portal)
    : Effect.die(
        new Error(
          `portalRoute names the portal "${portalKey}", which crm.config.json does not have`,
        ),
      )
}

const refused = (refusal: Refusal) => ({ refused: refusal }) as const

/** Too many failed checks: try again in so many seconds. */
const coolingFor = (seconds: number) =>
  refused({ status: 429, code: 'rate_limited', retryAfter: seconds })

/**
 * The roster record a verified sign-in is: the one record whose login field
 * holds that user id, active when the roster says. Read as the server itself:
 * nobody is anybody yet. Two records holding one login is refused, and logged,
 * until the office fixes it: nothing in the database stops it happening.
 */
const rosterRecord = Effect.fn('portals.rosterRecord')(function* (
  portalKey: string,
  portal: PortalConfig,
  userId: string,
) {
  const { members } = portal
  const table = objectTable(members.object)
  const scopeColumn = scopesOn() && table.scope?.kind === 'own' ? table.scope.column : undefined
  const store = yield* Store

  const columns = [
    'id',
    members.login,
    ...(members.active ? [members.active] : []),
    ...(members.name ? [members.name] : []),
    ...(scopeColumn ? [scopeColumn] : []),
  ]

  const rows = yield* asSystem(
    store.find(table, { where: { [members.login]: userId }, select: columns, limit: 2 }),
  )

  const [row] = rows

  if (!row || rows.length > 1) {
    if (rows.length > 1) {
      yield* Effect.logError(
        `[portals] ${portalKey}: more than one ${members.object} record has ${members.login} = this sign-in; it is refused until one does`,
      )
    }

    return null
  }

  if (row[members.login] !== userId || (members.active && row[members.active] !== true)) {
    return null
  }

  const named = members.name ? row[members.name] : null
  const name = Predicate.isString(named) && named.trim() !== '' ? named.trim() : portal.label
  const scope = scopeColumn ? row[scopeColumn] : null

  return { id: row.id, name, scope: Predicate.isString(scope) && scope !== '' ? scope : null }
})

/**
 * Who a portal request is from, or why it is refused. Every check above, in
 * order; nothing here throws at the caller, and nothing the caller is told
 * says which check it failed beyond the code.
 */
export const portalCaller = Effect.fn('portals.caller')(function* (
  portalKey: string,
  headers: Headers,
  bucket: Bucket,
) {
  const portal = yield* portalOf(portalKey)
  const memory = yield* PortalMemory
  const limits = yield* RateLimiter
  const origins = yield* portalOrigins(portalKey)

  if (origins.kind === 'refuse') {
    yield* memory.sayOnce(origins.reason)
    return refused({ status: 401, code: 'unauthorized' })
  }

  const address = yield* clientAddress(headers)
  const failures = { max: portal.limits.failuresPerMinute, windowMs: MINUTE }
  const failBucket = `portal:${portalKey}:failures`
  const cool = limits.wait(failBucket, address, failures)

  // A known address that has failed too often is refused before its token is looked at, and its
  // bad tokens are counted against it. With no address to go by there is no caller to hold back,
  // and nothing is counted before a token is checked: a valid token always goes on, whatever
  // anyone else sends. Checking is cheap and calls out at most once in a while (the `Tokens`
  // contract), so what bounds a flood of bad tokens there is the token check itself, a circuit
  // breaker that counts only failed checks (`limits.verificationsPerMinute`: past it a bad token is
  // 429 rather than 401, and the log says once that the portal is being flooded), and the limits
  // of the platform in front of it (docs/deployment.md#portals).
  const known = address !== UNKNOWN_ADDRESS

  if (known) {
    const cooling = yield* cool

    if (cooling > 0) {
      return coolingFor(cooling)
    }
  }

  /** A token that proved nothing: counted against a known address, or the breaker, and refused. */
  const failed = Effect.gen(function* () {
    if (known) {
      yield* limits.record(failBucket, address, failures)
      return refused({ status: 401, code: 'unauthorized' })
    }

    const breaker = yield* limits.consume(`portal:${portalKey}:failed-checks`, UNKNOWN_ADDRESS, 1, {
      max: portal.limits.verificationsPerMinute,
      windowMs: MINUTE,
    })

    if (!breaker.allowed) {
      yield* memory.sayOnce(
        `[portals] ${portalKey}: more than ${portal.limits.verificationsPerMinute} bad tokens a minute from callers whose address can't be told; they are answered 429 until it eases. Set TRUST_PROXY, and limit the portal's routes in front of the server (docs/deployment.md).`,
      )

      return coolingFor(breaker.retryAfter)
    }

    return refused({ status: 401, code: 'unauthorized' })
  })

  const token = bearerToken(headers)

  if (!token) {
    return yield* failed
  }

  const userId = yield* (yield* Tokens).verify(token, {
    authorizedParties: origins.kind === 'only' ? origins.parties : [],
  })

  if (!userId) {
    return yield* failed
  }

  const max = bucket === 'sync' ? portal.limits.syncPerMinute : portal.limits.perMinute
  const hit = yield* limits.hit(`portal:${portalKey}:${bucket}`, userId, { max, windowMs: MINUTE })

  if (!hit.allowed) {
    return refused({ status: 429, code: 'rate_limited', retryAfter: hit.retryAfter })
  }

  const auth = yield* Auth
  const roles = yield* Roles

  // Kept per portal: what is looked up (the role or not) is the portal's.
  const identity = yield* memory.identity(
    `${portalKey}:${userId}`,
    Effect.gen(function* () {
      const user = yield* auth.getUser(userId)
      const held = portal.role ? yield* roles.held({ id: user.id, email: user.email ?? '' }) : []
      return { email: user.email, roles: held, claims: user.claims ?? {} } satisfies Identity
    }),
  )

  // The account is gone (or the provider couldn't say): no better than a bad token.
  if (!identity) {
    return refused({ status: 401, code: 'unauthorized' })
  }

  if (portal.role && !identity.roles.includes(portal.role)) {
    return refused({ status: 403, code: 'forbidden' })
  }

  const record = yield* rosterRecord(portalKey, portal, userId)

  if (!record) {
    yield* Effect.logWarning(
      `[portals] ${portalKey}: sign-in ${userId} is no active ${portal.members.object} record's login`,
    )

    return refused({ status: 403, code: 'forbidden' })
  }

  const member: PortalMember = {
    portal: portalKey,
    objectKey: portal.members.object,
    id: record.id,
    userId,
    name: record.name,
  }

  // The provider's own word on which roster record this login is (`members.claim`): the roster
  // alone says which login a record is, and the provider must agree.
  const claim = portal.members.claim

  if (claim !== undefined && identity.claims[claim] !== record.id) {
    yield* Effect.logWarning(
      `[portals] ${portalKey}: sign-in ${userId}'s "${claim}" doesn't name roster record ${record.id}`,
    )

    return refused({ status: 403, code: 'forbidden' })
  }

  // The app's and modules' own confirmation, once the member is known: anything but `true` is 403.
  if (!(yield* confirmedByApp(member, identity))) {
    return refused({ status: 403, code: 'forbidden' })
  }

  return { member, scope: record.scope } as const
})

/** What lets a member in: `true`, and nothing else an app's JavaScript might hand back. */
const onlyTrue = z.literal(true)

/**
 * Whether the app's `confirmPortalMember` hooks (every module's and the
 * app's) let a resolved member in. None: yes. A hook that says anything but
 * `true`, throws or fails: no, and the log says why.
 */
const confirmedByApp = Effect.fn('portals.confirmedByApp')(function* (
  member: PortalMember,
  identity: Identity,
) {
  const confirm = spool().extensions.hooks?.confirmPortalMember

  if (!confirm) {
    return true
  }

  const event = {
    portal: member.portal,
    member: {
      objectKey: member.objectKey,
      id: member.id,
      userId: member.userId,
      name: member.name,
    },
    claims: identity.claims,
  }

  return yield* fromHook('confirmPortalMember', () => confirm(event)).pipe(
    // Only `true` lets them in: what an app's JavaScript hands back may be anything.
    Effect.map((said) => onlyTrue.safeParse(said).success),
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        Effect.as(
          Effect.logWarning(
            `[portals] ${member.portal}: confirmPortalMember refused sign-in ${member.userId}`,
            Cause.pretty(cause),
          ),
          false,
        ),
    ),
  )
})

/**
 * What a portal member reaches in a Spool with record scopes: the scope of
 * their own roster record, to read and write (within their portal's fields),
 * when the roster object is scoped; nothing scoped at all when it is shared,
 * which leaves them reading shared objects and changing nothing. Null in a
 * Spool without scopes.
 */
export const portalAccess = (scope: string | null): ScopeAccess | null =>
  scopesOn() ? (scope === null ? NO_ACCESS : scopeOnly(scope)) : null

/**
 * Runs a program as a portal member: their portal's fields (store/portal.ts),
 * their access (`portalAccess`), and nobody's person or grant: a grant the
 * server mints while this runs is the server's, about one record.
 *
 * Role access (object-access.ts) is a teammate's, from roles a member never
 * holds: it is cleared here, so neither a teammate's roles nor `access.default`
 * ("no role") is ever taken to be a member's. Their reach is the portal's
 * allowlist and nothing else.
 */
export const asPortalMember =
  (member: PortalMember, scope: string | null) =>
  <A, E, R>(program: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    program.pipe(
      Effect.provideService(CurrentPortal, member),
      Effect.provideService(CurrentAccess, portalAccess(scope)),
      Effect.provideService(CurrentPerson, null),
      Effect.provideService(CurrentRecord, null),
      Effect.provideService(CurrentObjectAccess, null),
      // The whole request began as theirs: the guard on the app's code holds it to their portal.
      Effect.provideService(PortalRequest, member),
      Effect.provideService(NamedLift, null),
    )

// ── Files ──────────────────────────────────────────────────────────────────

/** The member a program is running for, or a refusal: these are for portal routes only. */
const mustBeMember = Effect.filterOrFail(
  CurrentPortal,
  Predicate.isNotNull,
  () => new Invalid({ message: "This is for a portal route's own code" }),
)

/**
 * Refuses a folder the member's portal doesn't name for the object (its
 * `objects.<key>.files.folders`), before the file store is asked anything.
 */
const folderAllowed = Effect.fn('portals.folderAllowed')(function* (
  member: PortalMember,
  objectKey: string,
  folder: string,
) {
  const rules = crmConfig().portals?.[member.portal]?.objects[objectKey]

  return rules?.files?.folders.includes(folder)
    ? undefined
    : yield* portalRefused(
        `The portal "${member.portal}" reaches no folder "${folder}" of ${objectKey}`,
      )
})

/** The record the member asks about, if they read it (and, with record scopes, hold its scope). */
const readableRecord = Effect.fn('portals.readableRecord')(function* (
  member: PortalMember,
  objectKey: string,
  recordId: string,
) {
  if ((portalColumns(crmConfig(), member.portal, objectKey)?.read.size ?? 0) === 0) {
    return yield* portalRefused(`The portal "${member.portal}" can't read ${objectKey}`)
  }

  const record = yield* getRecord(objectKey, recordId)
  return record ?? (yield* new NotFound({ what: 'Record' }))
})

const DAY = 86_400_000
const MEGABYTE = 1_000_000
const KILOBYTE = 1000

/**
 * Counts an upload against its member's day (`limits.uploadsPerDay`, and
 * `limits.uploadMegabytesPerDay` counted in kilobytes), or refuses it. A day
 * is a UTC day. Counted as an upload is started: one that is never finished
 * still counts, so starting uploads is no way around it, and a file larger
 * than it said it was is removed when it is finished (`finishPortalUpload`).
 * Counted by the `RateLimiter`, so per instance unless the Spool counts in its
 * database.
 */
const withinUploadQuota = Effect.fn('portals.withinUploadQuota')(function* (
  member: PortalMember,
  sizeBytes: number,
) {
  const portal = yield* portalOf(member.portal)
  const limits = yield* RateLimiter

  const full = new Invalid({
    message: "That is more than today's uploads allow. Try again tomorrow.",
  })

  // Each is one counter for the member and the day, taken whole or not at all (`consume`). The
  // upload is counted first: one refused for its size has spent one of the day's uploads, and none
  // of its kilobytes.
  const count = yield* limits.consume(`portal:${member.portal}:uploads`, member.id, 1, {
    max: portal.limits.uploadsPerDay,
    windowMs: DAY,
  })

  if (!count.allowed) {
    return yield* full
  }

  const size = yield* limits.consume(
    `portal:${member.portal}:upload-kilobytes`,
    member.id,
    Math.ceil(Math.max(sizeBytes, 1) / KILOBYTE),
    { max: portal.limits.uploadMegabytesPerDay * (MEGABYTE / KILOBYTE), windowMs: DAY },
  )

  return size.allowed ? undefined : yield* full
})

/** One folder inside a record's own folder: the record's folder made the first time, as for a teammate. */
const recordSubfolder = Effect.fn('portals.recordSubfolder')(function* (
  objectKey: string,
  recordId: string,
  folder: string,
) {
  const own = yield* recordFiles.recordFolder(objectKey, recordId)
  const files = yield* FileStore
  const made = yield* files.ensureFolders([`${own.path}/${folder}`])
  const folderId = made.get(`${own.path}/${folder}`)

  return folderId ?? (yield* new FilesError({ message: 'The file store did not make the folder.' }))
})

export type PortalUpload = {
  readonly objectKey: string
  readonly recordId: string
  /** One of the record's folders the portal names (`objects.<key>.files.folders`). */
  readonly folder: string
  readonly name: string
  readonly sizeBytes: number
  /** Of the whole file, in hex. */
  readonly sha256: string
  /** What the member says the file is. It must be one of the route's `accept`. */
  readonly contentType: string
}

/** What a route takes: the types it accepts and the largest file. */
export type PortalUploadRules = { readonly accept: readonly string[]; readonly maxBytes: number }

/** Where the member's device sends the bytes: a PUT straight to the file store. */
export type PortalUploadTicket = {
  readonly id: string
  readonly url: string
  readonly method: 'PUT'
  readonly headers: Readonly<Record<string, string>>
}

/**
 * Reserves an upload by a portal member into one folder of a record's own
 * folder, through the `FileStore` port and the CRM's upload bookkeeping, as
 * the member (never a teammate). Refused, before the file store is asked
 * anything, for a folder their portal doesn't name, a record they don't read,
 * a type the route doesn't accept, or a file over its size. A store that wants
 * uploads relayed through this server (the local disk) can't take a member's:
 * the relay route is for teammates.
 */
export const startPortalUpload = Effect.fn('portals.startUpload')(function* (
  upload: PortalUpload,
  rules: PortalUploadRules,
) {
  const member = yield* mustBeMember

  // A size is a whole number of bytes above 0, checked before anything counts or compares it:
  // `NaN` is larger than nothing, and would pass every check below and spoil a quota's count.
  if (!isCount(upload.sizeBytes)) {
    return yield* new Invalid({ message: 'Say how large the file is, in bytes.' })
  }

  // The route's own rule: a bug in the route when it isn't a size, refused rather than ignored.
  if (!isCount(rules.maxBytes)) {
    return yield* Effect.die(
      new Error('startPortalUpload: `maxBytes` must be a whole number above 0'),
    )
  }

  yield* folderAllowed(member, upload.objectKey, upload.folder)
  const type = upload.contentType.trim().toLowerCase()

  if (!rules.accept.some((accepted) => accepted.toLowerCase() === type)) {
    return yield* new Invalid({ message: 'That kind of file is not taken here.' })
  }

  if (upload.sizeBytes > Math.min(rules.maxBytes, MAX_UPLOAD_BYTES)) {
    return yield* new Invalid({ message: 'That file is too large.' })
  }

  yield* readableRecord(member, upload.objectKey, upload.recordId)

  // An upload is a write: the record must be in the member's reach to write too (`rows.write`).
  if (!(yield* memberReaches(member, upload.objectKey, upload.recordId, 'write'))) {
    return yield* new NotFound({ what: 'Record' })
  }

  // The member's share of the file store for the day, before the store is asked anything.
  yield* withinUploadQuota(member, upload.sizeBytes)

  const ticket = yield* portalBookkeeping(
    Effect.gen(function* () {
      const folderId = yield* recordSubfolder(upload.objectKey, upload.recordId, upload.folder)

      return yield* recordFiles.startUpload(
        {
          folderId,
          name: upload.name,
          sizeBytes: upload.sizeBytes,
          sha256: upload.sha256,
          record: { objectKey: upload.objectKey, recordId: upload.recordId },
          contentType: type,
        },
        portalUploader(member),
      )
    }),
  )

  if (ticket.transport !== 'direct') {
    return yield* new FilesError({
      message:
        "The file store takes uploads only through this server, which portal members can't do.",
      code: 'relay_only',
    })
  }

  return {
    id: ticket.id,
    url: ticket.url,
    method: 'PUT',
    headers: ticket.headers,
  } satisfies PortalUploadTicket
})

/**
 * Confirms a portal member's upload: theirs only (`file_uploads` says who
 * started it), and into a folder they may still reach. The file then goes on
 * the record's timeline as theirs. Null while the store is still working on it.
 */
export const finishPortalUpload = Effect.fn('portals.finishUpload')(function* (
  uploadId: string,
  options: { waitMs?: number } = {},
) {
  const member = yield* mustBeMember
  return yield* portalBookkeeping(
    recordFiles.finishUpload(uploadId, portalUploader(member), { waitMs: options.waitMs ?? 5000 }),
  )
})

/**
 * A short-lived link to one file, for a portal member: only when the route's
 * code asks for it, only for a file in a folder of a record's folder their
 * portal names, and only for a record they read. A member is never handed a
 * link any other way.
 */
export const portalFileLink = Effect.fn('portals.fileLink')(function* (file: {
  readonly objectKey: string
  readonly recordId: string
  readonly folder: string
  readonly fileId: string
}) {
  const member = yield* mustBeMember
  yield* folderAllowed(member, file.objectKey, file.folder)
  yield* readableRecord(member, file.objectKey, file.recordId)

  return yield* portalBookkeeping(
    Effect.gen(function* () {
      const folderId = yield* recordSubfolder(file.objectKey, file.recordId, file.folder)
      // Asked of the file itself: one in another folder is not there.
      yield* recordFiles.mustBeInFolder(file.fileId, folderId)
      return yield* recordFiles.openFile(file.fileId, folderId)
    }),
  )
})

/** A file in a portal's folder of a record, as a member may see it: never who added it, or where else it is. */
export type PortalFile = {
  readonly id: string
  readonly name: string
  readonly sizeBytes: number | null
  /** What the CRM serves it as, by its extension (`application/octet-stream` when it shows none). */
  readonly contentType: string
  readonly addedAt: string | null
}

/** One folder's files. `truncated` when the store's listing stopped before the end. */
export type PortalFolderFiles = {
  readonly folder: string
  readonly files: readonly PortalFile[]
  readonly truncated: boolean
}

const portalFile = (file: {
  id: string
  name: string
  sizeBytes: number | null
  addedAt: string | null
}): PortalFile => ({
  id: file.id,
  name: file.name,
  sizeBytes: file.sizeBytes,
  contentType: servedAs(file.name).contentType,
  addedAt: file.addedAt,
})

/** The folders of a record a member's portal names: `folder` alone, or all of them. */
const portalFolders = Effect.fn('portals.portalFolders')(function* (
  member: PortalMember,
  objectKey: string,
  folder: string | undefined,
) {
  if (folder !== undefined) {
    yield* folderAllowed(member, objectKey, folder)
    return [folder]
  }

  const folders = crmConfig().portals?.[member.portal]?.objects[objectKey]?.files?.folders ?? []

  return folders.length > 0
    ? folders
    : yield* portalRefused(`The portal "${member.portal}" reaches no folder of ${objectKey}`)
})

/**
 * The files in a record's folders that a member's portal names (`folder`
 * alone, or all of them), for a record they read: the same reach and folders
 * as `portalFileLink`. Only files directly in each folder; never who added
 * one, nor where it is in the store.
 */
export const listPortalFiles = Effect.fn('portals.listFiles')(function* (where: {
  readonly objectKey: string
  readonly recordId: string
  readonly folder?: string | undefined
}) {
  const member = yield* mustBeMember
  const folders = yield* portalFolders(member, where.objectKey, where.folder)
  yield* readableRecord(member, where.objectKey, where.recordId)

  return yield* portalBookkeeping(
    Effect.forEach(folders, (folder) =>
      Effect.gen(function* () {
        const folderId = yield* recordSubfolder(where.objectKey, where.recordId, folder)
        const listed = yield* (yield* FileStore).list(folderId)

        return {
          folder,
          files: listed.files.map(portalFile),
          truncated: listed.truncated,
        } satisfies PortalFolderFiles
      }),
    ),
  )
})

/** The most a member's file read may hand back, whatever the route asks. */
export const PORTAL_READ_MAX_BYTES = 25_000_000

/** A file's bytes as a member's route reads them. */
export type PortalFileBytes = PortalFile & { readonly bytes: Uint8Array }

/** A stream read whole, or null once it gives more than `cap` bytes (what is left is let go). */
async function readUpTo(body: ReadableStream<Uint8Array>, cap: number): Promise<Uint8Array | null> {
  const reader = body.getReader()
  const parts: Uint8Array[] = []
  let size = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()

      if (done) {
        return new Uint8Array(Buffer.concat(parts))
      }

      size += value.byteLength

      if (size > cap) {
        return null
      }

      parts.push(value)
    }
  } finally {
    void reader.cancel().catch(() => undefined)
  }
}

/** The bytes a store's link to one file gives, up to `cap` (null past it), through the shared HTTP client. */
const linkBytes = (url: string, cap: number) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.get(url)

    if (response.status < 200 || response.status >= 300) {
      return yield* new FilesError({ message: 'The file store did not send the file.' })
    }

    return yield* Effect.promise(() =>
      readUpTo(response.stream.pipe(Stream.toReadableStream()), cap),
    )
  }).pipe(
    Effect.catchTag('HttpClientError', () =>
      Effect.fail(new FilesError({ message: 'The file store could not be reached.' })),
    ),
  )

/**
 * One file's bytes, for a member's route to look at (a photo's size and type,
 * a document to show): under the same reach and folders as `portalFileLink`,
 * and refused past `maxBytes` (at most `PORTAL_READ_MAX_BYTES`), by the size
 * the store says first and by what it sends.
 */
export const readPortalFile = Effect.fn('portals.readFile')(function* (
  file: {
    readonly objectKey: string
    readonly recordId: string
    readonly folder: string
    readonly fileId: string
  },
  options: { readonly maxBytes: number },
) {
  const member = yield* mustBeMember

  if (!isCount(options.maxBytes)) {
    return yield* Effect.die(new Error('readPortalFile: `maxBytes` must be a whole number above 0'))
  }

  const cap = Math.min(options.maxBytes, PORTAL_READ_MAX_BYTES)
  yield* folderAllowed(member, file.objectKey, file.folder)
  yield* readableRecord(member, file.objectKey, file.recordId)
  const tooLarge = new Invalid({ message: 'That file is too large to read here.' })

  const { opened, described } = yield* portalBookkeeping(
    Effect.gen(function* () {
      const folderId = yield* recordSubfolder(file.objectKey, file.recordId, file.folder)
      // Asked of the file itself first: one in another folder is not there.
      yield* recordFiles.mustBeInFolder(file.fileId, folderId)
      const got = yield* recordFiles.openFile(file.fileId, folderId)
      const listed = yield* (yield* FileStore).list(folderId)
      return { opened: got, described: listed.files.find((one) => one.id === file.fileId) }
    }),
  )

  const name = described?.name ?? (opened.kind === 'bytes' ? opened.name : 'File')
  const said = described?.sizeBytes ?? (opened.kind === 'bytes' ? opened.sizeBytes : null)

  if (said !== null && said > cap) {
    if (opened.kind === 'bytes') {
      void opened.body.cancel().catch(() => undefined)
    }

    return yield* tooLarge
  }

  const bytes =
    opened.kind === 'bytes'
      ? yield* Effect.promise(() => readUpTo(opened.body, cap))
      : yield* linkBytes(opened.url, cap)

  return bytes === null
    ? yield* tooLarge
    : ({
        ...portalFile({
          id: file.fileId,
          name,
          sizeBytes: bytes.byteLength,
          addedAt: described?.addedAt ?? null,
        }),
        bytes,
      } satisfies PortalFileBytes)
})

/** The id a portal member's writes and uploads are made under. */
export { portalActorId }
