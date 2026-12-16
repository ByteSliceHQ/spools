# Front ends

Spools draws nothing. A Spool is the backend of your business software: the records, the rules about them,
record scopes, roles, automations, sequences, files and the assistant. What people look at
is a front end of your own, on any framework: a back-office tool, a customer portal, a
mobile app, or a script with no screen at all.

This page is what a front end is built on: the HTTP API, the typed client, query options for
TanStack Query, and React hooks for the state every Spool screen needs.
[`examples/tanstack-start`](../examples/tanstack-start) is a small working front end that
uses all of them.

## Operations

Everything a Spool does for whoever asks is an **operation**: `records.list`,
`records.create`, `tasks.update`, `files.startUpload` and so on. Each is defined once, with
its name, what it takes, who may ask, and the program that answers. The HTTP API runs these
operations and so does the server's own code, so a rule that holds for one caller holds for
every caller.

Nothing on the server's side imports a web framework. A Spool needs Bun, `effect` and the
adapters you chose. It does not load React or TanStack Start.

## The server

A new Spool (`bun create @swirls/spools my-app`) has its server in one file:

```ts
// src/server.ts
import './spool.server'
import { headlessServer } from '@swirls/spools/headless'

const spools = headlessServer()

Bun.serve({ port: 3000, fetch: (request) => spools.fetch(request) })
```

`headlessServer` answers everything a Spool answers and starts its schedules (sequences,
mailbox sync, marketing):

| Address               |                                                               |
| --------------------- | ------------------------------------------------------------- |
| `/api/v1/*`           | Every operation (below)                                       |
| `/api/auth/*`         | The auth adapter's own sign-in, when it has one (Better Auth) |
| `/api/files/*`        | Downloads, and uploads relayed through the server             |
| `/api/assistant*`     | The assistant's chat                                          |
| `/api/integrations/*` | Connecting an account (OAuth)                                 |
| `/api/swirls/tools/*` | The tool API that workflows and the assistant call            |
| `/api/webhooks/email` | Bounces and complaints from the email service                 |
| `/api/cron/*`         | What a scheduler calls on a serverless host                   |
| `/unsubscribe`        | The unsubscribe link in an email, and one-click unsubscribe   |
| `/healthz`            | `ok`                                                          |

The pages some of those addresses lead back to (after sign-in, after connecting an account,
the unsubscribe page) are your front end's to draw. The server expects them at `/sign-in`,
`/integrations` and `/unsubscribe` on its own origin. Say where they are when they are
somewhere else, with `frontEnd` in `defineSpool`:

```ts
// src/spool.server.ts
export default defineSpool({
  // ...
  frontEnd: {
    url: 'https://app.acme.com', // when the front end is not on the server's origin
    signIn: '/login',
    integrations: '/settings/accounts',
    unsubscribe: '/unsubscribe',
  },
})
```

| Page           | When a browser is sent there                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signIn`       | Someone signed out opens a file link or starts connecting an account, and where Better Auth's emailed link lands                                              |
| `integrations` | After connecting an account, with `connected=<id>` or `error=<message>` in the address                                                                        |
| `unsubscribe`  | The link in a campaign email, with the signed token as `t`. Without it the link opens the server's own bare confirmation, so the link works with no front end |

It takes the options of `httpApi`, and `routes` for endpoints of your own:

| Option                     |                                                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| `basePath`                 | Where the API is mounted. `/api/v1` unless it says                                                 |
| `tokens.authorizedParties` | The front ends whose sign-in tokens are taken as bearer tokens. Without it, no token opens the API |
| `origins`                  | Origins a browser on another site may call from (CORS)                                             |
| `keys`                     | Take [API keys](#api-keys) as bearer tokens. Off unless it says                                    |
| `routes`                   | Endpoints of your own, by path: `{ '/api/hello': { GET: hello } }`. See [Extending](extending.md)  |

To put the API alone beside routes of another server, mount `httpApi()` from
`@swirls/spools/http` instead: it is one handler that answers only paths under `basePath`.
An app on TanStack Start mounts it with two route files
([below](#in-a-tanstack-start-app)).

## Calling it

| Request                           |                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /api/v1`                     | Every operation: its name, whether it reads or writes, who may ask, and its input as JSON Schema |
| `POST /api/v1/<name>`             | Runs an operation. The JSON body is its input                                                    |
| `GET /api/v1/<name>?input=<json>` | The same, for an operation that only reads                                                       |
| `GET /api/v1/openapi.json`        | The same list as an OpenAPI 3.1 document, for tools that read one                                |

An answer is `{ "data": ... }`. A refusal or a failure is
`{ "error": { "code": "...", "message": "..." } }`:

| Status | `code`               | When                                                            |
| ------ | -------------------- | --------------------------------------------------------------- |
| 400    | `invalid_input`      | The input is not what the operation takes                       |
| 400    | `invalid`            | The operation refused what was asked (a rule, a missing field)  |
| 401    | `unauthorized`       | Nobody is signed in, or the token is not one this server takes  |
| 403    | `forbidden`          | Signed in, but not on the access list, or outside their scope   |
| 403    | `cross_site`         | A browser on another site sent a session cookie                 |
| 403    | `read_only`          | A read-only API key asked for a change                          |
| 404    | `not_found`          | No such operation or record. A record a role hides is also this |
| 405    | `method_not_allowed` | A write asked for with `GET`                                    |
| 409    | `conflict`           | A [uniqueness rule](configuration.md#record-rules) refused it   |
| 413    | `too_large`          | The body is over 1 MB                                           |
| 500    | `failed`             | Anything else. The server's log has the rest                    |

A write sent with an `Idempotency-Key` header runs once for that teammate, and a repeat
gets the first answer again. See [idempotent requests](extending.md#idempotent-requests).

```sh
curl -X POST https://api.example.com/api/v1/records.create \
  -H 'Authorization: Bearer <sign-in token>' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 7f1c0a52-4a43-4c0e-9d0b-3f6f6c1f2a10' \
  -d '{ "objectKey": "contacts", "values": { "name": "Pat Lee" } }'
```

## The typed client

`@swirls/spools/client` knows every operation by name, what each takes and what each
answers. It imports nothing of the server: only the types cross.

```ts
import { createClient, SpoolsError } from '@swirls/spools/client'

const spool = createClient({
  baseUrl: 'https://api.example.com/api/v1',
  token: () => auth.getToken(),
})

const { rows, total } = await spool.call('records.list', { objectKey: 'contacts', q: 'pat' })

try {
  await spool.call('records.update', { objectKey: 'contacts', id, values: { stage: 'Won' } })
} catch (error) {
  if (error instanceof SpoolsError && error.code === 'conflict') {
    // error.message is written for the person who made the change
  }
}
```

Dates arrive as text, as JSON carries them, and the types say so. The types come from the
package, so a front end in another repository installs `@swirls/spools` as a development
dependency to get them.

### Your objects, typed

`bun run gen` writes `src/spool.types.ts` from the config: for each object, the record as
the API gives it and the values a write takes, and `SpoolObjects`, which lists them by key. Give it
to the client and `records(key)` knows every field:

```ts
import type { SpoolObjects } from './spool.types'

const spool = createClient<SpoolObjects>({ baseUrl: 'https://api.example.com/api/v1' })
const deals = spool.records('deals')

const { id } = await deals.create({ title: 'Renewal', stage: 'proposal', value: 12000 })
await deals.update(id, { stage: 'won' })

const { record } = await deals.get(id) // record.stage is 'discovery' | 'proposal' | ...
const { rows } = await deals.list({ q: 'renewal' })
```

What a field is read as, and what a write takes, by its type:

| Field type                               | Read as                                                                                              | Written as                                               |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| text, long text, email, phone, url       | text under the field's key                                                                           | the same                                                 |
| `number`                                 | a number                                                                                             | a number                                                 |
| `currency`                               | a decimal in text: `"12000.00"`                                                                      | a number or that text                                    |
| `boolean`                                | `true` or `false`                                                                                    | the same                                                 |
| `date`                                   | `"YYYY-MM-DD"`                                                                                       | the same                                                 |
| `datetime`, and `createdAt`, `updatedAt` | an ISO time in text                                                                                  | the same                                                 |
| `select`                                 | one of its option values                                                                             | the same                                                 |
| `user`                                   | the teammate's id, under the field's own key (`owner`)                                               | the same                                                 |
| `relation`                               | the related record's id under `<field>Id`, and the record beside it under `<field>`                  | `<field>Id`                                              |
| `relations`                              | the related records under `<field>`, their ids under `<field>Ids`, and how many under `<field>Count` | `<field>Ids`: a list that replaces, or `{ add, remove }` |

An empty field is `null`. A teammate is not a record, which is why a `user` field has no
`Id` after its key and a relation does. Money is text so that no cent is lost to a float:
compare two amounts as numbers (`Number(a) === Number(b)`), or as the text the server sends,
and never a number you hold with the text you read. A list brings back the fields it asked
for, so a row's fields are all optional but its `id`. Rename a field in the config and the
front end stops compiling where it used the old name. The file is generated: never edit it.

Server code of your own reads the same shapes from `getRecord` and `listRecords`, except
that a time is a `Date` there, since nothing has turned it into JSON.

## Who is asking

Whoever is asking must be on the
[access list](security.md), works in the [record scope](security.md#record-scopes) they
asked for out of the ones they hold, and reaches what their [roles](roles.md#access) let
them. No operation can be called as "the system".

There are three ways to say who you are:

- **The session cookie**, for a front end on the same site as the API. The browser sends
  it by itself. A request from a page on another site is refused before anything runs, so
  another site's page can't act through a signed-in teammate.
- **A sign-in token**, sent as `Authorization: Bearer <token>`, for a front end anywhere
  else. The server takes one only when you name the front ends whose tokens count:

  ```ts
  const spools = headlessServer({
    tokens: { authorizedParties: ['https://app.example.com'] },
    origins: ['https://app.example.com'],
  })
  ```

- **An API key**, sent the same way, for a script or another service ([below](#api-keys)).

A request with a bearer token is judged by the token alone. A cookie sent with it counts
for nothing.

A caller with a token names its record scope in an `X-Spools-Scope` header: a scope's key,
or `*` for all of theirs. It is a preference, checked against what they hold.

### Sign-in

| Adapter        | How it signs people in                                                                                                                                                                                                                                                                                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clerk()`      | Import it from `@swirls/spools/auth/clerk/backend`. It reads Clerk's session cookie from the request with Clerk's backend SDK, and checks bearer tokens. A cookie counts only when Clerk issued it to your front end: the origin of `APP_URL`, or the ones in `clerk({ authorizedParties })`. Your front end uses Clerk's kit for its framework                   |
| `betterAuth()` | Works as it is: sign-in runs from this server under `/api/auth`, and the cookie is this site's, so a front end of pages is served from the same origin as the API (`APP_URL`), behind one proxy if they are two servers. The emailed link lands on `/sign-in`, a page of your front end. For an app that can't keep a cookie, see [below](#better-auth-in-an-app) |
| `devAuth()`    | Works as it is, for development: every request is you                                                                                                                                                                                                                                                                                                             |

With Clerk, a session Clerk would renew by sending the browser away and back counts as
signed out, because an API can't redirect. Clerk's browser kit renews the cookie before
that is needed.

### Better Auth in an app

A phone or desktop app has no cookie jar to rely on. `betterAuth({ bearer: true })` lets it
carry the session as a bearer token instead:

```ts
auth: betterAuth({ bearer: true }),
```

```ts
const spools = headlessServer({ tokens: { authorizedParties: [] } })
```

The answer that signs someone in (`GET /api/auth/magic-link/verify`, or a provider's
callback) then carries a `set-auth-token` header. The app keeps its value and sends it as
`Authorization: Bearer <token>` on every call. The token is the session: it lasts as long
as the session does, signing out ends it, and whoever holds it is that person, so keep it
where the platform keeps secrets. The server signed it for someone it signed in itself, so
there is no front end to name and `authorizedParties` stays empty. Leave `bearer` off for a
front end of pages in a browser, where the cookie is kept from scripts and a token would
not be.

## API keys

A script, a nightly job or another service calls the API with a key in place of a person's
session. Keys are off until the server says it takes them:

```ts
const spools = headlessServer({ keys: true })
```

Without that, a key is a token the server doesn't take and the table that holds keys is
never read. Then make one:

```sh
bunx spools keys create --name "nightly export" --as ana@example.com --read-only
bunx spools keys list
bunx spools keys revoke <id>
```

```sh
curl -X POST https://api.example.com/api/v1/records.list \
  -H 'Authorization: Bearer spk_...' \
  -d '{ "objectKey": "contacts" }'
```

A key is not a new kind of caller. It acts as the teammate named with `--as`: it reaches the
records they reach, in the scopes they hold, with what their roles allow, and its changes
are theirs on the timeline. Take them off the access list and the key opens nothing. For a
service, make a teammate for it (an address of its own on the access list, with a role that
reaches only what it needs) and make the key as them.

| Option            |                                                                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--read-only`     | The key may run operations that read, and is refused every one that writes. A read made with it leaves the file store as it is too: the shared library's folders are not made on its first look |
| `--days <n>`      | It stops working after that many days: 90 unless this says                                                                                                                                      |
| `--never-expires` | It works until it is revoked. Say so on purpose: a key that never ends is one nobody remembers to end                                                                                           |

`create` prints the key once. What the `api_keys` table keeps is sealed by the Spool's
[vault](adapters.md) (CipherStash, in a Spool as it is made): the hash of the key's secret together with whose
key it is, whether it only reads and when it ends, encrypted for that one row. A key is
judged by what its seal says, never by the row's own columns. So:

- Reading the database gives nobody a key that works, and a lost key is replaced, not
  recovered.
- Writing to the database gives nobody one either. A row someone inserts has no seal the
  vault made, a seal copied from another row was made for that row, and a row whose
  teammate, reach or expiry someone changes no longer says what its seal says. A revoked
  key's seal is wiped, so it can't be brought back.
- A Spool with no vault has no keys: none is made and none is taken.

What the vault opened is remembered for a minute, so a busy key is not a call to the vault
on every request. Revoking still takes effect at once, because the row is read every time.

Keys are managed with the command, by whoever can run commands in the app's folder with its
environment: there is no operation that makes one, so no caller of the API can mint more
access than they have.

## In a TanStack Start app

An app on TanStack Start has its Spool in the same server and draws its own pages. The
Spool is the same three things as anywhere: `spool.config.json`, `src/spool.server.ts` with
its services, and the tables `bun run gen` and `bun run db:push` make. The app adds four
small files. [`examples/tanstack-start`](../examples/tanstack-start) has them all.

The Spool's middleware, in the app's `src/start.ts`, and its start-up in `src/server.ts`:

```ts
// src/start.ts
import { createStart } from '@tanstack/react-start'

import { authMiddleware, csrfMiddleware } from '@swirls/spools/start'

export const startInstance = createStart(() => ({
  requestMiddleware: [csrfMiddleware, authMiddleware],
}))
```

```ts
// src/server.ts
import './spool.server'
import handler, { createServerEntry } from '@tanstack/react-start/server-entry'

import { serveSpool } from '@swirls/spools/server'

export default createServerEntry(serveSpool(handler))
```

The API, as two route files, one for the list of operations and one for everything under
it. `serveApi` takes the options of `httpApi`:

```ts
// src/routes/api/v1.ts
import { createFileRoute } from '@tanstack/react-router'

import { serveApi } from '@swirls/spools/api/http'

export const Route = createFileRoute('/api/v1')({ server: { handlers: serveApi() } })
```

```ts
// src/routes/api/v1.$.ts
import { createFileRoute } from '@tanstack/react-router'

import { serveApi } from '@swirls/spools/api/http'

export const Route = createFileRoute('/api/v1/$')({ server: { handlers: serveApi() } })
```

The other endpoints a Spool answers (files, the assistant, webhooks, cron) are route files
too, each three lines, and you add the ones you use. Their handlers are in
[`@swirls/spools/api/*`](../packages/spools/src/api), and
[`headless.ts`](../packages/spools/src/headless.ts) lists the address each one answers at.

The app's own server functions check who is asking with `staffHandler` from
`@swirls/spools/handlers`, which gives your code the signed-in teammate:

```ts
import { createServerFn } from '@tanstack/react-start'

import { staffHandler } from '@swirls/spools/handlers'

export const whoAmI = createServerFn({ method: 'GET' }).handler(
  staffHandler('whoAmI', ({ user }) => ({ email: user.email })),
)
```

### Signing in with Clerk

The Spool's side is the adapter and the middleware. Clerk's kit for TanStack Start,
`@clerk/tanstack-react-start`, draws the form and keeps the session, and the Spool reads the
session that kit sets. Three pieces of your own join them.

The adapter, from the import made for TanStack Start, and the middleware you already have in
`src/start.ts`. `authMiddleware` runs Clerk's own middleware, so you add none of Clerk's:

```ts
// src/spool.server.ts
import { clerk } from '@swirls/spools/auth/clerk'

export default defineSpool({
  // ...
  auth: clerk(),
})
```

Clerk's provider around the app, in the root route:

```tsx
// src/routes/__root.tsx
import { ClerkProvider } from '@clerk/tanstack-react-start'

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <ClerkProvider>
      <html lang="en">
        <body>{children}</body>
      </html>
    </ClerkProvider>
  )
}
```

The sign-in page, at the address the server sends a signed-out browser to (`/sign-in`,
unless `frontEnd.signIn` in `defineSpool` says another):

```tsx
// src/routes/sign-in.$.tsx
import { SignIn } from '@clerk/tanstack-react-start'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/sign-in/$')({
  component: () => <SignIn />,
})
```

And the door: a layout route every page of the app sits under, which asks the Spool who is
there. `session.get` is the one operation a signed-out caller may ask, and it has three
answers:

```tsx
// src/routes/_app.tsx
import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'

import { spool } from '../core'

export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ location }) => {
    const session = await spool.call('session.get', {})

    // Nobody is signed in: to the sign-in page, and back here after.
    if (!session.signedIn) {
      throw redirect({ href: `/sign-in?redirect_url=${encodeURIComponent(location.href)}` })
    }

    // Signed in with Clerk, and not on the access list: a page that says so, not the form again.
    if (!session.user) {
      throw redirect({ to: '/no-access' })
    }

    return { session }
  },
  component: Outlet,
})
```

| `signedIn` | `user`     | Who it is                                                            | What the door does             |
| ---------- | ---------- | -------------------------------------------------------------------- | ------------------------------ |
| `false`    | `null`     | Nobody                                                               | Sends them to `/sign-in`       |
| `true`     | `null`     | Someone Clerk knows whose email is not on the [access list](auth.md) | Shows a page that says so      |
| `true`     | a teammate | A teammate, with the config, their roles and what they may reach     | Lets them in, with the session |

The door is for the look of the thing: it decides which page someone sees. What keeps
records from someone is the API, which refuses every other operation with a 401 or a 403
whatever the pages do. `brand.get` answers signed out too, with the business's name and
which provider signs people in, for a sign-in page that shows either.

Set `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`, and on a production server `APP_URL` to
the address people use the app at: Clerk's middleware takes a session only when it was issued
to that origin ([Signing in](auth.md#clerk)). Signing out and the account button are Clerk's
components too.

### The client, on the server and in the browser

`startClient` is the [typed client](#the-typed-client) for an app that has its Spool in the
same process. In the browser it calls `/api/v1` and the session cookie says who is asking.
On the server, in a loader or a server function, it asks the API in-process as whoever the
request being served is from, so a page drawn on the server makes no second HTTP request
and needs no address or token to find its own API.

```ts
// src/core.ts
import { startClient } from '@swirls/spools/start/client'

import type { SpoolObjects } from './spool.types'

export const spool = startClient<SpoolObjects>()
```

Either way it is the API that answers, with the checks it always makes: the access list,
roles, record scopes and record rules.

When a tab wakes up, the first request can race the sign-in SDK's cookie refresh.
Use `beforeRequest` to wait for the SDK in the browser. For example, in an app
that uses Clerk:

```ts
import { getToken } from '@clerk/tanstack-react-start'

import { startClient, withBeforeRequest } from '@swirls/spools/start/client'

async function beforeRequest() {
  await getToken()
}

export const spool = startClient<SpoolObjects>({ beforeRequest })

// For apps that also call TanStack server functions, pass this to createStart.
export const serverFns = { fetch: withBeforeRequest(beforeRequest) }
```

The client waits for each check and sends the usual
same-origin cookie. A rejected check stops the request. A signed-out result
such as `null` still allows public operations like `session.get`. The server
decides access. Server-side calls skip the hook and no request is replayed.

### Queries and mutations

`createQueries` turns the client into options for [TanStack Query](https://tanstack.com/query):
plain objects with a `queryKey` and a `queryFn`, or a `mutationFn`, which `useQuery`,
`useSuspenseQuery`, `ensureQueryData` and `useMutation` take as they are. It imports neither
TanStack Query nor React, so it works with Query on any framework, and over `createClient`
for a front end on another server.

```ts
// src/core.ts
import { createQueries } from '@swirls/spools/query'

export const queries = createQueries(spool, { queryClient })
```

```tsx
// src/routes/deals.tsx
const deals = queries.records('deals')

export const Route = createFileRoute('/deals')({
  loader: ({ context }) => context.queryClient.ensureQueryData(deals.list({ q: 'renewal' })),
  component: Deals,
})

function Deals() {
  const { data } = useSuspenseQuery(deals.list({ q: 'renewal' }))
  const save = useMutation(deals.update())

  return data.rows.map((deal) => (
    <button key={deal.id} onClick={() => save.mutate({ id: deal.id, values: { stage: 'won' } })}>
      {deal.title}
    </button>
  ))
}
```

|                                                                  |                                                                            |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `queries.records(key).list(query)`, `.get(id)`                   | Query options, typed by the object's fields                                |
| `queries.records(key).create()`, `.update()`, `.delete()`        | Mutation options: `mutate(values)`, `mutate({ id, values })`, `mutate(id)` |
| `queries.query(name, input)`                                     | Any operation that reads, as query options                                 |
| `queries.mutation(name)`                                         | Any operation that writes, as mutation options: `mutate(input)`            |
| `queries.keys.all()`, `.operation(name, input?)`, `.object(key)` | The keys answers are kept under                                            |
| `queries.changed()`                                              | Marks everything read from the Spool stale                                 |

Given the app's `queryClient`, every mutation made here marks everything read from the
Spool stale once it succeeds, so the lists and records on screen are read again. A change
to one record can show in any list, count or related record, which is why it is all of it.
Leave `queryClient` out to decide that yourself with `keys`.
`create()`, `update()`, `delete()` and `mutation()` take `{ idempotencyKey }` for a write
that must run once.

## State for a screen

Three pieces of state are harder than they look, and the same in every Spool front end. Each
is a React hook in `@swirls/spools/react` that holds state and draws nothing, over pure
functions in `@swirls/spools/state` that work on any framework.

### A list

`useListState` holds what a list shows: the view, the search, the page, and any filters and
sort that differ from the view's. Given the page's address it keeps all of it there, so a
filtered list can be linked to and Back undoes a filter.

```tsx
import { useListState } from '@swirls/spools/react'
import { listAddress } from '@swirls/spools/state'

export const Route = createFileRoute('/deals')({ validateSearch: listAddress, component: Deals })

function Deals() {
  const navigate = Route.useNavigate()

  const list = useListState({
    objectKey: 'deals',
    address: Route.useSearch(),
    onAddressChange: (search) => void navigate({ search }),
  })

  const deals = useQuery(queries.query('records.list', list.input))
  // list.search(q), list.toPage(n), list.showView(id), list.addCondition(condition),
  // list.removeCondition(group, index), list.toggleSort(field), list.reset()
}
```

`list.input` is what to ask `records.list` for. Without `address` and `onAddressChange` the
hook keeps the state itself. Pass `objects` (the config's, from `session.get`) and filters
that arrive in a link are cut back to what the config allows, as the server cuts them again.

### A record's form

`useRecordForm` makes a form from the object's config: the fields a person may change,
their values, a select's options while the form holds what it holds
([dependent options](configuration.md)), what is missing, and saving.

```tsx
import { useRecordForm } from '@swirls/spools/react'

const form = useRecordForm({
  object: session.config.objects.deals,
  record, // leave out for a new record
  onSubmit: (values) => spool.call('records.update', { objectKey: 'deals', id, values }),
})

// form.fields: { key, label, type, required, value, options, to, problem, set }
// form.submit(), form.dirty, form.valid, form.submitting, form.error, form.reset()
```

It sends only what changed, and a many-to-many field as what was added and removed. A field
the record's rules keep a person from changing (`immutable`, `readonly`, a lock) is shown by
`form.field(key)` with `editable: false` and left out of `form.fields`. The server checks
every rule again when the form is sent, and what it refuses is `form.error`.

### A relation picker

`useRelationSearch` is what a picker offers as someone types: one page of the object's
record titles, narrowed by the server. It waits out fast typing and shows the answer to
what was typed last.

```tsx
import { useRelationSearch } from '@swirls/spools/react'

const search = useRelationSearch({ client: spool, objectKey: 'companies' })
// search.term, search.setTerm(text), search.options: { id, title }[], search.more, search.loading
```

### On another framework

`@swirls/spools/state` has the rules those hooks are made of, with no React in them:
`readListState`, `writeListState` and `listInput` for a list, `startValues`, `setValue`,
`problems` and `valuesToSend` for a form, `linksChange` for a many-to-many field, and
`pageReach` for what to offer someone given their roles and scopes. What a front end offers
is for its own sake. The server is what refuses.

It also has what a search box and a marketing screen are made of: `searchIndex`,
`createIndexStore`, `mergeIndex`, `highlight` and `snippet` match and rank against the answer
of `search.index` ([Search and filters](search-and-filters.md)), and `checkPost`,
`postLength` and `withUtm` say whether a post fits its network before it is sent
([Marketing](marketing.md)).

## In production

`bun run start` runs the server with `NODE_ENV=production`. It refuses to start with the
development sign-in or without the [vault](adapters.md#the-vault)'s keys, which seal API keys, connected
accounts and kept answers. [Deployment](deployment.md) has what a Spool needs set, and
[Security](security.md) what the API promises.

On your own machine none of that is needed: records go in a Postgres inside the server,
every request is you, and a stand-in seals in place of the vault.

## From the server's own code

A front end that shares the process (a server-rendered page, a route of your own) skips
HTTP and calls the operation:

```ts
import { callAs, core } from '@swirls/spools/operations'
import { runServer } from '@swirls/spools/server/runtime'

const { record } = await runServer(
  callAs({ userId }, core.getRecord, { objectKey: 'contacts', id }),
)
```

`callAs` takes a user id and checks it the same way: the access list, scopes and roles all
apply. Where the id comes from is yours to get right. Take it from a session the auth
adapter read or a token it verified, never from the request's own say-so.

## What isn't there yet

- **Better Auth with pages on another origin.** Its cookie, its emailed link and its
  redirects are all on `APP_URL`, so a front end of pages is served from that origin. A
  front end on another origin uses Clerk.
- **Answers are described for the record operations only.** `GET /api/v1` and the OpenAPI
  document describe every operation's input, and the answer of `records.get`,
  `records.list`, `records.create`, `records.update`, `records.delete`,
  `records.deleteMany`, `records.titles`, `records.searchTitles` and `brand.get`. A record
  is described by what every record has; its own fields are in `src/spool.types.ts`. The
  other answers are in the TypeScript types only.

## Handling a concurrent edit in Start

The [example handler](../examples/tanstack-start/src/assign.ts) accepts an id and the timestamp shown to the user. It takes the actor from the Effect staffHandler in @swirls/spools/server/runtime/boundary. Return the Effect itself so the request signal interrupts it. The promise staffHandler in @swirls/spools/handlers is for promise callbacks.

For a typed mutation use `createQueries` with a QueryClient and pass `expected` with the values. A successful mutation invalidates the Spool's queries. HTTP 409 also covers uniqueness rules. Check the server's message before asking someone to retry. The example handler checks `Conflict.rule` and only treats `expected` as a stale edit. Keep the draft and refresh after an ambiguous response. Never silently resend against the new timestamp.

```ts
const save = useMutation({
  ...queries.records('contacts').update(),
  retry: false,
  onError: () => queries.changed(),
})
save.mutate({ id, values: { name }, expected: { updatedAt } })
```

Query options forward TanStack's abort signal. For direct reads pass `{ signal }` to `records('contacts').get(id, { signal })`. Cancellation during a mutation can arrive after commit. Read the record again before deciding whether to repeat the edit.
