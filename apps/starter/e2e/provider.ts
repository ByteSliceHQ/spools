#!/usr/bin/env bun
/**
 * A stand-in OAuth provider for the browser tests (e2e/playwright.config.ts
 * starts it beside the app): "Acme", a service the e2e app's providers
 * connect to (e2e/extensions.ts). It does what a real provider does, so the
 * app's own connect and callback routes are driven over HTTP, by a browser:
 *
 *   GET  /oauth/authorize      the consent screen: which account, then Allow or Deny
 *   POST /oauth/consent        sends the browser back with a code and the `state` it came with
 *   POST /oauth/token          trades a code (checking the client and the PKCE verifier) or a refresh token
 *   GET  /api/me               the account a token was issued for
 *   GET  /api/companies/<id>   that account, only for a token issued for it
 *   POST /oauth/revoke         ends a token
 *
 * The callback also names the account in its address (`companyId`), as some
 * providers do. That copy passes through the browser, so a test can change it.
 * What the token was issued for is kept here, where a browser can't reach.
 *
 * Everything is in this process's memory. It listens on localhost only.
 *
 *   PORT                      where it listens
 *   E2E_OAUTH_CLIENT_ID       the client it knows, and
 *   E2E_OAUTH_CLIENT_SECRET   its secret
 */
import { createHash, randomUUID } from 'node:crypto'

const port = Number(process.env['PORT'] || 4313)
const clientId = process.env['E2E_OAUTH_CLIENT_ID'] || 'e2e-client'
const clientSecret = process.env['E2E_OAUTH_CLIENT_SECRET'] || 'e2e-secret'

type Grant = { account: string; challenge: string; redirectUri: string }

/** Codes not yet traded, and the account each token was issued for. */
const codes = new Map<string, Grant>()
const accessTokens = new Map<string, string>()
const refreshTokens = new Map<string, string>()

/** What the provider answers with: a few named values. */
type Answer = Record<string, string | number>

const json = (body: Answer, status = 200) => Response.json(body, { status })

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const hidden = (name: string, value: string) =>
  `<input type="hidden" name="${name}" value="${escape(value)}">`

/** The consent screen. A real one knows the account from who is signed in to the provider; here it is typed. */
function consent(query: URLSearchParams) {
  if (query.get('client_id') !== clientId || query.get('response_type') !== 'code') {
    return new Response('Unknown client', { status: 400 })
  }

  return new Response(
    `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Acme: allow access</title></head>
  <body>
    <h1>Allow the CRM to use Acme?</h1>
    <form method="post" action="/oauth/consent">
      ${['state', 'redirect_uri', 'code_challenge'].map((name) => hidden(name, query.get(name) ?? '')).join('\n      ')}
      <label>Account <input name="account" required></label>
      <button name="decision" value="allow">Allow</button>
      <button name="decision" value="deny" formnovalidate>Deny</button>
    </form>
  </body>
</html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  )
}

async function decide(request: Request) {
  const form = new URLSearchParams(await request.text())
  const back = new URL(form.get('redirect_uri') ?? '')
  back.searchParams.set('state', form.get('state') ?? '')

  if (form.get('decision') === 'allow') {
    const account = form.get('account') ?? ''
    const code = randomUUID()

    codes.set(code, {
      account,
      challenge: form.get('code_challenge') ?? '',
      redirectUri: form.get('redirect_uri') ?? '',
    })

    back.searchParams.set('code', code)
    back.searchParams.set('companyId', account)
  } else {
    back.searchParams.set('error', 'access_denied')
  }

  return new Response(null, { status: 303, headers: { location: back.toString() } })
}

/** New tokens for an account. */
function issue(account: string) {
  const accessToken = `access-${randomUUID()}`
  const refreshToken = `refresh-${randomUUID()}`
  accessTokens.set(accessToken, account)
  refreshTokens.set(refreshToken, account)

  return json({
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: 3600,
    scope: 'invoices.write',
  })
}

async function token(request: Request) {
  const form = new URLSearchParams(await request.text())

  if (form.get('client_id') !== clientId || form.get('client_secret') !== clientSecret) {
    return json({ error: 'invalid_client' }, 401)
  }

  if (form.get('grant_type') === 'refresh_token') {
    const account = refreshTokens.get(form.get('refresh_token') ?? '')
    return account === undefined ? json({ error: 'invalid_grant' }, 400) : issue(account)
  }

  const code = form.get('code') ?? ''
  const grant = codes.get(code)
  // A code is traded once, whatever comes of it.
  codes.delete(code)

  const challenge = createHash('sha256')
    .update(form.get('code_verifier') ?? '')
    .digest('base64url')

  if (!grant || grant.challenge !== challenge || grant.redirectUri !== form.get('redirect_uri')) {
    return json({ error: 'invalid_grant' }, 400)
  }

  return issue(grant.account)
}

/** The account the request's bearer token was issued for. */
const accountOf = (request: Request) =>
  accessTokens.get((request.headers.get('authorization') ?? '').replace(/^Bearer /, ''))

async function revoke(request: Request) {
  const ended = new URLSearchParams(await request.text()).get('token') ?? ''
  const account = refreshTokens.get(ended) ?? accessTokens.get(ended)
  refreshTokens.delete(ended)

  // As many providers do: ending one token ends every token the account gave this client.
  for (const [issued, owner] of accessTokens) {
    if (owner === account) {
      accessTokens.delete(issued)
    }
  }

  return json({})
}

const server = Bun.serve({
  port,
  hostname: 'localhost',
  async fetch(request) {
    const url = new URL(request.url)
    const route = `${request.method} ${url.pathname}`

    if (route === 'GET /healthz') {
      return new Response('ok')
    }

    if (route === 'GET /oauth/authorize') {
      return consent(url.searchParams)
    }

    if (route === 'POST /oauth/consent') {
      return decide(request)
    }

    if (route === 'POST /oauth/token') {
      return token(request)
    }

    if (route === 'POST /oauth/revoke') {
      return revoke(request)
    }

    const account = accountOf(request)

    if (route === 'GET /api/me') {
      return account === undefined ? json({ error: 'unauthorized' }, 401) : json({ id: account })
    }

    if (request.method === 'GET' && url.pathname.startsWith('/api/companies/')) {
      const asked = decodeURIComponent(url.pathname.slice('/api/companies/'.length))
      // Only the company the token was issued for: asking for another is how a changed id is caught.
      return account !== undefined && account === asked
        ? json({ id: asked })
        : json({ error: 'forbidden' }, 403)
    }

    return new Response('Not found', { status: 404 })
  },
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void server.stop(true)
    process.exit(0)
  })
}
