import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { createHash, generateKeyPairSync, type KeyObject, sign } from 'node:crypto'

import { Effect, Layer } from 'effect'

import {
  admit,
  createPkce,
  jwksKeyring,
  openCookie,
  sealCookie,
  swirlsAuth,
  verifyJwt,
} from '../../src/adapters/auth/swirls/server'
import { Auth } from '../../src/server/runtime/auth'
import { httpLayer } from '../../src/server/runtime/http'
import { Tokens } from '../../src/server/runtime/tokens'
import { spoolConfig } from '../../src/server/spool'
import { makeStore, Store } from '../../src/server/store/store'
import { testRuntime } from '../../src/testing/run'

const { allowedEmails, allowedDomains } = spoolConfig().access

const allowedEmail =
  allowedEmails[0] ?? (allowedDomains[0] ? `ana@${allowedDomains[0]}` : 'ana@example.com')

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })

const rsaJwk = {
  ...rsa.publicKey.export({ format: 'jwk' }),
  kid: 'rsa_1',
  use: 'sig',
  alg: 'RS256',
}

const ecJwk = { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec_1', use: 'sig', alg: 'ES256' }

const signJwt = (
  payload: Record<string, unknown>,
  options: { alg: 'RS256' | 'ES256'; kid: string; key: KeyObject },
) => {
  const header = Buffer.from(
    JSON.stringify({ alg: options.alg, kid: options.kid, typ: 'JWT' }),
  ).toString('base64url')

  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const input = Buffer.from(`${header}.${body}`, 'utf8')

  const sig =
    options.alg === 'ES256'
      ? sign('sha256', input, { key: options.key, dsaEncoding: 'ieee-p1363' })
      : sign('sha256', input, options.key)

  return `${header}.${body}.${sig.toString('base64url')}`
}

let jwksCalls = 0
let lastTokenRequest: URLSearchParams | null = null
let nextIdTokenClaims: Record<string, unknown> = {}

let issuer = ''

const handleOidcRequest = async (request: Request): Promise<Response> => {
  const url = new URL(request.url)

  if (url.pathname === '/.well-known/openid-configuration') {
    return Response.json({
      issuer,
      authorization_endpoint: `${issuer}/oauth2/authorize`,
      token_endpoint: `${issuer}/oauth2/token`,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      userinfo_endpoint: `${issuer}/oauth2/userinfo`,
    })
  }

  if (url.pathname === '/.well-known/jwks.json') {
    jwksCalls += 1
    return Response.json({ keys: [rsaJwk, ecJwk] })
  }

  if (request.method === 'POST' && url.pathname === '/oauth2/token') {
    const form = new URLSearchParams(await request.text())
    lastTokenRequest = form

    const now = Math.floor(Date.now() / 1000)

    const idToken = signJwt(
      {
        iss: issuer,
        sub: 'usr_swirls_1',
        aud: 'client_123',
        exp: now + 3600,
        iat: now,
        email: allowedEmail,
        email_verified: true,
        name: 'Ana Ortiz',
        ...nextIdTokenClaims,
      },
      { alg: 'RS256', kid: 'rsa_1', key: rsa.privateKey },
    )

    return Response.json({
      access_token: 'swirls_user_access_tok_1',
      id_token: idToken,
      refresh_token: 'swirls_refresh_1',
      expires_in: 900,
    })
  }

  return new Response('not found', { status: 404 })
}

const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: handleOidcRequest,
})

issuer = `http://127.0.0.1:${server.port}`

afterAll(async () => {
  await server.stop(true)
})

beforeEach(() => {
  jwksCalls = 0
  lastTokenRequest = null
  nextIdTokenClaims = {}
})

const extractCookie = (response: Response, name: string): string => {
  const cookies = response.headers.getSetCookie()
  const found = cookies.find((c) => c.startsWith(`${name}=`))
  expect(found).toBeDefined()
  return found!.split(';')[0] ?? ''
}

describe('OIDC / JWKS / Cookie primitives', () => {
  test('verifies RS256 and ES256 tokens offline and bounds JWKS refreshes on unknown kids', async () => {
    let fetches = 0

    const ring = jwksKeyring(
      async () => {
        fetches += 1
        return [rsaJwk, ecJwk]
      },
      { refreshMs: 60_000 },
    )

    const now = Math.floor(Date.now() / 1000)

    const rsaTok = signJwt(
      { iss: issuer, sub: 'u1', aud: 'client_1', exp: now + 600, nonce: 'n1' },
      { alg: 'RS256', kid: 'rsa_1', key: rsa.privateKey },
    )

    const ecTok = signJwt(
      { iss: issuer, sub: 'u2', aud: 'client_1', azp: 'https://crm.example.com', exp: now + 600 },
      { alg: 'ES256', kid: 'ec_1', key: ec.privateKey },
    )

    expect(
      await verifyJwt(rsaTok, ring, { issuer, audience: 'client_1', nonce: 'n1' }),
    ).toMatchObject({ sub: 'u1' })

    expect(
      await verifyJwt(ecTok, ring, {
        issuer,
        authorizedParties: ['https://crm.example.com'],
      }),
    ).toMatchObject({ sub: 'u2' })

    // Wrong nonce, wrong issuer, expired, tampered signature, unknown kid
    expect(await verifyJwt(rsaTok, ring, { issuer, audience: 'client_1', nonce: 'bad' })).toBeNull()

    expect(
      await verifyJwt(rsaTok, ring, { issuer: 'https://other.invalid', audience: 'client_1' }),
    ).toBeNull()

    const expired = signJwt(
      { iss: issuer, sub: 'u1', aud: 'client_1', exp: now - 120 },
      { alg: 'RS256', kid: 'rsa_1', key: rsa.privateKey },
    )

    expect(await verifyJwt(expired, ring, { issuer, audience: 'client_1' })).toBeNull()

    const forged = signJwt(
      { iss: issuer, sub: 'u1', aud: 'client_1', exp: now + 600 },
      { alg: 'RS256', kid: 'unknown_kid', key: rsa.privateKey },
    )

    expect(await verifyJwt(forged, ring, { issuer })).toBeNull()
    expect(await verifyJwt(forged, ring, { issuer })).toBeNull()
    // Unknown kids within refreshMs never trigger additional JWKS fetches.
    expect(fetches).toBe(1)
  })

  test('seals and opens encrypted cookies, rejecting tampered payloads or mismatched purposes', () => {
    const sealed = sealCookie('{"userId":"u1"}', 'super-secret-key', 'session')
    expect(openCookie(sealed, 'super-secret-key', 'session')).toBe('{"userId":"u1"}')
    expect(openCookie(sealed, 'wrong-secret', 'session')).toBeNull()
    expect(openCookie(sealed, 'super-secret-key', 'tx')).toBeNull()
    expect(openCookie(`${sealed}x`, 'super-secret-key', 'session')).toBeNull()
  })

  test('PKCE verifier hashes to S256 challenge', () => {
    const pkce = createPkce()
    const expected = createHash('sha256').update(pkce.verifier).digest('base64url')
    expect(pkce.challenge).toBe(expected)
  })

  test('admit() checks verified email before allowlist', () => {
    expect(admit({ email: allowedEmail, emailVerified: false })).toMatchObject({
      ok: false,
      reason: 'unverified',
    })

    expect(admit({ email: 'stranger@not-allowed.invalid', emailVerified: true })).toMatchObject({
      ok: false,
      reason: 'not_allowed',
    })

    expect(admit({ email: allowedEmail, emailVerified: true })).toEqual({ ok: true })
  })
})

describe('swirlsAuth adapter end-to-end flow', () => {
  const makeAdapter = () =>
    swirlsAuth({
      issuer,
      clientId: 'client_123',
      clientSecret: 'secret_abc_1234567890',
      appUrl: 'https://crm.acme.com',
    })

  test('completes PKCE authorization code sign-in, sets session cookie, returns user token, and signs out', async () => {
    const auth = makeAdapter()
    expect(auth.id).toBe('swirls')

    // 1. Start sign-in (with open-redirect attempt sanitized to /)
    const signInRes = await auth.handle!(
      new Request('https://crm.acme.com/api/auth/sign-in?returnTo=//evil.example'),
    )

    expect(signInRes.status).toBe(302)
    const redirect = new URL(signInRes.headers.get('location')!)
    expect(redirect.origin).toBe(issuer)
    expect(redirect.searchParams.get('code_challenge_method')).toBe('S256')
    const state = redirect.searchParams.get('state')!
    const nonce = redirect.searchParams.get('nonce')!
    const challenge = redirect.searchParams.get('code_challenge')!
    const txCookie = extractCookie(signInRes, 'spools_swirls_oidc_tx')

    // 2. Callback with matching state & nonce
    nextIdTokenClaims = { nonce }

    const callbackRes = await auth.handle!(
      new Request(`https://crm.acme.com/api/auth/callback?code=auth_code_1&state=${state}`, {
        headers: { cookie: txCookie },
      }),
    )

    expect(callbackRes.status).toBe(302)
    // Open redirect was sanitized to /
    expect(callbackRes.headers.get('location')).toBe('https://crm.acme.com/')

    // Verify PKCE code_verifier sent to token endpoint matches S256 challenge
    const sentVerifier = lastTokenRequest?.get('code_verifier') ?? ''
    expect(createHash('sha256').update(sentVerifier).digest('base64url')).toBe(challenge)

    // 3. Session reads encrypted cookie and returns signed-in user's Swirls token
    const sessionCookie = extractCookie(callbackRes, 'spools_swirls_session')

    const session = await auth.session(
      new Request('https://crm.acme.com/api/v1/records.list', {
        headers: { cookie: sessionCookie },
      }),
    )

    expect(session).not.toBeNull()
    expect(session?.userId).toBe('usr_swirls_1')
    expect(session?.email).toBe(allowedEmail)
    expect(session?.name).toBe('Ana Ortiz')
    expect(await session?.getToken({ template: 'swirls' })).toBe('swirls_user_access_tok_1')

    // 4. Directory layer knows the verified user
    const untouched = Effect.die('no db')

    const noStore = makeStore({
      find: () => untouched,
      count: () => untouched,
      countValues: () => untouched,
      insert: () => untouched,
      update: () => untouched,
      remove: () => untouched,
      refreshDates: () => untouched,
      lock: () => untouched,
      transaction: () => untouched,
      ping: untouched,
    })

    const rt = testRuntime(
      auth.layer.pipe(Layer.provide(httpLayer()), Layer.provide(Layer.succeed(Store, noStore))),
    )

    const user = await rt.runPromise(Auth.use((a) => a.getUser('usr_swirls_1')))

    expect(user).toEqual({
      id: 'usr_swirls_1',
      email: allowedEmail,
      name: 'Ana Ortiz',
      accounts: [],
    })

    expect(await rt.runPromise(Auth.use((a) => a.listUsers))).toHaveLength(1)
    await rt.dispose()

    // 5. Sign out clears session cookie
    const signOutRes = await auth.handle!(
      new Request('https://crm.acme.com/api/auth/sign-out', { method: 'POST' }),
    )

    expect(signOutRes.status).toBe(200)
    expect(signOutRes.headers.get('set-cookie')).toContain('Max-Age=0')
  })

  test('refuses callback when user email is not on the access list or state is mismatched', async () => {
    const auth = makeAdapter()
    const signInRes = await auth.handle!(new Request('https://crm.acme.com/api/auth/sign-in'))
    const redirect = new URL(signInRes.headers.get('location')!)
    const state = redirect.searchParams.get('state')!
    const nonce = redirect.searchParams.get('nonce')!
    const txCookie = extractCookie(signInRes, 'spools_swirls_oidc_tx')

    // Mismatched state -> 400
    const badState = await auth.handle!(
      new Request('https://crm.acme.com/api/auth/callback?code=c1&state=wrong', {
        headers: { cookie: txCookie },
      }),
    )

    expect(badState.status).toBe(400)

    // Email not on access list -> 403
    nextIdTokenClaims = { nonce, email: 'outsider@blocked.invalid', email_verified: true }

    const refused = await auth.handle!(
      new Request(`https://crm.acme.com/api/auth/callback?code=c1&state=${state}`, {
        headers: { cookie: txCookie },
      }),
    )

    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: 'not_allowed' })
  })

  test('verifies forwarded Bearer JWTs offline via Tokens layer', async () => {
    const auth = makeAdapter()
    const now = Math.floor(Date.now() / 1000)

    const token = signJwt(
      {
        iss: issuer,
        sub: 'usr_bearer_1',
        azp: 'https://crm.acme.com',
        exp: now + 600,
        email: allowedEmail,
        email_verified: true,
        name: 'Bearer Staff',
      },
      { alg: 'ES256', kid: 'ec_1', key: ec.privateKey },
    )

    const rt = testRuntime(auth.tokens!)

    expect(
      await rt.runPromise(
        Tokens.use((t) => t.verify(token, { authorizedParties: ['https://crm.acme.com'] })),
      ),
    ).toBe('usr_bearer_1')

    expect(
      await rt.runPromise(
        Tokens.use((t) => t.verify(token, { authorizedParties: ['https://other.acme.com'] })),
      ),
    ).toBeNull()

    expect(jwksCalls).toBe(1)
    await rt.dispose()
  })
})
