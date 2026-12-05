import { Effect } from 'effect'

import { clientIp } from './client-ip'
import * as config from './runtime/config'
import { Tokens } from './runtime/tokens'

/**
 * Who is calling an app's own endpoint for people outside the team, as small
 * pieces the app puts together itself (docs/extending.md#building-your-own-door):
 * the bearer token a request carries, the address it came from, and the user
 * id a sign-in token was issued to. None of them decides anything: what a
 * caller may do is the app's to say.
 */

/** The bearer token of a request (`Authorization: Bearer <token>`), or null. */
export function bearerToken(headers: Headers): string | null {
  const header = headers.get('authorization')
  const match = header ? /^Bearer +(\S+) *$/i.exec(header) : null
  return match?.[1] ?? null
}

/** The most proxies `TRUST_PROXY` may say: more is a mistake, not a deployment. */
const MOST_HOPS = 10

/**
 * How many proxies `TRUST_PROXY` says are in front of the server: digits only,
 * 1 to 10. Anything else ("1abc", "-1", "1e3", "yes") is 0: no address, so a
 * mistyped value fails closed.
 */
export function trustedHops(raw: string | undefined): number {
  const value = (raw ?? '').trim()

  if (!/^\d{1,2}$/.test(value)) {
    return 0
  }

  const hops = Number(value)
  return hops >= 1 && hops <= MOST_HOPS ? hops : 0
}

/**
 * The address a request came from: from `X-Forwarded-For`, trusting as many
 * proxies as `TRUST_PROXY` says, or null when it can't be known (`TRUST_PROXY`
 * unset or mistyped, or no address on the request). Null is never an address
 * to count by: a limit keyed on one shared value would be one limit for
 * every caller. Skip the address limit (and say so), or refuse.
 */
export const callerAddress = Effect.fn('callers.callerAddress')(function* (headers: Headers) {
  const trusted = trustedHops(yield* config.variable('TRUST_PROXY'))

  if (trusted === 0) {
    return null
  }

  return clientIp(headers.get('x-forwarded-for'), undefined, trusted) ?? null
})

/**
 * Whether this server says it is a developer's or a test's: `NODE_ENV` is
 * `development` or `test`, and Vercel doesn't say it is a deployment.
 * Anything else (production, a staging server, a build with no `NODE_ENV` at
 * all) is taken to be reachable by people.
 */
const isDevelopment = Effect.fn('callers.isDevelopment')(function* () {
  const node = yield* config.variable('NODE_ENV')
  const vercel = yield* config.variable('VERCEL_ENV')
  return (
    (node === 'development' || node === 'test') &&
    (vercel === undefined || vercel === 'development')
  )
})

/**
 * The user id a sign-in token was issued to, by the auth adapter's own check
 * (`Tokens`: locally, against keys it holds, never a network call per token),
 * or null: expired, forged, for another instance, or issued to a front end
 * not among `authorizedParties` (the origins of the front ends whose tokens
 * are taken, a token's `azp`). With none named, only a developer's or a
 * test's server takes a token from any front end; anywhere else every token is
 * null, so a teammate's token from the Spool itself never opens an endpoint
 * meant for another front end. Null too when the adapter can't check tokens.
 */
export const verifyToken = Effect.fn('callers.verifyToken')(function* (
  token: string,
  options: { readonly authorizedParties: readonly string[] },
) {
  const parties = options.authorizedParties
    .map((party) => party.trim().replace(/\/+$/, ''))
    .filter((party) => party.length > 0)

  const tokens = yield* Tokens

  // A provider's token says which front end it was issued to, and production takes none unless
  // the app names whose count. A server's own session token has no such front end to name.
  if (parties.length === 0 && !tokens.own && !(yield* isDevelopment())) {
    return null
  }

  return yield* tokens.verify(token, { authorizedParties: parties })
})
