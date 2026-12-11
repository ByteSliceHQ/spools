import { randomBytes, timingSafeEqual } from 'node:crypto'

import { Effect, Layer } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { z } from 'zod'

import type { Requirement } from '../../../server/runtime/adapter'
import { Auth, type AuthAdapter, type AuthUser } from '../../../server/runtime/auth'
import { AuthError, messageOf } from '../../../server/runtime/errors'
import { parseJson } from '../../../server/runtime/json'
import { policies, withPolicy } from '../../../server/runtime/policies'
import { Tokens } from '../../../server/runtime/tokens'
import { isAllowed } from '../../../server/users'
import {
  createPkce,
  type Jwk,
  jwksKeyring,
  kidOf,
  openCookie,
  readCookie,
  safeReturnTo,
  sealCookie,
  serializeCookie,
  verifyJwt,
} from './oidc'

/**
 * Swirls Fabric SSO auth adapter (`@swirls/spools/auth/swirls`).
 *
 * Signs teammates in via Swirls Fabric's OIDC/OAuth 2.0 server using PKCE
 * authorization code flow, offline JWKS verification, an encrypted HttpOnly
 * session cookie, and Spools' `admit()` access-list check.
 *
 *   SWIRLS_AUTH_ISSUER          OIDC issuer URL (e.g. https://auth.swirls.ai)
 *   SWIRLS_AUTH_CLIENT_ID       Fabric OIDC client id
 *   SWIRLS_AUTH_CLIENT_SECRET   Fabric OIDC client secret
 *   APP_URL                     the app's public address (redirect URI base)
 *   APP_SECRET                  optional: overrides cookie encryption secret
 *
 * `session.getToken()` returns the signed-in teammate's Swirls access token
 * so `swirlsV2()` carries per-user identity for audit attribution and
 * `spool_assistant`.
 */

export type SwirlsAuthOptions = {
  /** Override `SWIRLS_AUTH_ISSUER`. */
  readonly issuer?: string
  /** Override `SWIRLS_AUTH_CLIENT_ID`. */
  readonly clientId?: string
  /** Override `SWIRLS_AUTH_CLIENT_SECRET`. */
  readonly clientSecret?: string
  /** Override `APP_URL`. */
  readonly appUrl?: string
  /** Override cookie encryption secret (defaults to `APP_SECRET` or `SWIRLS_AUTH_CLIENT_SECRET`). */
  readonly cookieSecret?: string
  /** OIDC scopes requested during authorization. Default: `openid profile email offline_access`. */
  readonly scopes?: readonly string[]
  /** Session lifetime in seconds. Default: 7 days. */
  readonly sessionMaxAgeSeconds?: number
  /** Custom `fetch` for OIDC discovery, JWKS, and token exchange (tests). */
  readonly fetch?: (input: string, init?: RequestInit) => Promise<Response>
  /** Optional Fabric directory endpoint for `Auth.getUser` / `Auth.listUsers`. */
  readonly directoryUrl?: string
}

export type AdmitResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'unverified' | 'not_allowed'; readonly message: string }

/**
 * Checks whether a signed-in person may use this Spool: their email must be
 * verified by Fabric and listed in `spool.config.json` `access`.
 * Unverified is checked first so an unverified address never leaks the allowlist.
 */
export function admit(user: {
  readonly email: string | null
  readonly emailVerified: boolean
}): AdmitResult {
  if (!user.emailVerified || !user.email) {
    return {
      ok: false,
      reason: 'unverified',
      message: "That address hasn't been verified.",
    }
  }

  if (!isAllowed(user.email)) {
    return {
      ok: false,
      reason: 'not_allowed',
      message: 'That address may not use this Spool.',
    }
  }

  return { ok: true }
}

const API = '/api/auth'
const SESSION_COOKIE = 'spools_swirls_session'
const TX_COOKIE = 'spools_swirls_oidc_tx'
const TX_TTL_SECONDS = 600
const DEFAULT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60
const REFRESH_SKEW_MS = 60_000
const DISCOVERY_TTL_MS = 3_600_000

const env = (name: string): string | undefined => process.env[name]?.trim() || undefined
const trimUrl = (url: string) => url.replace(/\/+$/, '')

const isHttpUrl = (value: string): string | null =>
  URL.canParse(value.trim()) && ['http:', 'https:'].includes(new URL(value.trim()).protocol)
    ? null
    : 'must be a valid http(s) URL'

const discoverySchema = z
  .object({
    issuer: z.string().min(1),
    authorization_endpoint: z.string().min(1),
    token_endpoint: z.string().min(1),
    jwks_uri: z.string().min(1),
    userinfo_endpoint: z.string().optional(),
    end_session_endpoint: z.string().optional(),
  })
  .loose()

type DiscoveryDoc = z.infer<typeof discoverySchema>

const jwksSchema = z.object({
  keys: z.array(
    z
      .object({
        kty: z.string().min(1),
        kid: z.string().optional(),
        alg: z.string().optional(),
        use: z.string().optional(),
        n: z.string().optional(),
        e: z.string().optional(),
        crv: z.string().optional(),
        x: z.string().optional(),
        y: z.string().optional(),
      })
      .loose(),
  ),
})

const tokenEndpointSchema = z
  .object({
    access_token: z.string().min(1).optional(),
    id_token: z.string().min(1).optional(),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().optional(),
    error: z.string().optional(),
  })
  .loose()

const userinfoSchema = z
  .object({
    sub: z.string().min(1),
    email: z.string().optional(),
    email_verified: z.boolean().optional(),
    name: z.string().optional(),
  })
  .loose()

const txPayloadSchema = z.object({
  state: z.string().min(1),
  nonce: z.string().min(1),
  codeVerifier: z.string().min(1),
  returnTo: z.string().min(1),
  expiresAt: z.number(),
})

const sessionPayloadSchema = z.object({
  userId: z.string().min(1),
  email: z.string().min(1),
  name: z.string().nullable(),
  accessToken: z.string().nullable(),
  idToken: z.string().nullable(),
  refreshToken: z.string().nullable().optional(),
  tokenExpiresAt: z.number().nullable().optional(),
  expiresAt: z.number(),
})

type SessionPayload = z.infer<typeof sessionPayloadSchema>

const directoryUserSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().nullable().optional(),
    email: z.string().nullable().optional(),
    emailVerified: z.boolean().optional(),
  })
  .loose()

const directoryListSchema = z
  .object({
    users: z.array(directoryUserSchema).optional(),
    items: z.array(directoryUserSchema).optional(),
  })
  .loose()

const timingSafeMatch = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  return left.byteLength === right.byteLength && timingSafeEqual(left, right)
}

const nameOfClaims = (claims: {
  readonly name?: string
  readonly given_name?: string
  readonly family_name?: string
}): string | null => {
  if (claims.name?.trim()) {
    return claims.name.trim()
  }

  const joined = [claims.given_name, claims.family_name].filter(Boolean).join(' ').trim()
  return joined || null
}

const defaultRequirements = (): Requirement[] => {
  const base: Requirement[] = [
    { name: 'SWIRLS_AUTH_ISSUER', check: isHttpUrl },
    { name: 'SWIRLS_AUTH_CLIENT_ID' },
    { name: 'SWIRLS_AUTH_CLIENT_SECRET' },
    { name: 'APP_URL', check: isHttpUrl },
  ]

  return process.env['NODE_ENV'] === 'production' ? base : base.filter((req) => !!env(req.name))
}

/** Swirls Fabric OIDC/OAuth auth adapter. */
export function swirlsAuth(options: SwirlsAuthOptions = {}): AuthAdapter {
  const doFetch = options.fetch ?? globalThis.fetch
  const sessionMaxAge = options.sessionMaxAgeSeconds ?? DEFAULT_SESSION_TTL_SECONDS
  const scopes = options.scopes ?? ['openid', 'profile', 'email', 'offline_access']

  // In-memory directory of verified users seen via sign-in or bearer JWT verification.
  const knownUsers = new Map<string, AuthUser>()

  let cachedDiscovery: { issuer: string; doc: DiscoveryDoc; fetchedAt: number } | null = null
  let cachedKeyring: { issuer: string; ring: ReturnType<typeof jwksKeyring> } | null = null

  const readSettings = () => {
    const issuer = trimUrl(options.issuer ?? env('SWIRLS_AUTH_ISSUER') ?? '')
    const clientId = options.clientId ?? env('SWIRLS_AUTH_CLIENT_ID') ?? ''
    const clientSecret = options.clientSecret ?? env('SWIRLS_AUTH_CLIENT_SECRET') ?? ''
    const appUrl = options.appUrl ?? env('APP_URL') ?? 'http://localhost:3000'
    const origin = URL.canParse(appUrl) ? new URL(appUrl).origin : 'http://localhost:3000'
    const cookieSecret = options.cookieSecret ?? env('APP_SECRET') ?? clientSecret

    return {
      issuer,
      clientId,
      clientSecret,
      origin,
      secure: origin.startsWith('https:'),
      cookieSecret,
    }
  }

  const discover = async (issuer: string): Promise<DiscoveryDoc> => {
    if (
      cachedDiscovery &&
      cachedDiscovery.issuer === issuer &&
      Date.now() - cachedDiscovery.fetchedAt < DISCOVERY_TTL_MS
    ) {
      return cachedDiscovery.doc
    }

    const fallback: DiscoveryDoc = {
      issuer,
      authorization_endpoint: `${issuer}/oauth2/authorize`,
      token_endpoint: `${issuer}/oauth2/token`,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      userinfo_endpoint: `${issuer}/oauth2/userinfo`,
    }

    try {
      const response = await doFetch(`${issuer}/.well-known/openid-configuration`, {
        headers: { accept: 'application/json' },
      })

      if (response.ok) {
        const parsed = discoverySchema.safeParse(parseJson(await response.text()))

        if (parsed.success) {
          cachedDiscovery = { issuer, doc: parsed.data, fetchedAt: Date.now() }
          return parsed.data
        }
      }
    } catch {
      // Fall back to standard OIDC paths on discovery failure.
    }

    cachedDiscovery = { issuer, doc: fallback, fetchedAt: Date.now() }
    return fallback
  }

  const keyringFor = (issuer: string) => {
    if (cachedKeyring?.issuer !== issuer) {
      const ring = jwksKeyring(async (): Promise<readonly Jwk[]> => {
        const doc = await discover(issuer)
        const response = await doFetch(doc.jwks_uri, { headers: { accept: 'application/json' } })

        if (!response.ok) {
          return []
        }

        const parsed = jwksSchema.safeParse(parseJson(await response.text()))
        return parsed.success ? parsed.data.keys : []
      })

      cachedKeyring = { issuer, ring }
    }

    return cachedKeyring.ring
  }

  const rememberUser = (user: { id: string; email: string; name: string | null }) => {
    knownUsers.set(user.id, {
      id: user.id,
      email: user.email,
      name: user.name,
      accounts: [],
    })
  }

  const refreshAccessToken = async (
    current: SessionPayload,
    issuer: string,
    clientId: string,
    clientSecret: string,
  ): Promise<SessionPayload | null> => {
    if (!current.refreshToken) {
      return null
    }

    const doc = await discover(issuer)

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: current.refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    })

    const response = await doFetch(doc.token_endpoint, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    }).catch(() => null)

    if (!response?.ok) {
      return null
    }

    const parsed = tokenEndpointSchema.safeParse(parseJson(await response.text()))

    if (!parsed.success || !parsed.data.access_token) {
      return null
    }

    return {
      ...current,
      accessToken: parsed.data.access_token,
      idToken: parsed.data.id_token ?? current.idToken,
      refreshToken: parsed.data.refresh_token ?? current.refreshToken,
      tokenExpiresAt: parsed.data.expires_in ? Date.now() + parsed.data.expires_in * 1000 : null,
    }
  }

  const directoryLayer = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient

      const fetchDirectory = Effect.fn('SwirlsAuth.fetchDirectory')(function* (path: string) {
        const settings = readSettings()
        const base = options.directoryUrl ?? (settings.issuer ? `${settings.issuer}/api/users` : '')

        if (!base) {
          return null
        }

        const token = env('SWIRLS_APP_TOKEN') ?? env('SWIRLS_API_KEY')

        if (!token) {
          return null
        }

        const request = HttpClientRequest.get(`${trimUrl(base)}${path}`).pipe(
          HttpClientRequest.setHeaders({
            accept: 'application/json',
            authorization: `Bearer ${token}`,
          }),
        )

        return yield* http.execute(request).pipe(
          Effect.flatMap((res) =>
            Effect.map(res.text, (text) => ({
              status: res.status,
              ok: res.status >= 200 && res.status < 300,
              text,
            })),
          ),
          Effect.mapError(
            (cause) => new AuthError({ message: messageOf(cause), kind: 'unavailable' }),
          ),
          withPolicy(
            { ...policies.authUsers, service: 'Swirls Auth' },
            (error) => error.kind === 'unavailable',
          ),
        )
      })

      return Auth.of({
        getUser: Effect.fn('SwirlsAuth.getUser')(function* (id) {
          const cached = knownUsers.get(id)

          if (cached) {
            return cached
          }

          const remote = yield* fetchDirectory(`/${encodeURIComponent(id)}`)

          if (remote?.ok) {
            const parsed = directoryUserSchema.safeParse(parseJson(remote.text))

            if (parsed.success) {
              const verifiedEmail =
                parsed.data.email && parsed.data.emailVerified !== false ? parsed.data.email : null

              const found: AuthUser = {
                id: parsed.data.id,
                name: parsed.data.name ?? null,
                email: verifiedEmail,
                accounts: [],
              }

              if (verifiedEmail) {
                knownUsers.set(found.id, found)
              }

              return found
            }
          }

          return yield* new AuthError({ message: "That person doesn't exist", kind: 'answer' })
        }),

        listUsers: Effect.gen(function* () {
          const remote = yield* fetchDirectory('').pipe(Effect.orElseSucceed(() => null))
          const merged = new Map(knownUsers)

          if (remote?.ok) {
            const parsed = directoryListSchema.safeParse(parseJson(remote.text))
            const list = parsed.success ? (parsed.data.users ?? parsed.data.items ?? []) : []

            for (const item of list) {
              const verifiedEmail = item.email && item.emailVerified !== false ? item.email : null

              merged.set(item.id, {
                id: item.id,
                name: item.name ?? null,
                email: verifiedEmail,
                accounts: [],
              })
            }
          }

          return [...merged.values()]
        }).pipe(Effect.withSpan('SwirlsAuth.listUsers')),

        accountToken: () => Effect.succeed(null),
      })
    }),
  )

  const tokensLayer = Layer.succeed(
    Tokens,
    Tokens.of({
      verify: (token, { authorizedParties }) =>
        Effect.tryPromise({
          try: async () => {
            const settings = readSettings()

            if (!settings.issuer) {
              return null
            }

            // Reject malformed tokens before touching the keyring.
            const kid = kidOf(token)

            if (kid === null && token.split('.').length !== 3) {
              return null
            }

            const claims = await verifyJwt(token, keyringFor(settings.issuer), {
              issuer: settings.issuer,
              authorizedParties,
            })

            if (!claims) {
              return null
            }

            if (claims.email && claims.email_verified) {
              rememberUser({
                id: claims.sub,
                email: claims.email,
                name: nameOfClaims(claims),
              })
            }

            return claims.sub
          },
          catch: (cause) => new AuthError({ message: messageOf(cause), kind: 'unavailable' }),
        }).pipe(
          Effect.catch((error) =>
            Effect.as(
              Effect.logError(`[auth] Swirls could not verify a token: ${error.message}`),
              null,
            ),
          ),
          Effect.withSpan('SwirlsAuth.verifyToken'),
        ),
    }),
  )

  return {
    id: 'swirls',
    label: 'Swirls',
    requires: defaultRequirements(),
    features: [
      {
        name: 'Swirls Fabric SSO',
        vars: ['SWIRLS_AUTH_ISSUER', 'SWIRLS_AUTH_CLIENT_ID', 'SWIRLS_AUTH_CLIENT_SECRET'],
      },
    ],
    layer: directoryLayer,
    tokens: tokensLayer,

    session: async (request) => {
      const settings = readSettings()

      if (!settings.cookieSecret) {
        return null
      }

      const rawCookie = readCookie(request.headers, SESSION_COOKIE)

      if (!rawCookie) {
        return null
      }

      const opened = openCookie(rawCookie, settings.cookieSecret, 'session')

      if (!opened) {
        return null
      }

      const parsed = sessionPayloadSchema.safeParse(parseJson(opened))

      if (!parsed.success || parsed.data.expiresAt <= Date.now()) {
        return null
      }

      let current = parsed.data

      rememberUser({
        id: current.userId,
        email: current.email,
        name: current.name,
      })

      return {
        userId: current.userId,
        email: current.email,
        name: current.name,
        getToken: async (_asked) => {
          if (
            current.tokenExpiresAt &&
            current.tokenExpiresAt - REFRESH_SKEW_MS <= Date.now() &&
            settings.issuer &&
            settings.clientId &&
            settings.clientSecret
          ) {
            const refreshed = await refreshAccessToken(
              current,
              settings.issuer,
              settings.clientId,
              settings.clientSecret,
            )

            if (refreshed) {
              current = refreshed
            }
          }

          return current.accessToken ?? current.idToken ?? null
        },
      }
    },

    handle: async (request) => {
      const url = new URL(request.url)
      const path = url.pathname.startsWith(`${API}/`) ? url.pathname.slice(API.length) : ''
      const settings = readSettings()

      if (request.method === 'GET' && path === '/methods') {
        return Response.json(
          { provider: 'swirls', issuer: settings.issuer || null },
          { headers: { 'Cache-Control': 'no-store' } },
        )
      }

      if (request.method === 'GET' && (path === '/sign-in' || path === '/login')) {
        if (!settings.issuer || !settings.clientId || !settings.cookieSecret) {
          return Response.json({ error: 'Swirls SSO is not configured' }, { status: 503 })
        }

        const doc = await discover(settings.issuer)
        const pkce = createPkce()
        const state = randomBytes(16).toString('base64url')
        const nonce = randomBytes(16).toString('base64url')
        const returnTo = safeReturnTo(url.searchParams.get('returnTo'))
        const redirectUri = `${settings.origin}${API}/callback`

        const tx = sealCookie(
          JSON.stringify({
            state,
            nonce,
            codeVerifier: pkce.verifier,
            returnTo,
            expiresAt: Date.now() + TX_TTL_SECONDS * 1000,
          }),
          settings.cookieSecret,
          'tx',
        )

        const authUrl = new URL(doc.authorization_endpoint)
        authUrl.searchParams.set('response_type', 'code')
        authUrl.searchParams.set('client_id', settings.clientId)
        authUrl.searchParams.set('redirect_uri', redirectUri)
        authUrl.searchParams.set('scope', scopes.join(' '))
        authUrl.searchParams.set('state', state)
        authUrl.searchParams.set('nonce', nonce)
        authUrl.searchParams.set('code_challenge', pkce.challenge)
        authUrl.searchParams.set('code_challenge_method', 'S256')

        return new Response(null, {
          status: 302,
          headers: {
            location: authUrl.toString(),
            'cache-control': 'no-store',
            'set-cookie': serializeCookie(TX_COOKIE, tx, {
              maxAge: TX_TTL_SECONDS,
              secure: settings.secure,
            }),
          },
        })
      }

      if (request.method === 'GET' && path === '/callback') {
        if (
          !settings.issuer ||
          !settings.clientId ||
          !settings.clientSecret ||
          !settings.cookieSecret
        ) {
          return Response.json({ error: 'Swirls SSO is not configured' }, { status: 503 })
        }

        const code = url.searchParams.get('code')
        const state = url.searchParams.get('state')
        const txRaw = readCookie(request.headers, TX_COOKIE)
        const txOpened = txRaw ? openCookie(txRaw, settings.cookieSecret, 'tx') : null
        const txParsed = txOpened ? txPayloadSchema.safeParse(parseJson(txOpened)) : null

        const clearTxCookie = serializeCookie(TX_COOKIE, '', {
          maxAge: 0,
          secure: settings.secure,
        })

        if (
          !code ||
          !state ||
          !txParsed?.success ||
          txParsed.data.expiresAt <= Date.now() ||
          !timingSafeMatch(state, txParsed.data.state)
        ) {
          return Response.json(
            { error: 'Invalid or expired sign-in state' },
            { status: 400, headers: { 'set-cookie': clearTxCookie, 'cache-control': 'no-store' } },
          )
        }

        const doc = await discover(settings.issuer)
        const redirectUri = `${settings.origin}${API}/callback`

        const tokenRes = await doFetch(doc.token_endpoint, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri,
            client_id: settings.clientId,
            client_secret: settings.clientSecret,
            code_verifier: txParsed.data.codeVerifier,
          }).toString(),
        }).catch(() => null)

        if (!tokenRes?.ok) {
          return Response.json(
            { error: 'Could not complete sign-in with Swirls' },
            { status: 502, headers: { 'set-cookie': clearTxCookie, 'cache-control': 'no-store' } },
          )
        }

        const tokens = tokenEndpointSchema.safeParse(parseJson(await tokenRes.text()))

        if (!tokens.success || !tokens.data.id_token) {
          return Response.json(
            { error: 'Swirls did not return an identity token' },
            { status: 502, headers: { 'set-cookie': clearTxCookie, 'cache-control': 'no-store' } },
          )
        }

        const claims = await verifyJwt(tokens.data.id_token, keyringFor(settings.issuer), {
          issuer: settings.issuer,
          audience: settings.clientId,
          nonce: txParsed.data.nonce,
        })

        if (!claims) {
          return Response.json(
            { error: 'Swirls identity token failed verification' },
            { status: 401, headers: { 'set-cookie': clearTxCookie, 'cache-control': 'no-store' } },
          )
        }

        let email = claims.email ?? null
        let emailVerified = claims.email_verified === true
        let name = nameOfClaims(claims)

        // Fall back to userinfo only when the ID token omitted email claims.
        if (!email && tokens.data.access_token && doc.userinfo_endpoint) {
          const infoRes = await doFetch(doc.userinfo_endpoint, {
            headers: {
              accept: 'application/json',
              authorization: `Bearer ${tokens.data.access_token}`,
            },
          }).catch(() => null)

          if (infoRes?.ok) {
            const info = userinfoSchema.safeParse(parseJson(await infoRes.text()))

            if (info.success && info.data.sub === claims.sub) {
              email = info.data.email ?? email
              emailVerified = info.data.email_verified === true
              name = info.data.name?.trim() || name
            }
          }
        }

        const admitted = admit({ email, emailVerified })

        if (!admitted.ok) {
          return Response.json(
            { error: admitted.reason, message: admitted.message },
            { status: 403, headers: { 'set-cookie': clearTxCookie, 'cache-control': 'no-store' } },
          )
        }

        // email is guaranteed non-null after admit() succeeds.
        const verifiedEmail = email ?? ''
        const nowMs = Date.now()

        const sessionPayload: SessionPayload = {
          userId: claims.sub,
          email: verifiedEmail,
          name,
          accessToken: tokens.data.access_token ?? null,
          idToken: tokens.data.id_token,
          refreshToken: tokens.data.refresh_token ?? null,
          tokenExpiresAt: tokens.data.expires_in ? nowMs + tokens.data.expires_in * 1000 : null,
          expiresAt: nowMs + sessionMaxAge * 1000,
        }

        rememberUser({ id: claims.sub, email: verifiedEmail, name })

        const sealedSession = sealCookie(
          JSON.stringify(sessionPayload),
          settings.cookieSecret,
          'session',
        )

        const headers = new Headers({
          location: `${settings.origin}${txParsed.data.returnTo}`,
          'cache-control': 'no-store',
        })

        headers.append('set-cookie', clearTxCookie)

        headers.append(
          'set-cookie',
          serializeCookie(SESSION_COOKIE, sealedSession, {
            maxAge: sessionMaxAge,
            secure: settings.secure,
          }),
        )

        return new Response(null, { status: 302, headers })
      }

      if (request.method === 'POST' && path === '/sign-out') {
        const clearSession = serializeCookie(SESSION_COOKIE, '', {
          maxAge: 0,
          secure: settings.secure,
        })

        return Response.json(
          { ok: true },
          {
            headers: {
              'set-cookie': clearSession,
              'cache-control': 'no-store',
            },
          },
        )
      }

      return new Response('Not found', { status: 404 })
    },
  }
}

export { createPkce, jwksKeyring, kidOf, openCookie, sealCookie, verifyJwt }
