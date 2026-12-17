import { createHash } from 'node:crypto'

import { Effect, Layer, Option } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { z } from 'zod'

import {
  Agents,
  type AgentsAdapter,
  type AssistantChat,
  CHATS_LISTED,
  type Run,
} from '../../../server/runtime/agents'
import type { Session } from '../../../server/runtime/auth'
import * as config from '../../../server/runtime/config'
import { AgentsError, messageOf, type Timeout } from '../../../server/runtime/errors'
import { parseJson } from '../../../server/runtime/json'
import { policies, withPolicy } from '../../../server/runtime/policies'
import { CurrentRequest } from '../../../server/runtime/request'
import { currentSession } from '../../../server/runtime/session'
import {
  createSseParser,
  createStreamTranslator,
  DONE,
  jsonValue,
  singleMessageSseResponse,
  sse,
  SSE_HEADERS,
  toUiMessages,
} from './stream'

/**
 * Swirls v2 (https://swirls.ai): workflows and the assistant over Swirls v2's
 * runtime API, with zero-config workload identity, actor audit attribution,
 * token-level SSE chat streaming, and first-class conversation ownership.
 *
 *   SWIRLS_API_URL              base URL of the Swirls v2 API
 *   SWIRLS_BUSINESS_ID          the business id (falls back to SWIRLS_PROJECT_ID)
 *   SWIRLS_APP_TOKEN            scoped workload token / macaroon (Hosted by Swirls)
 *   VERCEL_OIDC_TOKEN           Vercel OIDC workload token (or x-vercel-oidc-token header)
 *   SWIRLS_FEDERATION_TOKEN_URL optional Fabric token-exchange endpoint for OIDC federation
 *   SWIRLS_API_KEY              optional explicit API key
 *   SWIRLS_JWT_TEMPLATE         optional auth provider token template (default "swirls")
 *   SWIRLS_ENVIRONMENT          optional target environment slug
 *
 * Auth resolution priority:
 *   1. Injected workload token (`SWIRLS_APP_TOKEN`)
 *   2. Vercel OIDC token (`x-vercel-oidc-token` header or `VERCEL_OIDC_TOKEN`),
 *      exchanged via Fabric federation when configured
 *   3. Explicit `SWIRLS_API_KEY`
 *   4. Per-user Fabric/OIDC token from `session.getToken(...)`
 *
 * Every workflow and chat request carries `X-Swirls-Actor` so Swirls v2's audit
 * log records which teammate initiated the action.
 */

export type SwirlsV2Options = {
  /** The assistant's agent and channel names. Defaults to `spool_assistant` / `spool_web`. */
  readonly assistant?: { readonly agentName: string; readonly channel?: string }
  /** Optional override for `SWIRLS_API_URL`. */
  readonly apiUrl?: string
  /** Optional override for `SWIRLS_BUSINESS_ID` / `SWIRLS_PROJECT_ID`. */
  readonly businessId?: string
  /** Optional override for `SWIRLS_ENVIRONMENT`. */
  readonly environment?: string
  /** Optional Fabric OAuth2 token-exchange endpoint for Vercel/OIDC federation. */
  readonly federationTokenUrl?: string
  /** Polling interval in ms when an older v2 chat endpoint returns non-SSE JSON. Default 500. */
  readonly pollIntervalMs?: number
  /** Maximum time in ms to wait when polling a non-SSE chat reply. Default 30_000. */
  readonly pollTimeoutMs?: number
  /** Custom `fetch` for streaming SSE endpoints (tests). Defaults to global fetch. */
  readonly streamFetch?: (input: string, init?: RequestInit) => Promise<Response>
}

export type ActorHeader = {
  externalUserId: string
  email?: string
  name?: string
}

type WorkflowRunPayload = {
  workflow: string
  input: Parameters<typeof Agents.Service.executeWorkflow>[1]
  businessId?: string
  environment?: string
}

type ConversationCreatePayload = {
  agent: string
  channel: string
  owner: string
  title: string | null
  businessId?: string
}

type TokenExchangeForm = {
  grant_type: string
  subject_token: string
  subject_token_type: string
  audience?: string
}

type RequestHeaders = {
  authorization: string
  accept?: string
  'content-type'?: string
  'x-swirls-actor'?: string
  'x-swirls-actor-token'?: string
}

type ExtraHeaders = {
  accept?: string
  'content-type'?: string
}

type ResolvedAuth = {
  readonly bearer: string
  readonly source: 'workload' | 'vercel-oidc' | 'api-key' | 'user'
  readonly actorToken?: string
}

type CachedToken = {
  readonly accessToken: string
  readonly expiresAt: number
}

const REFRESH_SKEW_MS = 30_000
const MAX_CACHED_TOKENS = 500
const DEFAULT_POLL_INTERVAL_MS = 500
const DEFAULT_POLL_TIMEOUT_MS = 30_000
const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange'
const JWT_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:jwt'

const timedOut = (timeout: Timeout) => Effect.fail(new AgentsError({ message: timeout.message }))

const trimUrl = (url: string) => url.replace(/\/+$/, '')

/** Strips `"workflow:"` or `"swirls:"` target prefixes if passed directly. */
export const normalizeWorkflowName = (name: string): string =>
  name.replace(/^(?:workflow|swirls):/, '')

const actorInputSchema = z.object({
  id: z.string().min(1),
  email: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
})

/** Extracts an `X-Swirls-Actor` payload from workflow input and/or the current session. */
export function buildActorHeader(
  input: Parameters<typeof Agents.Service.executeWorkflow>[1] | null,
  session: Session | null,
): ActorHeader | null {
  const inputActor = input && Object.hasOwn(input, 'actor') ? input['actor'] : undefined
  const parsed = actorInputSchema.safeParse(inputActor)

  if (parsed.success) {
    const actor: ActorHeader = { externalUserId: parsed.data.id }

    if (parsed.data.email) {
      actor.email = parsed.data.email
    }

    if (parsed.data.name) {
      actor.name = parsed.data.name
    }

    return actor
  }

  if (!session) {
    return null
  }

  const actor: ActorHeader = { externalUserId: session.userId }

  if (session.email) {
    actor.email = session.email
  }

  if (session.name) {
    actor.name = session.name
  }

  return actor
}

const tokenExchangeSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().optional(),
})

const runResponseSchema = z
  .object({
    runId: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
    executionId: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
  })
  .loose()

const conversationItemSchema = z
  .object({
    id: z.string().min(1).optional(),
    conversationId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    title: z.string().nullable().optional(),
    updatedAt: z.string().optional(),
    createdAt: z.string().optional(),
  })
  .loose()

const listConversationsSchema = z
  .object({
    conversations: z.array(conversationItemSchema).optional(),
    items: z.array(conversationItemSchema).optional(),
    sessions: z.array(conversationItemSchema).optional(),
  })
  .loose()

const createConversationSchema = z
  .object({
    id: z.string().min(1).optional(),
    conversationId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
  })
  .loose()

const messagesEnvelopeSchema = z
  .object({
    messages: z.array(jsonValue).optional(),
    items: z.array(jsonValue).optional(),
  })
  .loose()

const jsonMessageReplySchema = z
  .object({
    status: z.string().optional(),
    text: z.string().optional(),
    content: z.string().optional(),
    message: z
      .object({
        id: z.string().optional(),
        role: z.string().optional(),
        text: z.string().optional(),
        content: z.string().optional(),
      })
      .loose()
      .optional(),
  })
  .loose()

const sentChatBody = z.object({
  id: z.string().min(1).max(200),
  trigger: z.string().optional(),
  messages: z
    .array(
      z.object({
        role: z.string(),
        parts: z.array(z.object({ type: z.string(), text: z.string().optional() })),
      }),
    )
    .min(1),
})

const errorBodySchema = z
  .object({
    error: z.string().optional(),
    message: z.string().optional(),
  })
  .loose()

const textOfLastUserMessage = (
  messages: z.infer<typeof sentChatBody>['messages'],
): string | null => {
  const last = messages.at(-1)

  if (last?.role !== 'user') {
    return null
  }

  const text = last.parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('\n')
    .trim()

  return text === '' ? null : text
}

const refusal = (status: number, error: string) => Response.json({ error }, { status })

const errorMessageOf = (status: number, bodyText: string): string => {
  const parsed = errorBodySchema.safeParse(parseJson(bodyText))

  if (parsed.success && (parsed.data.message || parsed.data.error)) {
    return parsed.data.message ?? parsed.data.error ?? `Swirls returned ${status}`
  }

  return `Swirls returned ${status}`
}

const hashKey = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24)

const buildHeaders = (
  auth: ResolvedAuth,
  actor: ActorHeader | null,
  extra: ExtraHeaders = {},
): RequestHeaders => {
  const headers: RequestHeaders = {
    authorization: `Bearer ${auth.bearer}`,
    ...extra,
  }

  if (actor) {
    headers['x-swirls-actor'] = JSON.stringify(actor)
  }

  if (auth.actorToken) {
    headers['x-swirls-actor-token'] = auth.actorToken
  }

  return headers
}

const translateSseResponse = (upstream: Response, abort: AbortController): Response => {
  const reader = upstream.body?.getReader()

  if (!reader) {
    return singleMessageSseResponse('')
  }

  const parser = createSseParser()
  const translator = createStreamTranslator()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enqueue = (line: string) => controller.enqueue(encoder.encode(line))
      let sawDone = false

      try {
        for (;;) {
          const { done, value } = await reader.read()

          if (done) {
            break
          }

          const frames = parser.push(decoder.decode(value, { stream: true }))

          for (const frame of frames) {
            const translated = translator.push(frame)

            for (const chunk of translated.chunks) {
              enqueue(sse(chunk))
            }

            if (translated.done) {
              sawDone = true
              break
            }
          }

          if (sawDone) {
            break
          }
        }

        if (!sawDone) {
          for (const frame of parser.flush()) {
            const translated = translator.push(frame)

            for (const chunk of translated.chunks) {
              enqueue(sse(chunk))
            }
          }
        }
      } catch (cause) {
        if (abort.signal.aborted) {
          return
        }

        enqueue(sse({ type: 'error', errorText: messageOf(cause) }))
      }

      for (const chunk of translator.end()) {
        enqueue(sse(chunk))
      }

      enqueue(DONE)
      controller.close()
    },
    cancel() {
      abort.abort()
      void reader.cancel().catch(() => undefined)
    },
  })

  return new Response(stream, { headers: SSE_HEADERS })
}

const layer = (options: SwirlsV2Options) =>
  Layer.effect(
    Agents,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const agentName = options.assistant?.agentName ?? 'spool_assistant'
      const channel = options.assistant?.channel ?? 'spool_web'
      const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
      const pollTimeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS
      const exchangedTokens = new Map<string, CachedToken>()

      const resolveApiUrl = Effect.gen(function* () {
        const raw = options.apiUrl ?? (yield* config.variable('SWIRLS_API_URL'))
        return raw ? trimUrl(raw) : null
      })

      const resolveBusinessId = Effect.gen(function* () {
        return (
          options.businessId ??
          (yield* config.variable('SWIRLS_BUSINESS_ID')) ??
          (yield* config.variable('SWIRLS_PROJECT_ID')) ??
          null
        )
      })

      const resolveEnvironment = Effect.gen(function* () {
        return options.environment ?? (yield* config.variable('SWIRLS_ENVIRONMENT')) ?? null
      })

      const resolveFederationUrl = Effect.gen(function* () {
        if (options.federationTokenUrl) {
          return trimUrl(options.federationTokenUrl)
        }

        const explicit = yield* config.variable('SWIRLS_FEDERATION_TOKEN_URL')

        if (explicit) {
          return trimUrl(explicit)
        }

        const issuer = yield* config.variable('SWIRLS_AUTH_ISSUER')
        return issuer ? `${trimUrl(issuer)}/oauth2/token` : null
      })

      /** RFC 8693 OAuth2 token exchange against Fabric federation, cached per subject token. */
      const exchangeOidcToken = Effect.fn('SwirlsV2.exchangeOidcToken')(function* (
        subjectToken: string,
        federationUrl: string,
        audience: string | null,
      ) {
        const cacheKey = `${federationUrl}:${hashKey(subjectToken)}`
        const cached = exchangedTokens.get(cacheKey)

        if (cached && cached.expiresAt - REFRESH_SKEW_MS > Date.now()) {
          return cached.accessToken
        }

        const form: TokenExchangeForm = {
          grant_type: TOKEN_EXCHANGE_GRANT,
          subject_token: subjectToken,
          subject_token_type: JWT_TOKEN_TYPE,
        }

        if (audience) {
          form.audience = audience
        }

        const request = HttpClientRequest.post(federationUrl).pipe(
          HttpClientRequest.setHeaders({ accept: 'application/json' }),
          HttpClientRequest.bodyUrlParams(form),
        )

        const response = yield* http.execute(request).pipe(
          Effect.flatMap((res) => Effect.map(res.text, (text) => ({ status: res.status, text }))),
          Effect.mapError((cause) => new AgentsError({ message: messageOf(cause) })),
          withPolicy({ ...policies.oauth, service: 'Swirls Fabric' }),
          Effect.catchTag('Timeout', timedOut),
        )

        if (response.status < 200 || response.status >= 300) {
          return yield* new AgentsError({
            message: `Swirls federation token exchange failed: ${errorMessageOf(response.status, response.text)}`,
          })
        }

        const parsed = tokenExchangeSchema.safeParse(parseJson(response.text))

        if (!parsed.success) {
          return yield* new AgentsError({
            message: 'Swirls federation token exchange returned an unexpected response',
          })
        }

        if (exchangedTokens.size >= MAX_CACHED_TOKENS) {
          exchangedTokens.clear()
        }

        const expiresIn = parsed.data.expires_in ?? 900

        exchangedTokens.set(cacheKey, {
          accessToken: parsed.data.access_token,
          expiresAt: Date.now() + expiresIn * 1000,
        })

        return parsed.data.access_token
      })

      /**
       * Resolves authentication in strict priority order:
       *   1. `SWIRLS_APP_TOKEN` (scoped macaroon / workload JWT)
       *   2. Vercel OIDC token (`x-vercel-oidc-token` header or `VERCEL_OIDC_TOKEN`)
       *   3. `SWIRLS_API_KEY`
       *   4. Per-user Fabric/OIDC token from `session.getToken(...)`
       */
      const resolveAuth = Effect.fn('SwirlsV2.resolveAuth')(function* (session: Session | null) {
        const template = (yield* config.variable('SWIRLS_JWT_TEMPLATE')) ?? 'swirls'

        const readUserToken = (): Effect.Effect<string | null> =>
          session
            ? Effect.tryPromise({
                try: () => session.getToken({ template }),
                catch: () => null,
              }).pipe(Effect.orElseSucceed(() => null))
            : Effect.succeed(null)

        // 1. Injected Swirls workload token (Hosted-by-Swirls)
        const workloadToken = yield* config.variable('SWIRLS_APP_TOKEN')

        if (workloadToken) {
          const actorToken = yield* readUserToken()

          const resolved: ResolvedAuth = actorToken
            ? { bearer: workloadToken, source: 'workload', actorToken }
            : { bearer: workloadToken, source: 'workload' }

          return resolved
        }

        // 2. Vercel OIDC token (request header or env var), exchanged via Fabric federation if configured
        const req = yield* Effect.serviceOption(CurrentRequest)

        const headerOidc = Option.isSome(req)
          ? req.value.headers.get('x-vercel-oidc-token')?.trim() || undefined
          : undefined

        const vercelOidc = headerOidc ?? (yield* config.variable('VERCEL_OIDC_TOKEN'))

        if (vercelOidc) {
          const federationUrl = yield* resolveFederationUrl

          const audience =
            (yield* config.variable('SWIRLS_FEDERATION_AUDIENCE')) ?? (yield* resolveBusinessId)

          const bearer = federationUrl
            ? yield* exchangeOidcToken(vercelOidc, federationUrl, audience)
            : vercelOidc

          const actorToken = yield* readUserToken()

          const resolved: ResolvedAuth = actorToken
            ? { bearer, source: 'vercel-oidc', actorToken }
            : { bearer, source: 'vercel-oidc' }

          return resolved
        }

        // 3. Explicit static API key
        const apiKey = yield* config.variable('SWIRLS_API_KEY')

        if (apiKey) {
          const actorToken = yield* readUserToken()

          const resolved: ResolvedAuth = actorToken
            ? { bearer: apiKey, source: 'api-key', actorToken }
            : { bearer: apiKey, source: 'api-key' }

          return resolved
        }

        // 4. Per-user Fabric / OIDC token from session.getToken(...)
        if (!session) {
          return null
        }

        const userToken = yield* readUserToken()

        if (!userToken) {
          return null
        }

        const explicitFederation =
          options.federationTokenUrl ?? (yield* config.variable('SWIRLS_FEDERATION_TOKEN_URL'))

        const bearer = explicitFederation
          ? yield* exchangeOidcToken(
              userToken,
              trimUrl(explicitFederation),
              yield* resolveBusinessId,
            )
          : userToken

        return { bearer, source: 'user' } satisfies ResolvedAuth
      })

      const sendJson = Effect.fn('SwirlsV2.sendJson')(function* (
        request: HttpClientRequest.HttpClientRequest,
        policy: typeof policies.agentsRead | typeof policies.agentsRun,
      ) {
        return yield* http.execute(request).pipe(
          Effect.flatMap((res) =>
            Effect.map(res.text, (text) => ({
              status: res.status,
              ok: res.status >= 200 && res.status < 300,
              text,
            })),
          ),
          Effect.mapError((cause) => new AgentsError({ message: messageOf(cause) })),
          withPolicy({ ...policy, service: 'Swirls' }),
          Effect.catchTag('Timeout', timedOut),
        )
      })

      const configured = Effect.map(resolveApiUrl, (url) => url !== null)

      const executeWorkflow = Effect.fn('SwirlsV2.executeWorkflow')(function* (
        name: string,
        input: Parameters<typeof Agents.Service.executeWorkflow>[1],
      ) {
        const apiUrl = yield* resolveApiUrl

        if (!apiUrl) {
          const reason = 'Swirls v2 is not configured (SWIRLS_API_URL)'
          yield* Effect.logWarning(`[swirls-v2] skipped workflow "${name}": ${reason}`)
          return { skipped: true, reason } satisfies Run
        }

        const session = yield* currentSession
        const auth = yield* resolveAuth(session)

        if (!auth) {
          const reason =
            'no Swirls credential is available (SWIRLS_APP_TOKEN, VERCEL_OIDC_TOKEN, SWIRLS_API_KEY, or a signed-in session)'

          yield* Effect.logWarning(`[swirls-v2] skipped workflow "${name}": ${reason}`)
          return { skipped: true, reason } satisfies Run
        }

        const workflow = normalizeWorkflowName(name)
        const businessId = yield* resolveBusinessId
        const environment = yield* resolveEnvironment
        const actor = buildActorHeader(input, session)
        const payload: WorkflowRunPayload = { workflow, input }

        if (businessId) {
          payload.businessId = businessId
        }

        if (environment) {
          payload.environment = environment
        }

        const request = HttpClientRequest.post(`${apiUrl}/swirls/runs`).pipe(
          HttpClientRequest.setHeaders(
            buildHeaders(auth, actor, {
              accept: 'application/json',
              'content-type': 'application/json',
            }),
          ),
          HttpClientRequest.bodyText(JSON.stringify(payload), 'application/json'),
        )

        const response = yield* sendJson(request, policies.agentsRun)

        if (!response.ok) {
          return yield* new AgentsError({
            message: errorMessageOf(response.status, response.text),
          })
        }

        const parsed = runResponseSchema.safeParse(parseJson(response.text))

        const runId = parsed.success
          ? (parsed.data.runId ?? parsed.data.id ?? parsed.data.executionId)
          : undefined

        if (!runId) {
          return yield* new AgentsError({
            message: `Swirls workflow "${workflow}" started without returning a runId`,
          })
        }

        const run: Run = { skipped: false, executionId: runId, runId }

        if (parsed.success && parsed.data.url) {
          run.url = parsed.data.url
        }

        return run
      })

      const chat = Effect.gen(function* () {
        const apiUrl = yield* resolveApiUrl
        const session = yield* currentSession

        if (!apiUrl || !session) {
          return null
        }

        const auth = yield* resolveAuth(session).pipe(Effect.orElseSucceed(() => null))

        if (!auth) {
          return null
        }

        const businessId = yield* resolveBusinessId
        const run = Effect.runPromiseWith(yield* Effect.context())
        const owner = session.userId
        const baseActor = buildActorHeader(null, session)
        const doStreamFetch = options.streamFetch ?? globalThis.fetch

        const fetchMessages = async (sessionId: string) => {
          const request = HttpClientRequest.get(
            `${apiUrl}/agents/conversations/${encodeURIComponent(sessionId)}/messages`,
          ).pipe(
            HttpClientRequest.setHeaders(
              buildHeaders(auth, baseActor, { accept: 'application/json' }),
            ),
          )

          const res = await run(sendJson(request, policies.agentsRead))

          if (res.status === 404) {
            return []
          }

          if (!res.ok) {
            throw new AgentsError({ message: errorMessageOf(res.status, res.text) })
          }

          const json = parseJson(res.text)

          if (Array.isArray(json)) {
            return toUiMessages(json)
          }

          const envelope = messagesEnvelopeSchema.safeParse(json)

          if (envelope.success) {
            const list = envelope.data.messages ?? envelope.data.items ?? []
            return toUiMessages(list)
          }

          return []
        }

        const pollForAssistantReply = async (
          sessionId: string,
          previousAssistantCount: number,
        ): Promise<Response> => {
          const deadline = Date.now() + pollTimeoutMs

          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
            const messages = await fetchMessages(sessionId)
            const assistantMessages = messages.filter((m) => m.role === 'assistant')

            if (assistantMessages.length > previousAssistantCount) {
              const latest = assistantMessages.at(-1)

              const text =
                latest?.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('') ?? ''

              return singleMessageSseResponse(text)
            }
          }

          return singleMessageSseResponse('')
        }

        const assistantChat: AssistantChat = {
          regenerate: false,
          // Swirls v2 conversations have first-class owner scoping by user.
          shared: false,

          async listSessions(listed) {
            const params = new URLSearchParams({
              agent: agentName,
              owner,
              limit: String(listed?.limit ?? CHATS_LISTED),
            })

            if (businessId) {
              params.set('businessId', businessId)
            }

            const request = HttpClientRequest.get(
              `${apiUrl}/agents/conversations?${params.toString()}`,
            ).pipe(
              HttpClientRequest.setHeaders(
                buildHeaders(auth, baseActor, { accept: 'application/json' }),
              ),
            )

            const res = await run(sendJson(request, policies.agentsRead))

            if (!res.ok) {
              throw new AgentsError({ message: errorMessageOf(res.status, res.text) })
            }

            const json = parseJson(res.text)
            const envelope = listConversationsSchema.safeParse(json)

            const items = envelope.success
              ? (envelope.data.conversations ?? envelope.data.items ?? envelope.data.sessions ?? [])
              : []

            return items.flatMap((item) => {
              const sessionId = item.id ?? item.conversationId ?? item.sessionId

              if (!sessionId) {
                return []
              }

              const stamp = item.updatedAt ?? item.createdAt
              return [
                {
                  sessionId,
                  title: item.title ?? null,
                  updatedAt: stamp ? new Date(stamp) : new Date(),
                },
              ]
            })
          },

          async createSession(made) {
            const payload: ConversationCreatePayload = {
              agent: agentName,
              channel,
              owner,
              title: made?.title ?? null,
            }

            if (businessId) {
              payload.businessId = businessId
            }

            const request = HttpClientRequest.post(`${apiUrl}/agents/conversations`).pipe(
              HttpClientRequest.setHeaders(
                buildHeaders(auth, baseActor, {
                  accept: 'application/json',
                  'content-type': 'application/json',
                }),
              ),
              HttpClientRequest.bodyText(JSON.stringify(payload), 'application/json'),
            )

            const res = await run(sendJson(request, policies.agentsRun))

            if (!res.ok) {
              throw new AgentsError({ message: errorMessageOf(res.status, res.text) })
            }

            const parsed = createConversationSchema.safeParse(parseJson(res.text))

            const sessionId = parsed.success
              ? (parsed.data.id ?? parsed.data.conversationId ?? parsed.data.sessionId)
              : undefined

            if (!sessionId) {
              throw new AgentsError({
                message: 'Swirls created a conversation without returning its id',
              })
            }

            return { sessionId }
          },

          async renameSession(sessionId, title) {
            const request = HttpClientRequest.patch(
              `${apiUrl}/agents/conversations/${encodeURIComponent(sessionId)}`,
            ).pipe(
              HttpClientRequest.setHeaders(
                buildHeaders(auth, baseActor, {
                  accept: 'application/json',
                  'content-type': 'application/json',
                }),
              ),
              HttpClientRequest.bodyText(JSON.stringify({ title }), 'application/json'),
            )

            const res = await run(sendJson(request, policies.agentsRun))

            if (res.status === 404) {
              return false
            }

            if (!res.ok) {
              throw new AgentsError({ message: errorMessageOf(res.status, res.text) })
            }

            return true
          },

          async deleteSession(sessionId) {
            const request = HttpClientRequest.delete(
              `${apiUrl}/agents/conversations/${encodeURIComponent(sessionId)}`,
            ).pipe(
              HttpClientRequest.setHeaders(
                buildHeaders(auth, baseActor, { accept: 'application/json' }),
              ),
            )

            const res = await run(sendJson(request, policies.agentsRun))

            if (res.status === 404) {
              return false
            }

            if (!res.ok) {
              throw new AgentsError({ message: errorMessageOf(res.status, res.text) })
            }

            const parsed = z
              .object({ deleted: z.boolean().optional() })
              .safeParse(parseJson(res.text))

            return parsed.success && parsed.data.deleted !== undefined ? parsed.data.deleted : true
          },

          async getMessages(sessionId) {
            return { messages: await fetchMessages(sessionId) }
          },

          async forwardSend(request, { author }) {
            const parsed = sentChatBody.safeParse(await request.json().catch(() => null))

            if (!parsed.success) {
              return refusal(400, 'Not a chat message')
            }

            if (parsed.data.trigger === 'regenerate-message') {
              return refusal(400, 'A reply from this assistant cannot be asked for again')
            }

            const text = textOfLastUserMessage(parsed.data.messages)

            if (text === null) {
              return refusal(400, 'The message has no text')
            }

            const actor: ActorHeader = {
              externalUserId: author.memberId,
              name: author.displayName,
            }

            if (session.email) {
              actor.email = session.email
            }

            const abort = new AbortController()

            const previousAssistantCount = parsed.data.messages.filter(
              (m) => m.role === 'assistant',
            ).length

            const upstream = await doStreamFetch(
              `${apiUrl}/agents/conversations/${encodeURIComponent(parsed.data.id)}/messages`,
              {
                method: 'POST',
                headers: buildHeaders(auth, actor, {
                  accept: 'text/event-stream, application/json',
                  'content-type': 'application/json',
                }),
                body: JSON.stringify({
                  content: text,
                  message: text,
                  author: { externalUserId: author.memberId, name: author.displayName },
                }),
                signal: abort.signal,
              },
            )

            if (!upstream.ok) {
              const errText = await upstream.text().catch(() => '')
              return refusal(upstream.status, errorMessageOf(upstream.status, errText))
            }

            const contentType = upstream.headers.get('content-type') ?? ''

            if (contentType.includes('text/event-stream')) {
              return translateSseResponse(upstream, abort)
            }

            // Clean fallback for older v2 endpoints returning non-SSE JSON.
            const rawText = await upstream.text()
            const reply = jsonMessageReplySchema.safeParse(parseJson(rawText))

            if (reply.success) {
              const directText =
                reply.data.message?.text ??
                reply.data.message?.content ??
                reply.data.text ??
                reply.data.content

              if (directText !== undefined && directText !== '') {
                return singleMessageSseResponse(directText)
              }

              if (
                reply.data.status === 'pending' ||
                reply.data.status === 'running' ||
                reply.data.status === 'queued'
              ) {
                return pollForAssistantReply(parsed.data.id, previousAssistantCount)
              }
            }

            return pollForAssistantReply(parsed.data.id, previousAssistantCount)
          },

          async forwardResumeStream(sessionId) {
            const abort = new AbortController()

            const upstream = await doStreamFetch(
              `${apiUrl}/agents/conversations/${encodeURIComponent(sessionId)}/stream`,
              {
                method: 'GET',
                headers: buildHeaders(auth, baseActor, { accept: 'text/event-stream' }),
                signal: abort.signal,
              },
            )

            if (upstream.status === 204 || upstream.status === 404 || !upstream.ok) {
              return new Response(null, { status: 204 })
            }

            const contentType = upstream.headers.get('content-type') ?? ''

            if (!contentType.includes('text/event-stream')) {
              return new Response(null, { status: 204 })
            }

            return translateSseResponse(upstream, abort)
          },
        }

        return assistantChat
      })

      return Agents.of({ configured, executeWorkflow, chat })
    }),
  )

export const swirlsV2 = (options: SwirlsV2Options = {}): AgentsAdapter => ({
  id: 'swirls-v2',
  label: 'Swirls',
  layer: layer(options),
  setup:
    'The assistant is not configured (SWIRLS_API_URL, and SWIRLS_APP_TOKEN, Vercel OIDC, SWIRLS_API_KEY, or Swirls SSO)',
  features: [{ name: 'Swirls v2 workflows + assistant', vars: ['SWIRLS_API_URL'] }],
})
