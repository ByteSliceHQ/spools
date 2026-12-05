import { Effect, Layer } from 'effect'

import type { ScopeGrant, ScopeInfo } from '../../../core/scopes'
import { Auth, type AuthAdapter, type AuthUser } from '../../../server/runtime/auth'
import { AuthError } from '../../../server/runtime/errors'
import { Tokens } from '../../../server/runtime/tokens'
import { Scopes } from '../../../server/scopes'
import { spool } from '../../../server/spool'

/**
 * Sign-in for development, tests and demos: no accounts, no passwords, no
 * outside service. Every request is signed in as one person, whose address is
 * `DEV_AUTH_EMAIL`, or else the first the config's access list lets in. The
 * access list still decides whether they may use the Spool, so it can be tried
 * out too.
 *
 *   DEV_AUTH_EMAIL        who everyone is
 *   DEV_AUTH_SIGNED_OUT   "1" to see the app as a signed-out visitor
 *
 * For a Spool with record scopes, `scopes` says who holds what, by email
 * address, and names the scopes there are:
 *
 *   devAuth({
 *     scopes: {
 *       list: [{ key: 'north', label: 'North' }, { key: 'south', label: 'South' }],
 *       grants: { 'dev@example.com': [{ scope: 'north', role: 'member' }] },
 *     },
 *   })
 *
 * It refuses to run with NODE_ENV=production: anyone who could reach the app
 * would be let in.
 */

/** The teammates the directory lists besides whoever is signed in. */
export type DevPerson = { id: string; name: string; email: string }

const ME = 'user_dev'

const toAuthUser = (p: DevPerson): AuthUser => ({
  id: p.id,
  name: p.name,
  email: p.email,
  // Signed in with Google, without the mail scopes: the mailbox panel shows what is missing
  // and the sync leaves the account alone, so nothing here ever calls Google.
  accounts: [{ provider: 'google', email: p.email, scopes: ['email', 'profile', 'openid'] }],
})

// Read by a name only known when it runs, so the bundler can't replace it with the build-time value.
const env = (name: string): string | undefined => process.env[name]

/** Someone the access list lets in. */
function allowed(): string {
  const { allowedEmails, allowedDomains } = spool().config.access
  return allowedEmails[0] ?? `dev@${allowedDomains[0] ?? 'example.com'}`
}

const me = (): AuthUser =>
  toAuthUser({ id: ME, name: 'Dev User', email: env('DEV_AUTH_EMAIL') || allowed() })

/**
 * Someone who is not a teammate, for trying an app's own endpoint for outside
 * callers in development (`verifyToken`, docs/extending.md): the directory
 * knows them (they are never on the team list), and `token` is what the app's
 * front end sends as `Authorization: Bearer <token>`. Origins are not checked here.
 */
export type DevOutsider = DevPerson & { token: string }

/** Who holds which record scope in development, by email address, and the scopes there are. */
export type DevScopes = {
  list?: ScopeInfo[]
  grants: Readonly<Record<string, readonly ScopeGrant[]>>
}

/** Everyone is signed in as one person. Development only. */
export function devAuth(
  options: { teammates?: DevPerson[]; scopes?: DevScopes; outsiders?: DevOutsider[] } = {},
): AuthAdapter {
  if (env('NODE_ENV') === 'production') {
    throw new Error(
      'The development sign-in lets everyone in, so it does not run in production. ' +
        'Use a real auth adapter, or run this build without NODE_ENV=production.',
    )
  }

  console.warn(
    '[auth] The development sign-in is on: everyone who can reach this server is let in.',
  )

  const everyone = () => [me(), ...(options.teammates ?? []).map(toAuthUser)]
  const outsiders = (options.outsiders ?? []).map(toAuthUser)
  const { scopes } = options

  /** What each person holds, by their id: the directory is read each time, as `DEV_AUTH_EMAIL` may change. */
  const held = () =>
    Object.fromEntries(
      everyone().flatMap((person) => {
        const email = person.email?.toLowerCase() ?? ''

        const entry = Object.entries(scopes?.grants ?? {}).find(
          ([who]) => who.toLowerCase() === email,
        )

        return entry ? [[person.id, entry[1]] as const] : []
      }),
    )

  return {
    id: 'dev',
    label: 'The development sign-in',
    session: async () =>
      env('DEV_AUTH_SIGNED_OUT') === '1' ? null : { userId: ME, getToken: async () => null },
    layer: Layer.succeed(
      Auth,
      Auth.of({
        getUser: (id) => {
          const found = [...everyone(), ...outsiders].find((u) => u.id === id)
          return found
            ? Effect.succeed(found)
            : Effect.fail(new AuthError({ message: "That person doesn't exist", kind: 'answer' }))
        },
        listUsers: Effect.sync(everyone),
        accountToken: () => Effect.succeed(null),
      }),
    ),
    scopes: scopes && Scopes.layerTest(held, scopes.list ?? []),
    // The tokens of `outsiders`, and nothing else.
    tokens: Tokens.layerTest(
      Object.fromEntries((options.outsiders ?? []).map((person) => [person.token, person.id])),
    ),
  }
}
