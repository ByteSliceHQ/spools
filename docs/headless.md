# Headless

A Spool comes with a whole CRM to look at: pages, lists, boards, a record page. You can
also run it with none of that, as the server behind a front end of your own. The records,
the rules, record scopes, roles, automations, sequences and files are the same server
either way. What changes is what you put in front of it.

Use the interface a Spool comes with when you want a CRM today and are happy to theme it.
Go headless when the product is your own design: a customer portal, a mobile app, a
back-office tool on another framework, or a script.

## What a headless Spool is

Everything the CRM does for whoever asks is an **operation**: `records.list`,
`records.create`, `tasks.update`, `files.startUpload` and so on. Each is defined once, with
its name, what it takes, who may ask, and the program that answers. The interface's own
server functions run these operations, and so does the HTTP API. So a rule that holds in
the interface holds for your front end too, and neither has a door the other lacks.

Nothing on the server's side imports a web framework. A headless Spool needs Bun, `effect`
and the adapters you chose. It does not load React or TanStack Start.

## A server with no interface

Start a headless Spool with:

```sh
bun create @swirls/spools my-crm --headless
```

It is the same config, extensions and services as any Spool, with no pages, no React and no
TanStack Start. Its server is one file:

```ts
// src/server.ts
import './spool.server'
import { headlessServer } from '@swirls/spools/headless'

const spools = headlessServer()

Bun.serve({ port: 3000, fetch: (request) => spools.fetch(request) })
```

`headlessServer` answers everything a Spool answers except pages, at the same addresses,
and starts the schedules (sequences, mailbox sync, marketing):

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
| `POST /unsubscribe`   | One-click unsubscribe from an email                           |
| `/healthz`            | `ok`                                                          |

The pages those addresses once led back to (after sign-in, after connecting an account, the
unsubscribe page) are your front end's to draw.

It takes the options of `httpApi`:

| Option                     |                                                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| `basePath`                 | Where the API is mounted. `/api/v1` unless it says                                                 |
| `tokens.authorizedParties` | The front ends whose sign-in tokens are taken as bearer tokens. Without it, no token opens the API |
| `origins`                  | Origins a browser on another site may call from (CORS)                                             |
| `keys`                     | Take [API keys](#api-keys) as bearer tokens. Off unless it says                                    |

To put the API alone beside routes of another server, mount `httpApi()` from
`@swirls/spools/http` instead: it is one handler that answers only paths under `basePath`.
A Spool with the interface can mount it too, and then has both.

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
curl -X POST https://crm.example.com/api/v1/records.create \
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

const crm = createClient({
  baseUrl: 'https://crm.example.com/api/v1',
  token: () => auth.getToken(),
})

const { rows, total } = await crm.call('records.list', { objectKey: 'contacts', q: 'pat' })

try {
  await crm.call('records.update', { objectKey: 'contacts', id, values: { stage: 'Won' } })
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

`bun run crm:gen` writes `src/crm.types.ts` from the config: for each object, the record as
the API gives it and the values a write takes, and `Crm`, which lists them by key. Give it
to the client and `records(key)` knows every field:

```ts
import type { Crm } from './crm.types'

const crm = createClient<Crm>({ baseUrl: 'https://crm.example.com/api/v1' })
const deals = crm.records('deals')

const { id } = await deals.create({ title: 'Renewal', stage: 'proposal', value: 12000 })
await deals.update(id, { stage: 'won' })

const { record } = await deals.get(id) // record.stage is 'discovery' | 'proposal' | ...
const { rows } = await deals.list({ q: 'renewal' })
```

A select is one of its options, money is a decimal in text when read (`"12000.00"`) and may
be written as a number, and a relation is the related record's id under `<field>Id` with the
record beside it under `<field>`. A list brings back the fields it asked for, so a row's
fields are all optional but its `id`. Rename a field in the config and the front end stops
compiling where it used the old name. The file is generated: never edit it.

## Who is asking

The API decides who is asking exactly as the interface does. Whoever it is must be on the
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

| Adapter        | In a headless Spool                                                                                                                                                                                                                                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clerk()`      | Import it from `@swirls/spools/auth/clerk/backend`. It reads Clerk's session cookie from the request with Clerk's backend SDK, and checks bearer tokens. A cookie counts only when Clerk issued it to your front end: the origin of `APP_URL`, or the ones in `clerk({ authorizedParties })`. Your front end uses Clerk's kit for its framework       |
| `betterAuth()` | Works as it is: sign-in runs from this server under `/api/auth`, and the cookie is this site's, so a front end of pages is served from the same origin as the API (`APP_URL`), behind one proxy if they are two servers. It serves `/sign-in`, where the emailed link lands. For an app that can't keep a cookie, see [below](#better-auth-in-an-app) |
| `devAuth()`    | Works as it is, for development: every request is you                                                                                                                                                                                                                                                                                                 |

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
curl -X POST https://crm.example.com/api/v1/records.list \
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

## In production

`bun run start` runs the server with `NODE_ENV=production`. It refuses to start with the
development sign-in or without the vault's `CS_*` variables
([CipherStash](adapters.md#the-vault-is-cipherstash)), which seal API keys, connected
accounts and kept answers. [Deployment](deployment.md#a-headless-spool) has what a headless
Spool needs set, and [Security](security.md#the-http-api) what the API promises.

On your own machine none of that is needed: records go in a Postgres inside the server,
every request is you, and a stand-in seals in place of the vault.

## From the server's own code

A front end that shares the process (a server-rendered page, a route of your own) skips
HTTP and calls the operation:

```ts
import { callAs, crm } from '@swirls/spools/operations'
import { runServer } from '@swirls/spools/server/runtime'

const { record } = await runServer(callAs({ userId }, crm.getRecord, { objectKey: 'contacts', id }))
```

`callAs` takes a user id and checks it the same way: the access list, scopes and roles all
apply. Where the id comes from is yours to get right. Take it from a session the auth
adapter read or a token it verified, never from the request's own say-so.

## What isn't headless yet

- **Better Auth with pages on another origin.** Its cookie, its emailed link and its
  redirects are all on `APP_URL`, so a front end of pages is served from that origin. A
  front end on another origin uses Clerk.
- **Answers are described for the record operations only.** `GET /api/v1` and the OpenAPI
  document describe every operation's input, and the answer of `records.get`,
  `records.list`, `records.create`, `records.update`, `records.delete`,
  `records.deleteMany`, `records.titles`, `records.searchTitles` and `brand.get`. A record
  is described by what every record has; its own fields are in `src/crm.types.ts`. The
  other answers are in the TypeScript types only.
- **React hooks** for a front end (lists, a record, filters, inline editing as state without
  markup) are not there yet. The typed client is what a front end calls today.
