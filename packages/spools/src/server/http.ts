import { Effect } from 'effect'
import { z } from 'zod'

import { isApiKey, keyHolder } from './api-keys'
import { bearerToken, verifyToken } from './callers'
import { type AnyOperation, operationNamed, operations } from './operations'
import { ReadOnlyCaller } from './runtime/access'
import { CurrentRequest, runtime } from './runtime/app'
import type { Session } from './runtime/auth'
import {
  BODY_LIMIT,
  forStaff,
  forStrangers,
  idempotent,
  readBody,
  serve,
  wanted,
} from './runtime/boundary'
import type { StaffError } from './runtime/errors'
import { SCOPE_HEADER } from './scopes'
import { spool } from './spool'

/**
 * The Spool over HTTP, for a front end that is not the one a Spool comes with: a
 * design of your own on any framework, a mobile app, a script. One handler,
 * `Request` in and `Response` out, that any server can mount:
 *
 *   const api = httpApi()
 *   Bun.serve({ fetch: (request) => api(request) })
 *
 * It answers every operation (src/server/operations), each at
 * `POST <basePath>/<name>` with its input as the JSON body, and a read also at
 * `GET <basePath>/<name>?input=<json>`. `GET <basePath>` lists them with what
 * each takes, and `GET <basePath>/openapi.json` says the same as OpenAPI 3.1.
 * An answer is `{ "data": ... }`; a refusal or failure is
 * `{ "error": { "code", "message" } }` with the status that fits.
 *
 * Who is asking is decided here and nowhere else, exactly as for the
 * interface's own server functions: a teammate on the access list, in the
 * record scope they asked for out of the ones they hold, with what their
 * roles let them reach. They are known by
 *
 * - the session cookie of the Spool's auth adapter, for a front end on the
 *   same site. A browser's cross-site request is refused before anything runs;
 * - a sign-in token sent as `Authorization: Bearer <token>`, for a front end
 *   elsewhere, taken only when the app names the front ends whose tokens count
 *   (`tokens.authorizedParties`). A request with a bearer header is judged by
 *   that header alone: a cookie sent with it counts for nothing;
 * - an API key sent the same way (`Authorization: Bearer spk_...`), for a
 *   script or another service. A key acts as the one teammate it was made for
 *   (src/server/api-keys.ts, `spools keys`).
 */

export type HttpApiOptions = {
  /** Where the API is mounted. `/api/v1` unless it says. */
  readonly basePath?: string
  /**
   * Take sign-in tokens as bearer tokens, from these front ends only (the
   * origins a token was issued to, its `azp`). Without this no token opens the
   * API. The auth adapter must be able to check tokens (docs/auth.md).
   */
  readonly tokens?: { readonly authorizedParties: readonly string[] }
  /**
   * Take API keys (`spk_...`, made with `spools keys create`) as bearer tokens.
   * Off unless this says: a Spool that doesn't use keys never reads the table
   * that holds them, and a key sent to it is no token it takes.
   */
  readonly keys?: boolean
  /**
   * Origins a browser may call this API from (CORS), for a front end on another
   * site that sends a bearer token. Cookies are never taken from another site.
   */
  readonly origins?: readonly string[]
}

type Coded = { readonly code: string; readonly message: string }

const refusal = (status: number, code: string, message: string, headers?: HeadersInit) =>
  Response.json({ error: { code, message } satisfies Coded }, { status, headers })

/** The status and code of a typed failure. Its message is the error's own, written for staff. */
const failed = (error: StaffError): Response => {
  switch (error._tag) {
    case 'Unauthorized':
      return error.reason === 'signed-out'
        ? refusal(401, 'unauthorized', error.message)
        : refusal(403, 'forbidden', error.message)
    case 'NotFound':
      return refusal(404, 'not_found', error.message)
    case 'Invalid':
      return refusal(400, 'invalid', error.message)
    case 'Conflict':
      return refusal(409, 'conflict', error.message)
    case 'ScopeRefused':
      return refusal(403, 'forbidden', error.message)
    case 'Timeout':
      return refusal(504, 'timeout', error.message)
    default:
      return refusal(500, 'failed', error.message)
  }
}

/**
 * Whether a request that proves who it is with a cookie came from this site.
 * A browser says where a request came from (`Sec-Fetch-Site`, else `Origin`),
 * and another site's page can't change either. A caller that sends neither is
 * not a browser, so no page is acting through it.
 */
export const fromThisSite = (request: Request): boolean => {
  const site = request.headers.get('sec-fetch-site')

  if (site !== null) {
    // `none` is someone opening an address themselves: fine for a read, never for a change.
    return site === 'same-origin' || (site === 'none' && request.method === 'GET')
  }

  const origin = request.headers.get('origin')

  if (origin === null) {
    return true
  }

  const host = request.headers.get('host') ?? new URL(request.url).host
  return URL.canParse(origin) && new URL(origin).host === host
}

/** A key that could not be looked up: the database did not answer. */
const UNCHECKED = Symbol('unchecked')

/** A session for someone known by a token: who they are, and no token of the provider's to hand on. */
const tokenSession = (userId: string): Session => ({
  userId,
  getToken: () => Promise.resolve(null),
})

/** What a browser on another site is told it may send, when its origin is one the app named. */
const corsFor = (request: Request, origins: readonly string[]) => {
  const origin = request.headers.get('origin')

  // With origins named, an answer differs by who asks: a cache must never give one origin's to another.
  if (origin === null || !origins.includes(origin)) {
    return origins.length > 0 ? { Vary: 'Origin' } : {}
  }

  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST',
    'Access-Control-Allow-Headers': `Authorization, Content-Type, Idempotency-Key, ${SCOPE_HEADER}`,
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  }
}

/** The list of operations, with what each takes as JSON Schema. */
const reference = () =>
  operations().map((operation) => ({
    name: operation.name,
    kind: operation.kind,
    access: operation.access,
    summary: operation.summary,
    input: z.toJSONSchema(operation.input, { io: 'input', unrepresentable: 'any' }),
    // Said for the operations a front end is built on; the rest answer JSON this doesn't describe.
    answer: operation.answer
      ? z.toJSONSchema(operation.answer, { io: 'output', unrepresentable: 'any' })
      : null,
  }))

const errorSchema = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string', description: 'What went wrong, to branch on.' },
        message: { type: 'string', description: 'What went wrong, in words for a person.' },
      },
    },
  },
}

/**
 * The API as an OpenAPI 3.1 document, for tools that read one (a client
 * generator, an API explorer). It says every operation's address and what it
 * takes. What each answers is typed in the client (src/client.ts), from the
 * server's own code, and is not described here beyond its envelope.
 */
const openApi = (base: string) => ({
  openapi: '3.1.0',
  info: {
    title: 'Spools HTTP API',
    version: '1',
    description:
      'Every operation is a POST with its input as the JSON body, answered as { "data": ... }. A read is also a GET with its input as JSON in ?input=.',
  },
  servers: [{ url: base }],
  security: [{ session: [] }, { bearer: [] }],
  components: {
    securitySchemes: {
      session: {
        type: 'apiKey',
        in: 'cookie',
        name: 'session',
        description: "The auth adapter's session cookie, from the Spool's own site only.",
      },
      bearer: {
        type: 'http',
        scheme: 'bearer',
        description: 'An API key (spk_...), or a sign-in token from a front end the server names.',
      },
    },
    schemas: { Error: errorSchema },
  },
  paths: Object.fromEntries(
    reference().map((operation) => [
      `/${operation.name}`,
      {
        post: {
          operationId: operation.name,
          summary: operation.summary,
          tags: [operation.name.split('.')[0]],
          // An operation for anyone needs no one signed in; the rest need what the document says.
          security: operation.access === 'open' ? [] : [{ session: [] }, { bearer: [] }],
          requestBody: { content: { 'application/json': { schema: operation.input } } },
          responses: {
            200: {
              description: 'The answer.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data'],
                    properties: { data: operation.answer ?? {} },
                  },
                },
              },
            },
            default: {
              description: 'A refusal or a failure.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
            },
          },
        },
      },
    ]),
  ),
})

/** What an operation's own schema made of what a caller sent. */
type Parsed = z.output<AnyOperation['input']>

/** The JSON a caller sent, if it is JSON. Nothing sent is no input. */
const sent = (text: string) => {
  if (text.trim() === '') {
    return { ok: true, value: undefined } as const
  }

  try {
    return { ok: true, value: JSON.parse(text) } as const
  } catch {
    return { ok: false } as const
  }
}

/** Runs an operation on the text a caller sent, parsed by the operation's schema, and answers as JSON. */
const answer = <E, R>(
  operation: AnyOperation,
  text: string,
  run: (data: Parsed) => Effect.Effect<unknown, E, R>,
) => {
  const json = sent(text)

  if (!json.ok) {
    return Effect.succeed(refusal(400, 'invalid_input', 'The input must be JSON'))
  }

  const parsed = operation.input.safeParse(json.value)

  if (!parsed.success) {
    return Effect.succeed(refusal(400, 'invalid_input', z.prettifyError(parsed.error)))
  }

  return run(parsed.data).pipe(
    Effect.map((data) =>
      Response.json(
        { data: data ?? null },
        // Nothing here is for a cache unless an operation says otherwise.
        { headers: { 'Cache-Control': 'private, no-store', ...operation.headers } },
      ),
    ),
  )
}

/** What a caller sent as input: the body of a POST, or `?input=` of a GET. Null when it is too large. */
const inputOf = (request: Request) =>
  Effect.gen(function* () {
    if (request.method === 'GET') {
      return new URL(request.url).searchParams.get('input') ?? ''
    }

    return yield* readBody(request, BODY_LIMIT)
  })

/** An answer whatever happened: the caller went away, or something broke that `serve` has already logged in full. */
const settled = async (answering: Promise<Response>): Promise<Response> => {
  try {
    return await answering
  } catch (error) {
    return error instanceof DOMException && error.name === 'AbortError'
      ? new Response(null, { status: 499 })
      : refusal(500, 'failed', 'Something went wrong on our side. Try again in a moment.')
  }
}

/**
 * The HTTP API of this process's Spool, as one handler. Mount it under
 * `basePath` on any server that speaks `Request` and `Response`.
 */
export const httpApi = (options: HttpApiOptions = {}) => {
  const base = (options.basePath ?? '/api/v1').replace(/\/+$/, '')
  const origins = options.origins ?? []

  const handle = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname

    if (path !== base && !path.startsWith(`${base}/`)) {
      return refusal(404, 'not_found', 'Not found')
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204 })
    }

    if (path === base || path === `${base}/`) {
      return request.method === 'GET'
        ? Response.json({ data: reference() })
        : refusal(405, 'method_not_allowed', 'The list of operations is read with GET')
    }

    if (path === `${base}/openapi.json`) {
      return request.method === 'GET'
        ? Response.json(openApi(base))
        : refusal(405, 'method_not_allowed', 'The OpenAPI document is read with GET')
    }

    const operation = operationNamed(path.slice(base.length + 1))

    if (!operation) {
      return refusal(404, 'not_found', 'No such operation')
    }

    const reads = operation.kind === 'read' && request.method === 'GET'

    if (request.method !== 'POST' && !reads) {
      return refusal(
        405,
        'method_not_allowed',
        operation.kind === 'read' ? 'Use GET or POST' : 'Use POST',
        { Allow: operation.kind === 'read' ? 'GET, POST' : 'POST' },
      )
    }

    // A bearer token, when one is sent, is all that says who is asking: a cookie beside it counts for nothing.
    // Any `Authorization` header at all: one this server can't read must not fall through to the cookie,
    // where an auth provider's own reading of the header could still count it.
    const token = bearerToken(request.headers)
    const byToken = request.headers.has('authorization')

    // A cookie proves who is asking only to this site's own pages.
    if (!byToken && !fromThisSite(request)) {
      return refusal(403, 'cross_site', 'This request came from another site')
    }

    // The session belongs to the request: read here, before any Effect, as the auth port asks.
    const cookieSession = byToken ? null : await spool().auth.session(request)

    const program = Effect.gen(function* () {
      // An API key says so by its shape, and is never also tried as a sign-in token.
      // Nobody is known yet, so a failure here says nothing of the database's own words.
      const key =
        options.keys === true && token !== null && isApiKey(token)
          ? yield* keyHolder(token).pipe(
              Effect.catch((error) =>
                Effect.as(
                  Effect.logError(`[http] A key could not be checked: ${error.message}`),
                  UNCHECKED,
                ),
              ),
            )
          : null

      if (key === UNCHECKED) {
        return refusal(500, 'failed', 'Something went wrong on our side. Try again in a moment.')
      }

      const signedInAs =
        token !== null && !isApiKey(token) && options.tokens
          ? yield* verifyToken(token, options.tokens)
          : null

      const tokenUser = key?.userId ?? signedInAs

      if (byToken && tokenUser === null) {
        return refusal(401, 'unauthorized', 'This token is not one this server takes')
      }

      if (key?.readOnly && operation.kind !== 'read') {
        return refusal(403, 'read_only', 'This key may only read')
      }

      const session = tokenUser === null ? cookieSession : tokenSession(tokenUser)

      return yield* asCaller(session).pipe(
        // The session a program is told of is the caller's, however they proved who they are.
        Effect.provideService(CurrentRequest, {
          headers: request.headers,
          signal: request.signal,
          session,
        }),
        Effect.provideService(ReadOnlyCaller, key?.readOnly === true),
      )
    }).pipe(Effect.catch((error: StaffError) => Effect.succeed(failed(error))))

    const asCaller = (session: Session | null) => {
      const scope = wanted(session, request.headers)

      if (operation.access === 'open') {
        return Effect.flatMap(inputOf(request), (text) => {
          if (text === null) {
            return Effect.succeed(refusal(413, 'too_large', 'The input is too large'))
          }

          return answer(operation, text, (data) =>
            forStrangers(operation.name, operation.run({ data })),
          )
        })
      }

      return forStaff(session?.userId, scope, (user) => {
        const respond = (text: string) =>
          answer(operation, text, (data) => operation.run({ data, user }))

        // A write sent with an `Idempotency-Key` runs once for this teammate, and repeats get its first answer.
        if (operation.kind === 'write') {
          return idempotent(request, { caller: `staff:${user.id}` }, (_, body) => respond(body))
        }

        return Effect.flatMap(inputOf(request), (text) =>
          text === null
            ? Effect.succeed(refusal(413, 'too_large', 'The input is too large'))
            : respond(text),
        )
      })
    }

    return serve(
      runtime(),
      `http.${operation.name}`,
      { headers: request.headers, signal: request.signal, session: cookieSession },
      program,
    )
  }

  return async (request: Request): Promise<Response> => {
    const cors = corsFor(request, origins)

    const response = await settled(handle(request))

    for (const [name, value] of Object.entries(cors)) {
      response.headers.set(name, value)
    }

    return response
  }
}
