# Signing in

Two separate things decide who gets into a Spool.

- **The auth adapter** says who someone is. You choose it in `src/spool.server.ts`.
- **The access list** in `spool.config.json` says whether they may come in. It compares
  their email address, and only one the auth provider has verified as theirs, with
  `access.allowedEmails` and `access.allowedDomains`. Anyone else who signs in is refused
  every operation with a 403, and `session.get` answers them with `signedIn: true` and no
  `user`, so a front end can say they have no access.

```json
"access": { "allowedDomains": ["acme.com"], "allowedEmails": ["accountant@example.org"] }
```

Answers are kept for a minute, so taking someone off the list (or out of the provider)
takes effect within one.

| Adapter        | When                                                       |
| -------------- | ---------------------------------------------------------- |
| `clerk()`      | You want sign-in run for you                               |
| `betterAuth()` | You want it in your own database, with no outside service  |
| `devAuth()`    | Development, tests and demos. Refuses to run in production |

The adapter is the server's side only. The sign-in form, the account button and signing out
are your front end's to draw, with the provider's own kit for its framework.

## How a caller is known

Every request to the HTTP API says who is asking in one of three ways
([Who is asking](front-ends.md#who-is-asking)):

- **The session cookie**, for a front end on the same site as the API. The auth adapter reads
  it from the request. A request from a page on another site is refused.
- **A sign-in token**, sent as `Authorization: Bearer <token>`, for a front end on another
  site. The server takes one only when `src/server.ts` names the front ends whose tokens
  count, in `tokens.authorizedParties`, and lets their pages call with `origins`:

  ```ts
  const spools = headlessServer({
    tokens: { authorizedParties: ['https://app.example.com'] },
    origins: ['https://app.example.com'],
  })
  ```

- **An API key**, sent the same way, for a script or a service. Keys are taken only when
  `src/server.ts` says `keys: true`, and are made with `bunx spools keys create --name ...
  --as <email>`. A key acts as that one teammate ([API keys](front-ends.md#api-keys)).

A request with a bearer token is judged by the token alone, and a cookie sent with it counts
for nothing. Whichever way they are known, the caller must be on the access list.

## Clerk

```ts
// src/spool.server.ts
import { clerk } from '@swirls/spools/auth/clerk/backend'

auth: clerk(),
```

Set `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`, and install `@clerk/backend`. Under
Restrictions in the Clerk dashboard, limit sign-ups to your team; the access list is checked
either way.

There are two imports of the same adapter:

| Import                              | For                                                                                                                                |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `@swirls/spools/auth/clerk/backend` | A Spool with no web framework, which is what a new Spool is. It reads the session from the request itself with Clerk's backend SDK |
| `@swirls/spools/auth/clerk`         | A Spool inside an app on TanStack Start. Clerk's middleware reads the session, and the app installs `@clerk/tanstack-react-start`  |

Your front end signs people in with Clerk's components for its framework, and Clerk keeps the
session cookie fresh in the browser. For an app on TanStack Start, the provider, the sign-in
page and the route that lets people in are written out in
[Signing in with Clerk](front-ends.md#signing-in-with-clerk).

Both take a session only from your own front end. The backend adapter takes a session cookie
only when Clerk issued it to the origin of `APP_URL`, or to the origins you name with
`clerk({ authorizedParties: [...] })` when the front end lives at another address. A
production server that has neither takes no session, so a token made for another app on the
same Clerk instance never opens the Spool. It reads the cookie only: a bearer token is left to
the token check above. A session Clerk would renew by sending the browser away and back
counts as signed out, because an API can't redirect, and Clerk's browser kit renews the
cookie before that is needed.

On TanStack Start, Clerk's middleware is told the origin of `APP_URL` on a production server,
or the origins in `clerk({ authorizedParties: [...] })` in any mode. The app adds
`authMiddleware` from `@swirls/spools/start` to its request middleware, which runs the
adapter's ([In a TanStack Start app](front-ends.md#in-a-tanstack-start-app)).

Clerk holds the Google and Microsoft tokens of the accounts people sign in with, which is
how their [mail and calendar](mailbox.md) are read. It can also make the token that signs
each person in to [Swirls](swirls.md) without an API key.

Clerk can also say who holds which [role](roles.md#clerk): `clerk({ roles: 'metadata' })`
reads a user's public metadata, and `clerk({ roles: { organization: 'org_...' } })` their
role in one organization.

## Better Auth

```ts
// src/spool.server.ts
import { betterAuth } from '@swirls/spools/auth/better-auth'

auth: betterAuth(),
```

[Better Auth](https://better-auth.com) runs inside your server and keeps its users, sessions
and accounts in your own database. People sign in with a link sent to their address, or with
Google or Microsoft. There are no passwords. Only someone on the access list is sent a link
or gets an account.

Install `better-auth`, then run `bun run gen` and `bun run db:push` to create its four
tables (`auth_users`, `auth_sessions`, `auth_accounts`, `auth_verifications`). PGlite creates
them itself.

Sign-in runs from this server under `/api/auth`, and the cookie is this site's, so serve the
front end from the same origin as the API (`APP_URL`), behind one proxy if they are two
servers. Your front end draws the sign-in page and calls these:

| Request                             |                                                                       |
| ----------------------------------- | --------------------------------------------------------------------- |
| `GET /api/auth/methods`             | Which ways to sign in are set up: `{ link, google, microsoft }`       |
| `POST /api/auth/sign-in/magic-link` | Sends a link to an address                                            |
| `GET /api/auth/magic-link/verify`   | Uses a link up and signs its person in                                |
| `POST /api/auth/sign-in/social`     | Starts signing in with Google or Microsoft                            |
| `POST /api/auth/link-social`        | Asks a signed-in person's Google or Microsoft account for more scopes |
| `GET /api/auth/list-accounts`       | The accounts the signed-in person signs in with                       |
| `POST /api/auth/sign-out`           | Ends the session                                                      |

Besides those and the two providers' callbacks, nothing of Better Auth's is answered there.

| Variable                                         |                                                                                                                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BETTER_AUTH_SECRET`                             | Required in production: 32 or more characters (`openssl rand -base64 32`). It signs session cookies and encrypts stored Google and Microsoft tokens. Changing it signs everyone out, and people reconnect their accounts |
| `APP_URL`                                        | Required in production: the app's public address. People must open the app there, or signing in is refused. Cookies are marked secure when it is `https`                                                                 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`       | Adds Google. Redirect URI: `<APP_URL>/api/auth/callback/google`                                                                                                                                                          |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Adds Microsoft. Redirect URI: `<APP_URL>/api/auth/callback/microsoft`                                                                                                                                                    |
| `MICROSOFT_TENANT_ID`                            | The one organization whose people may sign in. See below                                                                                                                                                                 |
| `TRUST_PROXY`                                    | How many proxies are in front of the server, so that rate limits count the right visitor                                                                                                                                 |

In development all of them may be missing: the address is `http://localhost:3000`, and
everyone is signed out when the server restarts.

**Links by email** need an email provider in production (`RESEND_API_KEY` and `EMAIL_FROM`,
or another [email adapter](adapters.md)). In development the link is written to the log. A
link works once, for ten minutes. It opens `<APP_URL>/sign-in#link=<token>`, a page of your
front end's, which asks for one click and then calls `/api/auth/magic-link/verify` with the
token. The click is there because mail filters open links to check them and would otherwise
use the link up, and the server sends a verify request that comes from another site back to
`/sign-in`. A sign-in that is refused ends at `/sign-in?error=<code>`. The answer to asking
for a link is the same, and takes the same time, whether or not the address is on the access
list.

**Microsoft** lets any organization put any address in its own people's profiles, so an
address counts only when Microsoft says who owns it. Either set `MICROSOFT_TENANT_ID` to your
own organization, whose word is then taken, or add the `xms_edov` or
`verified_primary_email` optional claim to the ID token in the app's registration. Without
one or the other, signing in with Microsoft always fails.

**Mail and calendar.** `POST /api/auth/link-social` asks Google or Microsoft for the
[mailbox scopes](mailbox.md). The account must have the address the person signs in with. If
teammates also [connect accounts](integrations.md), keep the redirect URIs of those
connections (`<APP_URL>/api/integrations/<provider>/callback`) on the same client.

**Swirls** needs `SWIRLS_API_KEY`, because Better Auth gives no identity token that Swirls
could check.

**Removing someone.** Take them off the access list. Their row in `auth_users` stays and
opens nothing. Sessions last thirty days from signing in, and signing out takes effect at
once.

> **Status:** tested against stand-ins for Google and Microsoft, and by hand in a browser
> with links by email. It has not been run against live Google or Microsoft accounts.

## The development sign-in

`devAuth()` signs every request in as one person: whoever `DEV_AUTH_EMAIL` names, or the
first address the access list lets in. `DEV_AUTH_SIGNED_OUT=1` answers every request as a signed-out visitor.
A new Spool uses it until you set a real provider's keys. It refuses to run with
`NODE_ENV=production`.

## Record scopes

With [`scopes`](configuration.md#scopes) in the config, something has to say which scopes
each person holds.

- **Clerk organizations.** `clerk({ scopes: 'organizations', scopesFrom: ['org_...'] })`: a
  person holds the scope of each organization named in `scopesFrom` that they belong to, with
  their role in it. The scope is the organization's
  id (so `org_2abc...` is what a record's scope field holds; for a `select` field, make each
  option's `value` an organization's id and its `label` the name people know it by) and the
  role is the membership's without Clerk's prefix: `org:member` is `member` in
  `scopes.roles`. The organization active in the session is the scope the person works in;
  switching with Clerk's own switcher switches the scope. Every membership and every
  organization is read, however many there are. Not run against a live Clerk account yet:
  the mapping and the paging are tested against a stand-in for Clerk's API.

  **Say which organizations are scopes, and where head office is.** In Clerk, unless you
  have turned it off, anyone can create an organization. Whoever does is its admin, can give
  anyone any role in it, and Clerk's built-in `org:admin` is held by whoever runs any
  organization at all. An organization like that holds no records, but if it counted as a
  scope its maker would "write a scope", and whoever writes a scope may change what is
  shared: shared objects' records, shared views, the file library, marketing, the team's
  connections. So nothing is taken on an organization's word. You name the organizations
  that are scopes, and the ones a role marked `all` counts from, by id:

  ```ts
  auth: clerk({
    scopes: 'organizations',
    scopesFrom: ['org_2abcNorth', 'org_2abcSouth'],
    everyScopeFrom: ['org_2abcHeadOffice'],
  }),
  ```

  A membership in an organization that is not in `scopesFrom` gives nothing, whatever its
  role, and that organization is never listed as a scope or accepted as a record's. Without
  `scopesFrom` no organization is a scope and nobody holds one, and the server says so when
  it starts (`[env] Which Clerk organizations are record scopes: no organization is a scope
  ...`). A role marked `all` held anywhere but an organization in `everyScopeFrom` gives
  nothing either: not every scope, and not that organization's own. Without `everyScopeFrom`
  nobody reaches every scope, and the server says that too. Head office's organization is a
  scope of its own only if it is in `scopesFrom` as well.

  Adding a branch is adding its organization's id to `scopesFrom` and deploying. Turning
  organization creation by users off in the Clerk dashboard is still worth doing, so the
  list of organizations stays yours, but the Spool does not depend on it.

  **Why the id and not the slug.** A slug reads better in a config, but it is not Clerk's to
  keep: an organization's administrators can rename it, and a slug let go of (by a rename, or
  by deleting the organization) can be taken by another organization. Scopes keyed by slug
  would hand one group's records to whoever took its slug. An id is never given out twice.
  If you already hold records whose scope field has slugs in it, change them to the ids
  before you turn this on.

- **Development.** `devAuth({ scopes: { list, grants } })`, by email address:

  ```ts
  auth: devAuth({
    scopes: {
      list: [{ key: 'north', label: 'North' }, { key: 'south', label: 'South' }],
      grants: { 'dev@example.com': [{ scope: 'north', role: 'member' }] },
    },
  }),
  ```

- **Better Auth, or anything else.** A resolver of your own, in
  [`src/app/extensions.ts`](extending.md#scopes-who-holds-what).

What a person holds is kept for a minute, as the access list is, so the provider is not asked
on every request. Taking a scope away from someone takes effect within that minute. Switching
the scope you work in is not kept: it applies to the next request.

## Tokens

A sign-in token sent as a bearer token is checked the same way wherever it arrives: at the
HTTP API, for teammates (`tokens.authorizedParties`), and at an endpoint of your own for
people who are not teammates
([Building your own door](extending.md#building-your-own-door)). Checking it is an optional
capability of an auth adapter (`tokens` on the adapter, the `Tokens` port in
`packages/spools/src/server/runtime/tokens.ts`), behind `verifyToken(token, { authorizedParties
})` in `@swirls/spools/extensions`: the user id it was issued to, or null, never a failure.
Without it every token is null.

| Adapter        | Tokens                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clerk()`      | A session token of the same Clerk instance, issued to one of the origins you name (`azp`), checked with Clerk's `authenticateRequest` on a request that carries only the bearer header. `CLERK_JWT_KEY` lets it check offline; without it a token naming a key the instance doesn't have is refused before Clerk is asked, and the keys are fetched at most once a minute                                                                                        |
| `devAuth()`    | The tokens of `outsiders: [{ id, name, email, token }]`, people the directory knows who are never on the team list. Origins are not checked                                                                                                                                                                                                                                                                                                                      |
| `betterAuth()` | None unless you ask: `betterAuth({ bearer: true })` takes a session's own token, which the answer that signs someone in then carries in a `set-auth-token` header. It is the session, with no front end to name, so `authorizedParties` is not read: a token from any front end of this server would count. Its signature is checked before anything is read. Without `bearer`, `verifyToken` gets null for every token and an `Authorization` header is ignored |

A session cookie sent with such a request counts for nothing: only the bearer token is checked.

## Your own

An auth adapter is a directory of people, the session of a request, and optionally endpoints
under `/api/auth`, a resolver of scopes or roles, and a token check. The contract is short:
[`packages/spools/src/server/runtime/auth.ts`](../packages/spools/src/server/runtime/auth.ts).

The one rule that matters is that `AuthUser.email` is an address the provider has
verified, or null. The access list trusts it.

## Changing provider

Records keep the user ids of their owners and of whoever made them, and the ids are the
provider's. Moving to another provider gives everyone a new id, so owners, assignees,
favourites and "created by" won't match until they are mapped across. Plan that before
you switch a Spool people use.
