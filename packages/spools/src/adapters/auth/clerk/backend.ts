import { createClerkClient } from '@clerk/backend'

import type { AuthAdapter } from '../../../server/runtime/auth'
import { type ClerkOptions, clerkIn, frontEnds, signingKeysOf } from './core'
import { kidOf } from './keyring'

export * from './core'

/**
 * Sign-in with Clerk in a Spool with no web framework (a headless one): the
 * session is read from the request itself with Clerk's backend SDK, so nothing
 * of TanStack Start is loaded. The front end, whatever it is built with, signs
 * people in with Clerk's own kit for it and keeps the session cookie fresh.
 *
 *   CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY   from the Clerk dashboard (API keys)
 *   CLERK_JWT_KEY                             optional: the instance's public key, so its
 *                                             keys are never fetched
 *   APP_URL                                   the site people use the Spool on: only session
 *                                             tokens issued to it count (or `authorizedParties`)
 *
 * A session Clerk would renew by sending the browser away and back (its
 * handshake) counts as nobody here: an API can't redirect, and the front end's
 * Clerk kit renews the cookie before that is needed.
 */
const client = () =>
  createClerkClient({
    secretKey: process.env['CLERK_SECRET_KEY'],
    publishableKey: process.env['CLERK_PUBLISHABLE_KEY'],
    jwtKey: process.env['CLERK_JWT_KEY'],
    apiUrl: process.env['CLERK_API_URL'],
    telemetry: { disabled: process.env['CLERK_TELEMETRY_DISABLED'] === '1' },
  })

const nobody = { userId: null, getToken: () => Promise.resolve(null) }

/** What the adapter takes: Clerk's own options. A production server that names no front end takes no session. */
export type ClerkBackendOptions = ClerkOptions

const SESSION = /^__session(?:_|$)/
/** What Clerk's handshake rides on. An API never completes one, and each would be a call to Clerk. */
const HANDSHAKE = /^__clerk_handshake/

/**
 * The request as Clerk's SDK is to see it: its cookies and nothing that would
 * make the SDK call Clerk. No `Authorization` header, because a bearer token is
 * for the token check (`tokens`), which asks which front end it was issued to.
 * No handshake, in the address or the cookies. `tokens` are the session tokens
 * it carries.
 */
const cookiesOnly = (request: Request) => {
  const url = new URL(request.url)
  const headers = new Headers(request.headers)

  for (const name of [...url.searchParams.keys()].filter((key) => HANDSHAKE.test(key))) {
    url.searchParams.delete(name)
  }

  const cookies = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie !== '' && !HANDSHAKE.test(cookie))

  headers.delete('authorization')
  headers.set('cookie', cookies.join('; '))

  const tokens = cookies
    .filter((cookie) => SESSION.test(cookie.split('=', 1)[0] ?? ''))
    .map((cookie) => cookie.slice(cookie.indexOf('=') + 1))

  return { asked: new Request(url, { method: request.method, headers }), tokens }
}

/** Sign-in with Clerk, read from each request by Clerk's backend SDK. */
export const clerk = (options: ClerkBackendOptions = {}): AuthAdapter => {
  const signingKeys = signingKeysOf(client)

  return clerkIn(
    {
      client,
      signingKeys,
      session: async (request) => {
        const { asked, tokens } = cookiesOnly(request)
        const [token] = tokens

        // No session cookie is nobody, without asking anything.
        if (token === undefined) {
          return nobody
        }

        const parties = frontEnds(options)

        if (parties.length === 0 && process.env['NODE_ENV'] === 'production') {
          return nobody
        }

        // Checked offline, against the instance's public key or the one key the token names, which
        // the keyring fetches at most once a minute whatever is sent. A key the instance doesn't
        // have is nobody: a made-up cookie never makes this server call Clerk.
        const set = process.env['CLERK_JWT_KEY']
        const kid = set ? null : kidOf(token)
        const jwtKey = set ?? (kid === null ? null : await signingKeys.keyFor(kid))

        if (!jwtKey) {
          return nobody
        }

        const state = await client().authenticateRequest(asked, {
          acceptsToken: 'session_token',
          jwtKey,
          authorizedParties: parties.length > 0 ? parties : undefined,
        })

        if (!state.isAuthenticated) {
          return nobody
        }

        const { userId, orgId, getToken } = state.toAuth()
        return { userId, orgId, getToken: (template) => getToken(template) }
      },
    },
    options,
  )
}
