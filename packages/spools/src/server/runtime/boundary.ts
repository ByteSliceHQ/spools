import { getRequest, setResponseHeader, setResponseStatus } from '@tanstack/react-start/server'
import { Cause, Duration, Effect, Exit, type ManagedRuntime, Option } from 'effect'

import { grantNow } from '../../crm/scopes'
import { idempotencyKey, replayable } from '../idempotency'
import { asPerson } from '../object-access'
import { portalActorId } from '../portal-access'
import { asPortalMember, type Bucket, portalCaller, type Refusal } from '../portals'
import {
  accessOf,
  asUser,
  type Grant,
  GRANT_HEADER,
  openGrant,
  scopesOn,
  wantedScope,
  withGrant,
} from '../scopes'
import { spool } from '../spool'
import { type CrmUser, Users } from '../users'
import { appCodeMayRun, type PortalMember } from './access'
import { type AppServices, CurrentRequest, runtime, type Services } from './app'
import type { Session } from './auth'
import { bearerMatches } from './bearer'
import * as config from './config'
import { cronSecret, reveal } from './config'
import {
  Conflict,
  ExtensionError,
  FilesError,
  Invalid,
  NotFound,
  ScopeRefused,
  type StaffError,
  Timeout,
  Unauthorized,
} from './errors'
import { isCount } from './rate-limit'

/**
 * Where TanStack Start hands a request to an Effect program, and gets back
 * what the browser sees. Every server function and API route goes through one
 * of these (lint refuses one that doesn't; see docs/server-code.md). An app's
 * own use the same, as promises (server/handlers.ts):
 *
 *   export const markGuideFn = createServerFn({ method: "POST" })
 *     .validator(guides.markInput)
 *     .handler(crmHandler("markGuide", ({ data, user }) => guides.markGuide(user.id, data.id, data.outcome)));
 *
 * What the boundary does, in order:
 *   1. reads what belongs to the request (the auth adapter's session, the
 *      request's headers and abort signal) before any Effect runs;
 *   2. checks the person may use the CRM, failing with `Unauthorized`;
 *   3. runs the program on the process's runtime, with a span named after it;
 *   4. interrupts the program if the browser goes away (src/server.ts answers 499);
 *   5. turns a typed error into an `Error` whose message is the error's own,
 *      which is what the page shows; logs anything unexpected in full with a
 *      reference, and rethrows it as it was.
 */

type Runtime = ManagedRuntime.ManagedRuntime<AppServices, never>

/** A program the boundary can run: only the app's services, only errors staff can read. */
export type Program<A, E extends StaffError> = Effect.Effect<A, E, Services>

/** Slower than this, a successful call is logged too. */
const SLOW_MS = 1000

const reference = () => crypto.randomUUID().slice(0, 8)

/** The request TanStack Start is serving, read outside Effect. */
function currentRequest(session: Session | null): CurrentRequest['Service'] {
  const request = getRequest()
  return { headers: request.headers, signal: request.signal, session }
}

/** The session of the request being served, from the Spool's auth adapter, read outside Effect. */
const sessionOf = (request: Request): Promise<Session | null> => spool().auth.session(request)

/** The scope a request asks to work in: the auth provider's own when its sessions carry one, else the cookie. */
export const wanted = (session: Session | null, headers: Headers): string | null | undefined =>
  session?.scope === undefined ? wantedScope(headers) : session.scope

/** The signed-in person, if the config's access list lets them in. */
export const signedIn = Effect.fn('signedIn')(function* (userId: string | null | undefined) {
  if (!userId) {
    return yield* new Unauthorized({ reason: 'signed-out' })
  }

  const user = yield* (yield* Users).crmUser(userId)

  if (!user) {
    return yield* new Unauthorized({ reason: 'not-allowed' })
  }

  return user
})

/**
 * Runs a program for one request and settles it the way the browser expects.
 * Exported for tests, which pass a runtime built from fake layers; app code
 * uses the wrappers below.
 */
export async function serve<A, E extends StaffError>(
  rt: Runtime,
  name: string,
  request: CurrentRequest['Service'],
  program: Program<A, E>,
): Promise<A> {
  const started = performance.now()

  const exit = await rt.runPromiseExit(
    program.pipe(Effect.provideService(CurrentRequest, request), Effect.withSpan(name)),
    { signal: request.signal },
  )

  const ms = Math.round(performance.now() - started)

  if (Exit.isSuccess(exit)) {
    if (ms > SLOW_MS) {
      console.info(`[server] ${name} took ${ms} ms`)
    }

    return exit.value
  }

  return settleFailure(name, ms, exit.cause)
}

function settleFailure(name: string, ms: number, cause: Cause.Cause<StaffError>): never {
  // The browser went away and the program was interrupted. src/server.ts turns this into a 499.
  if (Cause.hasInterruptsOnly(cause)) {
    throw new DOMException('The request was cancelled', 'AbortError')
  }

  const error = Cause.findErrorOption(cause)

  if (Option.isSome(error)) {
    // Signed-out pages ask too; that isn't worth a log line.
    if (error.value._tag !== 'Unauthorized') {
      console.warn(
        `[server] ${name} failed after ${ms} ms: ${error.value._tag}: ${error.value.message}`,
      )
    }

    throw new Error(error.value.message)
  }

  // A bug, or a library throwing where it shouldn't. Log everything once, keep today's behaviour.
  const ref = reference()
  console.error(`[server] ${name} failed after ${ms} ms (reference ${ref})\n${Cause.pretty(cause)}`)
  throw Cause.squash(cause)
}

/**
 * Says 403 for a page asked for by someone who is signed in but not on the
 * access list. The page that says so is drawn all the same; without this its
 * failed loaders would make it a 500, and a refusal would read as a fault of
 * the server's. A server function called from the browser keeps its own answer.
 */
const refusedPage = (request: Request) => (error: StaffError) =>
  Effect.sync(() => {
    if (
      error._tag === 'Unauthorized' &&
      error.reason === 'not-allowed' &&
      !request.headers.has('x-tsr-serverFn')
    ) {
      setResponseStatus(403)
    }
  })

/**
 * A server function for signed-in staff. The program gets the validated
 * `data` and the signed-in `user`; there is no other way to learn who is asking.
 */
export function crmHandler<I, A, E extends StaffError>(
  name: string,
  program: (input: { data: I; user: CrmUser }) => Program<A, E>,
  options: { headers?: Record<string, string> } = {},
): (ctx: { data: I }) => Promise<A> {
  return async ({ data }) => {
    const asked = getRequest()
    const session = await sessionOf(asked)
    const request = currentRequest(session)

    // Response headers belong to the request too: set here, never from inside the program.
    for (const [header, value] of Object.entries(options.headers ?? {})) {
      setResponseHeader(header, value)
    }

    return serve(
      runtime(),
      name,
      request,
      signedIn(session?.userId).pipe(
        Effect.tapError(refusedPage(asked)),
        // In a Spool with record scopes the program reaches what this person holds, in the scope they asked to work in.
        // With role access in the config (docs/roles.md#access), it reaches what their roles let it.
        Effect.flatMap((user) =>
          asUser(user, wanted(session, asked.headers))(asPerson(user)(program({ data, user }))),
        ),
      ),
    )
  }
}

/**
 * A program as someone who isn't signed in may hear of it. Staff are shown the
 * database's own words when it fails (errors.ts); a stranger is not, since they
 * name the host, the tables and their rules. The words go to the log instead.
 * Exported for tests.
 */
export const forStrangers = <A, E extends StaffError, R>(
  name: string,
  program: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | Invalid, R> =>
  program.pipe(
    Effect.tapError((error) =>
      error._tag === 'DatabaseError' || error._tag === 'ScopeRefused'
        ? Effect.logError(`[server] ${name} failed: ${error._tag}: ${error.message}`)
        : Effect.void,
    ),
    // A refusal by the record-scope guard names tables too, and a stranger is no more owed it.
    Effect.mapError((error) =>
      error._tag === 'DatabaseError' || error._tag === 'ScopeRefused'
        ? new Invalid({ message: 'Something went wrong on our side. Try again in a moment.' })
        : error,
    ),
  )

/**
 * A server function that also answers signed-out pages (sign-in, unsubscribe,
 * the session check). Nothing staff-only belongs here. The program may ask who
 * is signed in, if anyone, with `signedInUser`.
 */
export function publicHandler<I, A, E extends StaffError>(
  name: string,
  program: (input: { data: I }) => Program<A, E>,
): (ctx: { data: I }) => Promise<A> {
  return async ({ data }) =>
    serve(
      runtime(),
      name,
      currentRequest(await sessionOf(getRequest())),
      forStrangers(name, program({ data })),
    )
}

/** The CRM user signed in to this request, or null (signed out, or not on the access list). */
export const signedInUser = Effect.gen(function* () {
  const request = yield* CurrentRequest

  if (!request.session) {
    return null
  }

  return yield* (yield* Users).crmUser(request.session.userId)
})

/** Whether a request is from the scheduler: `CRON_SECRET` set (16+ characters) and sent as a bearer token. */
export const cronAuthorized = (headers: Headers) =>
  Effect.map(Effect.orDie(cronSecret), (secret) => {
    const expected = reveal(secret)
    return !!expected && expected.length >= 16 && bearerMatches(headers, expected)
  })

/**
 * An API route for signed-in staff (/api/files/*, ...). The program gets the
 * request, the route's params and the signed-in `user`, and answers with a
 * `Response`. Signed out (or not allowed) is answered by `signedOut`, 401 JSON
 * by default; a typed failure the program doesn't answer itself is 500 JSON
 * with its message.
 */
export type RouteInput<P> = { request: Request; params: P; user: CrmUser }

export function apiRoute<P, E extends StaffError>(
  name: string,
  program: (input: RouteInput<P>) => Program<Response, E>,
  options: {
    signedOut?: (error: Unauthorized) => Response
    /**
     * Run a write sent with an `Idempotency-Key` once per key, and give its
     * first answer again to repeats (src/server/idempotency.ts). The body is
     * read first, up to `bodyLimit` bytes (1 MB unless it says).
     */
    idempotency?: { keepFor?: Duration.Input; bodyLimit?: number }
  } = {},
): (ctx: { request: Request; params: P }) => Promise<Response> {
  return async ({ request, params }) => {
    const session = await sessionOf(request)
    return serve(
      runtime(),
      name,
      { headers: request.headers, signal: request.signal, session },
      signedIn(session?.userId).pipe(
        Effect.flatMap((user) =>
          asUser(
            user,
            wanted(session, request.headers),
          )(
            // With role access in the config (docs/roles.md#access), it reaches what their roles let it.
            asPerson(user)(
              options.idempotency
                ? once(`staff:${user.id}`, request, options.idempotency, (read) =>
                    program({ request: read, params, user }),
                  )
                : program({ request, params, user }),
            ),
          ),
        ),
        Effect.catch((error: StaffError) =>
          Effect.succeed(
            error._tag === 'Unauthorized' && options.signedOut
              ? options.signedOut(error)
              : failureResponse(error),
          ),
        ),
      ),
    )
  }
}

/**
 * A route that proves who is calling some other way than the session: a
 * signed webhook (Resend), a token in a link (one-click unsubscribe). The
 * program checks the signature or token itself, first. A typed failure it
 * doesn't answer becomes 500 JSON with its message.
 */
export function publicRoute<E extends StaffError>(
  name: string,
  program: (request: Request) => Program<Response, E>,
): (ctx: { request: Request }) => Promise<Response> {
  return ({ request }) =>
    serve(
      runtime(),
      name,
      { headers: request.headers, signal: request.signal, session: null },
      forStrangers(name, program(request)).pipe(
        Effect.catch((error: StaffError) => Effect.succeed(failureResponse(error))),
      ),
    )
}

/** A request body larger than a route takes, by default (1 MB). */
const BODY_LIMIT = 1_000_000

/**
 * A request's body as text, read a chunk at a time and given up on as soon as
 * it passes `limit` bytes, whatever its length header said. Null when too large.
 */
const readBody = (request: Request, limit: number) =>
  Effect.tryPromise({
    try: async (): Promise<string | null> => {
      const declared = Number(request.headers.get('content-length') ?? '0')

      if (Number.isFinite(declared) && declared > limit) {
        return null
      }

      if (!request.body) {
        return ''
      }

      const reader = request.body.getReader()
      const chunks: Uint8Array[] = []
      let size = 0

      for (;;) {
        const { done, value } = await reader.read()

        if (done) {
          break
        }

        size += value.byteLength

        if (size > limit) {
          await reader.cancel().catch(() => undefined)
          return null
        }

        chunks.push(value)
      }

      return new TextDecoder().decode(Buffer.concat(chunks))
    },
    catch: () => new Invalid({ message: 'The request body could not be read' }),
  })

/** Whether a request may change something: anything but a read. */
const isWrite = (request: Request) => request.method !== 'GET' && request.method !== 'HEAD'

/** What a refusal or a failure says to a caller who is not staff: a code, and for `invalid` the words. */
type Coded = { readonly error: string; readonly message?: string; readonly rule?: string }

/** A JSON answer nothing on the way may keep. */
const noStore = (body: Coded, status: number, retryAfter?: number) => {
  const headers = new Headers({ 'Cache-Control': 'no-store' })

  if (retryAfter !== undefined) {
    headers.set('Retry-After', String(retryAfter))
  }

  return Response.json(body, { status, headers })
}

/**
 * Runs a write once per `Idempotency-Key` for `caller` (src/server/idempotency.ts):
 * its body is read here, bounded, and the program is handed a request that
 * carries it again. A read, or a write without a key, simply runs.
 */
const once = <E, R>(
  caller: string,
  request: Request,
  options: { keepFor?: Duration.Input; bodyLimit?: number; idempotency?: false },
  program: (request: Request, body: string) => Effect.Effect<Response, E, R>,
): Effect.Effect<Response, E | Invalid | StaffError, R | Services> =>
  Effect.gen(function* () {
    const limit = options.bodyLimit ?? BODY_LIMIT

    // The route's own setting: `NaN` would read a body of any size. A bug in the route, refused.
    if (!isCount(limit)) {
      return yield* Effect.die(new Error('`bodyLimit` must be a whole number of bytes above 0'))
    }

    if (!isWrite(request)) {
      return yield* program(request, '')
    }

    const body = yield* readBody(request, limit)

    if (body === null) {
      return noStore({ error: 'too_large' }, 413)
    }

    const again = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body,
      signal: request.signal,
    })

    // A route that is not idempotent (`idempotency: false`) has its key, if any, as it was sent.
    if (options.idempotency === false) {
      return yield* program(again, body)
    }

    const read = idempotencyKey(request.headers)

    if (read === 'invalid') {
      return noStore({ error: 'invalid_idempotency_key' }, 400)
    }

    // The query is part of what was asked: `?draft=1` and `?draft=0` are two requests.
    const url = new URL(request.url)
    const endpoint = `${request.method} ${url.pathname}${url.search}`

    return yield* read === 'none'
      ? program(again, body)
      : replayable({ caller, endpoint, key: read.key, body }, program(again, body), {
          keepFor: options.keepFor,
        })
  })

/**
 * What a portal route's program is handed: the request (its body already
 * read, and carried again), the route's params, the member it is for, and the
 * body as text.
 */
export type PortalInput<P> = {
  request: Request
  params: P
  member: PortalMember
  /** The request's body as text: empty for a read. */
  body: string
}

export type PortalRouteOptions = {
  /** Which per-member limit the route counts against: `sync` for routes an offline queue floods. */
  bucket?: Bucket
  /** The largest body the route takes, in bytes (1 MB unless it says). Larger is 413 `too_large`. */
  bodyLimit?: number
  /** How long the answer to an `Idempotency-Key` is given again (a week unless it says). */
  keepFor?: Duration.Input
  /**
   * `false`: the route is not idempotent. An `Idempotency-Key` header is not
   * read, checked or kept, and reaches the route as it was sent: every request
   * runs (an upload start that must hand out a fresh upload on a resend).
   */
  idempotency?: false
}

/**
 * A uniqueness rule's refusal (`Conflict`, src/server/record-rules.ts), as a
 * portal member is told it: 409 `conflict`, the rule's name and its message,
 * which is the config's own words or one made from field labels, never a
 * table's or a column's name.
 */
export const conflictResponse = (conflict: Conflict): Response =>
  noStore({ error: 'conflict', rule: conflict.rule, message: conflict.message }, 409)

/**
 * A portal route's program with its `Conflict` answered: inside the
 * idempotent run (`once`), so the 409 is the answer kept for the key, and a
 * repeat of the request is given the same 409 rather than run again.
 */
const answeringConflicts = <E extends StaffError, R>(program: Effect.Effect<Response, E, R>) =>
  program.pipe(
    Effect.catchIf(
      (error): error is Extract<E, Conflict | ExtensionError> => conflictIn(error) !== null,
      (error) => {
        const conflict = conflictIn(error)
        return conflict ? Effect.succeed(conflictResponse(conflict)) : Effect.fail(error)
      },
    ),
  )

/** The `Conflict` a failure is, or that the app's promise code threw (through `@swirls/spools/extensions`). */
const conflictIn = (error: StaffError): Conflict | null => {
  if (error instanceof Conflict) {
    return error
  }

  return error instanceof ExtensionError && error.cause instanceof Conflict ? error.cause : null
}

/** A program's failure, as a portal member is told it: a code, and for `invalid` the words. */
function portalFailure(name: string, error: StaffError): Response {
  // The app's promise code threw: what it threw decides, when it is one of these.
  const cause = error._tag === 'ExtensionError' ? error.cause : null

  const conflict = conflictIn(error)

  if (conflict) {
    return conflictResponse(conflict)
  }

  const said =
    cause instanceof Invalid ||
    cause instanceof NotFound ||
    cause instanceof ScopeRefused ||
    cause instanceof FilesError ||
    cause instanceof Timeout
      ? cause
      : error

  if (said._tag === 'Invalid') {
    return noStore({ error: 'invalid', message: said.message }, 400)
  }

  if (said._tag === 'NotFound') {
    return noStore({ error: 'not_found' }, 404)
  }

  console.warn(`[server] ${name} refused a portal member: ${said._tag}: ${said.message}`)

  if (said._tag === 'ScopeRefused') {
    // Past the portal's fields is forbidden; a record out of reach is not there.
    return said.portal ? noStore({ error: 'forbidden' }, 403) : noStore({ error: 'not_found' }, 404)
  }

  if (said._tag === 'FilesError') {
    // A file that is not there is not found; anything else about the store is its being unavailable.
    return said.status === 404
      ? noStore({ error: 'not_found' }, 404)
      : noStore({ error: 'unavailable' }, 503)
  }

  if (said._tag === 'Timeout') {
    return noStore({ error: 'unavailable' }, 503)
  }

  return noStore({ error: 'server_error' }, 500)
}

/** A refusal at the door, as the member is told it: the code, and when to try again. */
const refusalResponse = (refusal: Refusal) =>
  noStore({ error: refusal.code }, refusal.status, refusal.retryAfter)

/** Every answer to a portal member says it is theirs alone: nothing on the way keeps it. */
const kept = (response: Response): Response => {
  if (response.headers.has('Cache-Control')) {
    return response
  }

  const answer = new Response(response.body, response)
  answer.headers.set('Cache-Control', 'no-store')
  return answer
}

/**
 * A route for a portal's members (docs/portals.md): people who are not
 * teammates, signed in at the auth provider, calling through the portal's own
 * front end with their own token as `Authorization: Bearer <token>`. Before
 * any of the route's code, in order: the portal's origins, the address's
 * failed checks, the token, the member's rate limit, their account and role,
 * and their roster record (src/server/portals.ts). A refusal is JSON
 * `{ error }` with 401, 403 or 429 (and `Retry-After`) and says nothing else.
 *
 * The program then runs as the member: every store call is held to the
 * portal's fields (store/portal.ts), with their access in a Spool with record
 * scopes, and a write sent with an `Idempotency-Key` runs once. What it fails
 * with is a code too (`invalid` with its words, `not_found`, `forbidden`,
 * `unavailable`, `server_error`): the database's words, and a refusal's, go
 * to the log and never to the member. Every answer is `Cache-Control: no-store`.
 */
export function portalRoute<P, E extends StaffError>(
  portalKey: string,
  name: string,
  program: (input: PortalInput<P>) => Program<Response, E>,
  options: PortalRouteOptions = {},
): (ctx: { request: Request; params: P }) => Promise<Response> {
  return ({ request, params }) =>
    serve(
      runtime(),
      name,
      // A session cookie sent alongside counts for nothing: the auth adapter is never asked for one.
      { headers: request.headers, signal: request.signal, session: null },
      Effect.gen(function* () {
        const caller = yield* portalCaller(portalKey, request.headers, options.bucket ?? 'general')

        if ('refused' in caller) {
          return refusalResponse(caller.refused)
        }

        const { member, scope } = caller

        const answer = yield* asPortalMember(
          member,
          scope,
        )(
          // The key is the verified sign-in's as this member: a roster record relinked to
          // someone else doesn't hand them its answers.
          once(`${portalActorId(member)}:${member.userId}`, request, options, (read, body) =>
            // The route's own program is the app's code: whatever wraps it on the way (an
            // `Idempotency-Key`), it starts only with the member's portal in force.
            Effect.andThen(
              appCodeMayRun(name),
              answeringConflicts(program({ request: read, params, member, body })),
            ),
          ),
        )

        return kept(answer)
      }).pipe(
        Effect.catch((error: StaffError) => Effect.succeed(portalFailure(name, error))),
        // A bug is the server's: logged in full, and answered as one, never as a page of HTML.
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.failCause(cause)
          }

          const ref = reference()
          console.error(`[server] ${name} failed (reference ${ref})\n${Cause.pretty(cause)}`)
          return Effect.succeed(noStore({ error: 'server_error' }, 500))
        }),
      ),
    )
}

/** Whether a request is from Swirls: `SWIRLS_APP_TOKEN` set (32+ characters) and sent as a bearer token. */
export const toolAuthorized = (headers: Headers) =>
  Effect.map(config.variable('SWIRLS_APP_TOKEN'), (expected) => {
    return !!expected && expected.length >= 32 && bearerMatches(headers, expected)
  })

/**
 * A grant as it stands when it is used, or null when it no longer does. A grant
 * made for a person is theirs: once they are off the access list it is no
 * grant, and it reaches no more than they hold at this moment (as `Scopes`
 * says, which is kept for a minute). So a scope taken from someone is taken
 * from the workflows they started too, and a grant whose scope is gone is
 * refused. A grant made for nobody (the server's own work) stands as stated.
 */
const grantStanding = Effect.fn('boundary.grantStanding')(function* (grant: Grant) {
  if (grant.userId === null) {
    return grant
  }

  const user = yield* (yield* Users).crmUser(grant.userId)

  if (!user) {
    return null
  }

  // Every scope they hold, whichever one they are working in.
  const access = grantNow(grant.access, yield* accessOf(user, null))
  return access && { ...grant, access }
})

/**
 * The tool API Swirls calls back into (/api/swirls/tools/*): refuses anyone
 * without `Authorization: Bearer $SWIRLS_APP_TOKEN` (401), then runs the
 * program. Nobody is signed in: the tool acts as the assistant.
 */
export function toolRoute<P, E extends StaffError>(
  name: string,
  program: (input: { request: Request; params: P }) => Program<Response, E>,
): (ctx: { request: Request; params: P }) => Promise<Response> {
  return ({ request, params }) =>
    serve(
      runtime(),
      name,
      { headers: request.headers, signal: request.signal, session: null },
      Effect.gen(function* () {
        if (!(yield* toolAuthorized(request.headers))) {
          return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
        }

        // In a Spool with record scopes a call reaches what its grant says, and a grant is the
        // only thing that says: nothing in the body, which a model writes, switches scope. A call
        // with no grant this server signed is given no access, so every scoped table refuses it.
        const grant = scopesOn() ? yield* openGrant(request.headers.get(GRANT_HEADER)) : null

        const standing = grant === null ? null : yield* grantStanding(grant)

        return yield* standing
          ? withGrant(standing)(program({ request, params }))
          : program({ request, params })
      }).pipe(Effect.catch((error: StaffError) => Effect.succeed(failureResponse(error)))),
    )
}

/** Answers a route's typed failure as JSON: 401 when signed out, 500 otherwise. */
const failureResponse = (error: StaffError) =>
  Response.json(
    { ok: false, error: error.message },
    // A uniqueness rule's refusal is the request's, not the server's: 409, with the rule's words.
    { status: error._tag === 'Unauthorized' ? 401 : error._tag === 'Conflict' ? 409 : 500 },
  )

/**
 * A scheduled job's route (/api/cron/*): refuses anyone without the cron
 * secret, and gives the run an overall limit (default 50 s, inside a serverless
 * function's own limit) after which it answers 504 rather than being killed.
 */
export function cronRoute<E extends StaffError>(
  name: string,
  program: (request: Request) => Program<Response, E>,
  options: { limit?: Duration.Input } = {},
): (ctx: { request: Request }) => Promise<Response> {
  const limit = options.limit ?? '50 seconds'
  return ({ request }) =>
    serve(
      runtime(),
      name,
      { headers: request.headers, signal: request.signal, session: null },
      Effect.gen(function* () {
        if (!(yield* cronAuthorized(request.headers))) {
          return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
        }

        return yield* program(request)
      }).pipe(
        Effect.catch((error) => Effect.succeed(failureResponse(error))),
        Effect.timeoutOrElse({
          duration: limit,
          orElse: () =>
            Effect.succeed(
              Response.json(
                {
                  ok: false,
                  error: `Stopped after ${Duration.format(Duration.fromInputUnsafe(limit))}`,
                },
                { status: 504 },
              ),
            ),
        }),
      ),
    )
}
