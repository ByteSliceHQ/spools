import { createPublicKey } from 'node:crypto'

import { auth, clerkClient, clerkMiddleware } from '@clerk/tanstack-react-start/server'
import { Effect, Layer, Option, Predicate, Schema } from 'effect'
import { z } from 'zod'

import { isProvider, PROVIDERS, splitScopes } from '../../../crm/mailbox'
import type { ScopeGrant, ScopeInfo } from '../../../crm/scopes'
import { Roles } from '../../../server/roles'
import type { Env } from '../../../server/runtime/adapter'
import { Auth, type AuthAdapter, type AuthUser } from '../../../server/runtime/auth'
import { AuthError, messageOf } from '../../../server/runtime/errors'
import { policies, withPolicy } from '../../../server/runtime/policies'
import { Tokens } from '../../../server/runtime/tokens'
import { Scopes } from '../../../server/scopes'
import { spool } from '../../../server/spool'
import { keyring, kidOf } from './keyring'

/**
 * Sign-in with Clerk (https://clerk.com). The only server code that uses the
 * Clerk SDK; the browser half is client.tsx.
 *
 *   CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY   from the Clerk dashboard (API keys)
 *
 * Clerk keeps the Google and Microsoft tokens of the accounts people sign in
 * with, so the CRM stores none of its own for them (docs/mailbox.md).
 */

/** The parts of a Clerk user the CRM reads. */
export type ClerkUser = {
  id: string
  firstName: string | null
  lastName: string | null
  primaryEmailAddressId: string | null
  emailAddresses: { id: string; emailAddress: string; verification: { status: string } | null }[]
  externalAccounts?:
    | { provider: string; emailAddress: string; approvedScopes?: string | null }[]
    | null
  /** Set by the business, never the user: read as claims (`claimsFromMetadata`). */
  publicMetadata?: PublicMetadata | undefined
}

/**
 * Whether an address is one of Clerk's test addresses (`ada+clerk_test@acme.com`).
 * With test mode on, which it is in every development instance, Clerk marks one
 * verified for anybody who types the code 424242, and sends no email
 * (https://clerk.com/docs/testing/test-emails-and-phones). So it proves nothing
 * about who holds the address.
 */
export const isTestAddress = (email: string) =>
  email.slice(0, email.lastIndexOf('@')).toLowerCase().includes('+clerk_test')

/**
 * A Clerk user as the CRM reads people. Pure, so it can be tested without Clerk.
 * `testAddresses` says whether one of Clerk's test addresses counts as verified:
 * only on a developer's own machine.
 */
export function toAuthUser(u: ClerkUser, testAddresses = false): AuthUser {
  // Only trust verified addresses: an unverified primary email would let anyone claim an allowed domain.
  const primary = u.emailAddresses.find((e) => e.id === u.primaryEmailAddressId)

  const verified =
    primary?.verification?.status === 'verified' &&
    (testAddresses || !isTestAddress(primary.emailAddress))

  return {
    id: u.id,
    name: [u.firstName, u.lastName].filter(Boolean).join(' ') || null,
    email: primary && verified ? primary.emailAddress : null,
    accounts: (u.externalAccounts ?? []).map((a) => ({
      // Clerk names a sign-in method "oauth_google"; its token API calls it "google".
      provider: a.provider.replace(/^oauth_/, ''),
      email: a.emailAddress,
      scopes: splitScopes(a.approvedScopes),
    })),
    // Public metadata is set by the business (the dashboard, the backend API), never by the user.
    claims: claimsFromMetadata(u.publicMetadata),
  }
}

/** Public metadata as Clerk hands it: an object of anything, or nothing. */
const metadataEntries = z.record(z.string(), z.unknown()).catch({})

/** A user's public metadata as claims: its text values, by key. Anything else there is left out. Pure. */
export function claimsFromMetadata(metadata: PublicMetadata | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(metadataEntries.parse(metadata ?? {})).filter(
      (entry): entry is [string, string] => Predicate.isString(entry[1]),
    ),
  )
}

/** The HTTP status of an error Clerk answered with; anything else (a network failure) has none. */
const ClerkStatus = Schema.Struct({ status: Schema.Finite })

/** The codes of an error Clerk answered with, first one first. */
const ClerkCodes = Schema.Struct({
  errors: Schema.Array(Schema.Struct({ code: Schema.optional(Schema.String) })),
})

const statusOf = (cause: unknown) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(ClerkStatus)(cause))?.status

/** A 4xx (other than 429) is Clerk's answer, not a hiccup: asking again won't change it. */
const transient = (cause: unknown) => {
  const status = statusOf(cause)
  return status === undefined || status === 429 || status >= 500
}

const asAuthError = (cause: unknown) =>
  new AuthError({ message: messageOf(cause), kind: transient(cause) ? 'unavailable' : 'answer' })

/** What Clerk says when it can't hand out a token, in words a teammate can act on. */
export function tokenRefusal(provider: string, cause: unknown): AuthError {
  const code =
    Option.getOrUndefined(Schema.decodeUnknownOption(ClerkCodes)(cause))?.errors[0]?.code ?? ''

  const label = Object.entries(PROVIDERS).find(([id]) => id === provider)?.[1].label ?? provider

  if (code.startsWith('oauth_shared_credentials')) {
    return new AuthError({
      message: `Clerk is using its shared development credentials for ${label}, which can't give the CRM mailbox access. Set up custom credentials for ${label} in Clerk.`,
      kind: 'setup',
    })
  }

  return new AuthError({
    message: `Clerk could not provide a ${label} token${code ? ` (${code})` : ''}. Reconnect the account from your profile.`,
    // A moment's trouble at Clerk is tried again (below); a refusal is this account's.
    kind: transient(cause) ? 'unavailable' : 'account',
  })
}

const call = <A>(
  name: string,
  request: () => Promise<A>,
  refusal: (cause: unknown) => AuthError = asAuthError,
) =>
  Effect.tryPromise({ try: request, catch: refusal }).pipe(
    withPolicy(
      { ...policies.authUsers, service: 'Clerk' },
      (error) => error.kind === 'unavailable',
    ),
    Effect.withSpan(name),
  )

const layer = Layer.sync(Auth, () => {
  // A build is always "production", so a deployment never trusts a test address, whichever keys it has.
  const testAddresses = process.env['NODE_ENV'] !== 'production'
  const read = (user: ClerkUser) => toAuthUser(user, testAddresses)

  return Auth.of({
    getUser: (id) =>
      Effect.map(
        call('Clerk.getUser', () => clerkClient().users.getUser(id)),
        read,
      ),
    listUsers: call('Clerk.listUsers', async () => {
      const { data } = await clerkClient().users.getUserList({ limit: 200, orderBy: '+created_at' })
      return data.map(read)
    }),
    accountToken: (userId, provider) =>
      // The CRM only reads mail from the providers it knows, and those are all Clerk's names too.
      isProvider(provider)
        ? call(
            'Clerk.accountToken',
            async () => {
              const { data } = await clerkClient().users.getUserOauthAccessToken(userId, provider)
              return data[0]?.token || null
            },
            (cause) => tokenRefusal(provider, cause),
          )
        : Effect.fail(
            new AuthError({
              message: `The CRM reads no mail from ${provider} accounts.`,
              kind: 'account',
            }),
          ),
  })
})

const key = (prefix: string) => (value: string) => {
  // The template's placeholder passes a prefix check, but Clerk rejects it on every request with a long stack trace.
  if (value.endsWith('...')) {
    return 'still has the placeholder value from .env.example'
  }

  return value.startsWith(prefix) ? null : `must start with "${prefix}"`
}

/**
 * What to say when a deployment runs on a Clerk development instance. It works,
 * and a staging copy may want it, but such an instance is for testing: its
 * sign-in pages say so, and its test mode is on.
 */
export const developmentInstance = (env: Env): string | null =>
  env['NODE_ENV'] === 'production' && env['CLERK_SECRET_KEY']?.startsWith('sk_test_')
    ? "on a Clerk development instance (CLERK_SECRET_KEY starts with sk_test_). Use the production instance's keys where real people sign in"
    : null

/** The parts of a Clerk organization membership that record scopes read. */
export type ClerkMembership = {
  role: string
  organization: { id: string; slug?: string | null; name: string }
}

/**
 * The scope a Clerk organization is: its id (`org_...`), which is what a
 * record's scope field holds. Never its slug: whoever administers an
 * organization can rename its slug, to one another scope's records carry, and
 * an id is Clerk's own and is never given out twice.
 */
export const organizationScope = (organization: ClerkMembership['organization']): string =>
  organization.id

/**
 * A person's organization memberships as record scopes. The scope is the
 * organization's id and the role is the membership's, without Clerk's `org:`
 * prefix: `org:admin` is the role `admin` in `scopes.roles`. Pure, so it can be
 * tested without Clerk.
 *
 * `everyScope` is the roles that reach every scope (`all` in `scopes.roles`),
 * and the organizations, by id, a membership must be in for one of them to
 * count (`everyScopeFrom`). A person can be made anything in an organization
 * they created themselves, and Clerk's own `org:admin` is held by whoever runs
 * any organization, so such a role held anywhere else gives nothing: not every
 * scope, and not that organization's either. With no organization named, no
 * membership gives a role that reaches every scope.
 *
 * `scopesFrom` is the organizations, by id, that are scopes at all. Anyone can
 * create an organization at Clerk unless that is turned off, and is its admin:
 * a membership in an organization that isn't named gives nothing. With none
 * named, no organization is a scope.
 */
export const toGrants = (
  memberships: readonly ClerkMembership[],
  everyScope: { readonly roles: readonly string[]; readonly from: readonly string[] },
  scopesFrom: readonly string[],
): ScopeGrant[] =>
  memberships.flatMap((m) => {
    const grant = { scope: organizationScope(m.organization), role: m.role.replace(/^org:/, '') }

    return everyScope.roles.includes(grant.role)
      ? everyScope.from.includes(grant.scope)
        ? [grant]
        : []
      : scopesFrom.includes(grant.scope)
        ? [grant]
        : []
  })

/** How many of a list Clerk is asked for at a time: the most it gives. */
const PAGE = 100

/** One page of one of Clerk's lists, and how many the whole list holds. */
type Page<A> = { readonly data: readonly A[]; readonly totalCount: number }

/**
 * Every item of one of Clerk's lists, a page at a time. A person in more
 * organizations than one page holds would otherwise lose the scopes of the
 * rest, and a business with more would be missing them from its switcher.
 * Each page is a call of its own, with its own time limit and retries.
 */
const everyPage = Effect.fn('Clerk.everyPage')(function* <A>(
  name: string,
  page: (paging: { limit: number; offset: number }) => Promise<Page<A>>,
) {
  const all: A[] = []

  for (;;) {
    const { data, totalCount } = yield* call(name, () => page({ limit: PAGE, offset: all.length }))
    all.push(...data)

    if (data.length === 0 || all.length >= totalCount) {
      return all
    }
  }
})

/** The roles of this Spool's config that reach every scope. */
const everyScopeRoles = (): string[] =>
  Object.entries(spool().config.scopes?.roles ?? {})
    .filter(([, role]) => role.all)
    .map(([name]) => name)

/**
 * Who holds which record scope, from Clerk organizations. Which organizations
 * are scopes (`scopesFrom`), and which a role that reaches every scope counts
 * from (`everyScopeFrom`), are carried in the layer they are for.
 */
const organizations = (everyScopeFrom: readonly string[], scopesFrom: readonly string[]) =>
  Layer.succeed(
    Scopes,
    Scopes.of({
      grants: (user) =>
        Effect.map(
          everyPage('Clerk.organizationMemberships', (paging) =>
            clerkClient().users.getOrganizationMembershipList({ userId: user.id, ...paging }),
          ),
          (memberships) =>
            toGrants(memberships, { roles: everyScopeRoles(), from: everyScopeFrom }, scopesFrom),
        ),
      // Only the organizations that are scopes: one a person made for themselves is never listed.
      list: Effect.map(
        everyPage('Clerk.organizations', (paging) =>
          clerkClient().organizations.getOrganizationList(paging),
        ),
        (all) =>
          all
            .filter((o) => scopesFrom.includes(organizationScope(o)))
            .map((o): ScopeInfo => ({ key: organizationScope(o), label: o.name })),
      ),
    }),
  )

export type ClerkOptions = {
  /**
   * `"organizations"`: in a Spool with record scopes, a person holds the scope
   * of each Clerk organization they belong to, with their role in it, and the
   * organization active in their session is the scope they are working in. A
   * scope's key is the organization's id (`org_...`). Only the organizations
   * named in `scopesFrom` are scopes.
   */
  scopes?: 'organizations'
  /**
   * The organizations, by id (`org_...`), that are scopes. A membership in any
   * other gives nothing: unless you have turned it off, anyone can create an
   * organization at Clerk and is its admin. Without it no organization is a
   * scope, and nobody holds one: the server says so when it starts.
   */
  scopesFrom?: string[]
  /**
   * The organizations, by id (`org_...`), in which a role that reaches every
   * scope counts: head office. Without it no membership gives such a role, and
   * nobody reaches every scope: the server says so when it starts. Turn
   * organization creation by users off in Clerk as well.
   */
  everyScopeFrom?: string[]
  /**
   * Where a person's roles (`roles` in crm.config.json) come from at Clerk, in
   * place of the CRM's own Team page:
   *
   * - `"metadata"`: the `roles` in the user's public metadata, a list
   *   (`{ "roles": ["designer", "management"] }`) or one (`{ "role": "designer" }`).
   *   Public metadata is written only with your secret key or in Clerk's
   *   dashboard, never by the person themselves.
   *   The Team page writes it too: an admin ticks a role there, and it is saved
   *   to the person's Clerk account.
   * - `{ organization: "org_..." }`: their role in that organization, by its id,
   *   without Clerk's `org:` prefix. Clerk gives one role in an organization,
   *   so nobody holds two this way. A role in any other organization counts for
   *   nothing: unless you have turned it off, anyone can create one and be its admin.
   *
   * Either way a role counts only when `roles` in the config has it.
   */
  roles?: 'metadata' | { organization: string }
}

/**
 * What to say at start-up when the config has roles that reach every scope and
 * nothing says which organizations they count from: nobody will hold one.
 */
export const everyScopeUnnamed = (
  roles: readonly string[],
  from: readonly string[],
): string | null =>
  roles.length > 0 && from.length === 0
    ? `nobody reaches every scope: the role${roles.length === 1 ? '' : 's'} ${roles.map((r) => `"${r}"`).join(', ')} count${roles.length === 1 ? 's' : ''} from no organization. Name head office's with clerk({ everyScopeFrom: ['org_...'] })`
    : null

/** What to say at start-up when organizations are scopes and none is named: nobody will hold one. */
export const scopesUnnamed = (from: readonly string[]): string | null =>
  from.length === 0
    ? "no organization is a scope, so nobody holds one. Name the ones that are with clerk({ scopesFrom: ['org_...'] })"
    : null

/** A Clerk user's public metadata, as Clerk's own client types it: whatever the business put there. */
type PublicMetadata = Awaited<
  ReturnType<ReturnType<typeof clerkClient>['users']['getUser']>
>['publicMetadata']

/** What `roles: "metadata"` reads from a user's public metadata. Anything else there is ignored. */
const roleMetadata = z.object({
  roles: z.array(z.string()).optional().catch(undefined),
  role: z.string().optional().catch(undefined),
})

/** The roles a user's public metadata names: `roles` (a list), and `role` (one). Pure. */
export function rolesFromMetadata(metadata: PublicMetadata): string[] {
  const { roles = [], role } = roleMetadata.safeParse(metadata).data ?? {}
  return [...new Set([...roles, ...(role ? [role] : [])])]
}

/**
 * A person's role in the one organization that roles come from: Clerk's role
 * key without its `org:` prefix. Memberships anywhere else say nothing. Pure.
 */
export function rolesFromMemberships(
  memberships: readonly ClerkMembership[],
  organization: string,
): string[] {
  return memberships
    .filter((m) => m.organization.id === organization)
    .map((m) => m.role.replace(/^org:/, ''))
}

/**
 * What to write to a user's public metadata so that they hold exactly `wanted`
 * of the roles this CRM has. Roles there that are not this CRM's (another
 * system's) are kept, and a lone `role` is folded into the list. Pure.
 */
export function rolesMetadata(
  metadata: PublicMetadata,
  wanted: readonly string[],
  configured: readonly string[],
) {
  const others = rolesFromMetadata(metadata).filter((role) => !configured.includes(role))
  // `role: null` takes the lone key away: Clerk removes a key it is sent as null.
  return { roles: [...wanted, ...others], role: null }
}

/** Who holds which role, from Clerk: public metadata, or a role in one organization. */
const rolesAtClerk = (from: NonNullable<ClerkOptions['roles']>) =>
  Layer.succeed(
    Roles,
    Roles.of(
      from === 'metadata'
        ? {
            held: (user) =>
              Effect.map(
                call('Clerk.getUser', () => clerkClient().users.getUser(user.id)),
                (found) => rolesFromMetadata(found.publicMetadata),
              ),
            managedIn: 'Clerk',
            // The Team page writes here: the roles go onto the person's Clerk account, beside
            // whatever else their public metadata holds. Clerk merges what it is sent.
            set: Effect.fn('Clerk.setRoles')(function* (user, wanted) {
              const found = yield* call('Clerk.getUser', () => clerkClient().users.getUser(user.id))

              const publicMetadata = rolesMetadata(
                found.publicMetadata,
                wanted,
                Object.keys(spool().config.roles ?? {}),
              )

              yield* call('Clerk.updateUserMetadata', () =>
                clerkClient().users.updateUserMetadata(user.id, { publicMetadata }),
              )
            }),
          }
        : {
            // A role in an organization is a membership: it is changed in Clerk, with its members.
            held: (user) =>
              Effect.map(
                everyPage('Clerk.organizationMemberships', (paging) =>
                  clerkClient().users.getOrganizationMembershipList({ userId: user.id, ...paging }),
                ),
                (memberships) => rolesFromMemberships(memberships, from.organization),
              ),
            managedIn: 'Clerk',
          },
    ),
  )

/**
 * A token a portal's front end forwards, checked by Clerk (runtime/tokens.ts):
 * a session token of this Clerk instance, issued to one of the portal's
 * front-end origins (its `azp`). It is checked on a request that carries
 * nothing but the bearer header, so a CRM session cookie sent alongside counts
 * for nothing. `CLERK_JWT_KEY`, when set, lets Clerk's SDK check it without
 * fetching Clerk's keys. Without it, a token whose key id isn't one of the
 * instance's keys (keyring.ts: fetched at most once a minute) is refused
 * before the SDK is asked, so made-up tokens never make this server call
 * Clerk. The key it names is handed to the SDK (`jwtKey`), so the SDK checks
 * the signature offline and never fetches keys itself: every request shares
 * the keyring's one fetch, also when keys are due again. A token Clerk
 * refuses, or a Clerk that can't be asked, proves nothing: the caller is told
 * no more than a bad token tells them, and the log says why.
 */
const signingKeys = keyring<string>(async () => {
  const { keys } = await clerkClient().jwks.getJwks()

  return (keys ?? []).flatMap((jwk) => {
    if (!jwk.kid) {
      return []
    }

    // The key as the SDK takes one offline: a PEM public key.
    const pem = createPublicKey({ key: { ...jwk }, format: 'jwk' }).export({
      type: 'spki',
      format: 'pem',
    })

    return [[jwk.kid, pem] as const]
  })
})

const tokens = Layer.succeed(
  Tokens,
  Tokens.of({
    verify: (token, { authorizedParties }) =>
      Effect.tryPromise({
        try: async () => {
          // With the instance's public key set, the SDK checks offline: nothing to guard.
          const set = process.env['CLERK_JWT_KEY']
          const kid = set ? null : kidOf(token)
          const jwtKey = set ?? (kid === null ? null : await signingKeys.keyFor(kid))

          if (!jwtKey) {
            return null
          }

          const alone = new Request('https://portal.invalid/', {
            headers: { authorization: `Bearer ${token}` },
          })

          const state = await clerkClient().authenticateRequest(alone, {
            acceptsToken: 'session_token',
            jwtKey,
            // Empty only in development (the boundary refuses production without origins).
            authorizedParties: authorizedParties.length > 0 ? [...authorizedParties] : undefined,
          })

          return state.isAuthenticated ? (state.toAuth().userId ?? null) : null
        },
        catch: asAuthError,
      }).pipe(
        withPolicy({ ...policies.authUsers, service: 'Clerk' }, () => false),
        Effect.catch((error) =>
          Effect.as(
            Effect.logError(`[auth] Clerk could not check a portal token: ${error.message}`),
            null,
          ),
        ),
        Effect.withSpan('Clerk.verifyToken'),
      ),
  }),
)

/** Sign-in with Clerk. */
export const clerk = (options: ClerkOptions = {}): AuthAdapter => {
  const asScopes = options.scopes === 'organizations'
  const everyScopeFrom = options.everyScopeFrom ?? []
  const scopesFrom = options.scopesFrom ?? []

  return {
    id: 'clerk',
    label: 'Clerk',
    middleware: clerkMiddleware(),
    session: async () => {
      const { userId, getToken, orgId } = await auth()

      if (!userId) {
        return null
      }

      const session = { userId, getToken: (asked: { template: string }) => getToken(asked) }
      // With organizations as scopes, the active one is where this person is working. With none active, the cookie says.
      return asScopes && orgId ? { ...session, scope: orgId } : session
    },
    scopes: asScopes ? organizations(everyScopeFrom, scopesFrom) : undefined,
    roles: options.roles ? rolesAtClerk(options.roles) : undefined,
    tokens,
    layer,
    requires: [
      { name: 'CLERK_SECRET_KEY', check: key('sk_') },
      { name: 'CLERK_PUBLISHABLE_KEY', check: key('pk_') },
    ],
    features: [
      { name: 'Sign-in with Clerk', vars: [], check: developmentInstance },
      ...(asScopes
        ? [
            {
              name: 'Record scopes from Clerk organizations',
              vars: [],
              check: () => everyScopeUnnamed(everyScopeRoles(), everyScopeFrom),
            },
            {
              name: 'Which Clerk organizations are record scopes',
              vars: [],
              check: () => scopesUnnamed(scopesFrom),
            },
          ]
        : []),
    ],
  }
}
