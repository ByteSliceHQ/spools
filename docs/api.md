# API reference

The package's entry points. Anything that isn't listed here is internal and may change in a
patch release. The types are the reference for each function: your editor shows them, and
the links lead to the source.

## Your Spool

| Import                          | Exports                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@swirls/spools`                | [`defineSpool`](../packages/spools/src/server/spool.ts), and the types `Spool`, `SpoolOptions`, `PublicSpoolConfig` and `Filters`                                                                                                                                                                                                                    |
| `@swirls/spools/extensions`     | [`defineExtensions`](../packages/spools/src/core/extensions.ts), and the framework's functions as promises, for hooks, handlers and your own endpoints. See [below](#swirlsspoolsextensions)                                                                                                                                                         |
| `@swirls/spools/module`         | What a [module](modules.md) is written with: [`defineModule`, `defineModuleSettings`, `moduleTable`](../packages/spools/src/core/modules.ts), and `table`, the column helpers                                                                                                                                                                        |
| `@swirls/spools/modules`        | The [built-in modules](modules.md#built-in-modules): `sequences`, `mailbox`, `marketing`, `contactTracking`                                                                                                                                                                                                                                          |
| `@swirls/spools/handlers`       | [Handlers](../packages/spools/src/server/handlers.ts) for your own endpoints and server functions. See [below](#handlers)                                                                                                                                                                                                                            |
| `@swirls/spools/adapter`        | The [ports, types and helpers](../packages/spools/src/adapter.ts) an adapter is made from. See [below](#writing-an-adapter)                                                                                                                                                                                                                          |
| `@swirls/spools/headless`       | [`headlessServer`](../packages/spools/src/headless.ts): a whole Spool with no web framework, as one `Request` to `Response` handler, for `src/server.ts`. See [Front ends](front-ends.md)                                                                                                                                                            |
| `@swirls/spools/http`           | [`httpApi`](../packages/spools/src/server/http.ts): the HTTP API alone as one handler, to put beside the routes of another server                                                                                                                                                                                                                    |
| `@swirls/spools/operations`     | [Every operation](../packages/spools/src/server/operations/index.ts) by name, and `callAs` and `callOpen` to run one from the server's own code                                                                                                                                                                                                      |
| `@swirls/spools/client`         | [`createClient`](../packages/spools/src/client.ts): a typed client for the API (`createClient<SpoolObjects>()` knows your objects), and `SpoolsError`                                                                                                                                                                                                |
| `@swirls/spools/query`          | [`createQueries`](../packages/spools/src/query.ts): every operation as query and mutation options for TanStack Query, made from that client                                                                                                                                                                                                          |
| `@swirls/spools/react`          | [`useListState`, `useRecordForm`, `useRelationSearch`](../packages/spools/src/react.ts): the state of a list, a record form and a relation picker as React hooks, with no markup. It exports everything in `state` too                                                                                                                               |
| `@swirls/spools/state`          | [The rules behind those hooks](../packages/spools/src/state.ts) as plain functions, for any framework: `readListState`, `writeListState`, `listInput`, `startValues`, `problems`, `valuesToSend`, `pageReach`, `linksChange`, `heldState`, the search matching (`searchIndex`, `createIndexStore`) and the marketing checks (`checkPost`, `withUtm`) |
| `@swirls/spools/server`         | [`serveSpool`](../packages/spools/src/server/entry.ts), which wraps TanStack Start's server entry for a Spool inside an app on it                                                                                                                                                                                                                    |
| `@swirls/spools/server/runtime` | [`runServer` and `disposeRuntime`](../packages/spools/src/server/runtime/index.ts), for scripts and for letting go of the database when the server stops                                                                                                                                                                                             |
| `@swirls/spools/server/*`       | The server's own modules, for code written with Effect. See [Writing server code](server-code.md)                                                                                                                                                                                                                                                    |
| `@swirls/spools/start`          | [The binding to TanStack Start](../packages/spools/src/start.ts): `csrfMiddleware` and `authMiddleware`, for the app's `src/start.ts`                                                                                                                                                                                                                |
| `@swirls/spools/start/client`   | [`startClient`](../packages/spools/src/start-client.ts): the typed client for an app on TanStack Start, which asks the API in-process on the server and over HTTP in the browser                                                                                                                                                                     |
| `@swirls/spools/api/*`          | The handlers of each built-in endpoint, for an app on a web framework to mount in its own routes. [`serveApi`](../packages/spools/src/api/http.ts) in `api/http` is the HTTP API as the handlers of two route files                                                                                                                                  |
| `@swirls/spools/vite`           | [`vercel`](../packages/spools/src/vite.ts): packages an app on TanStack Start for Vercel, for its `vite.config.ts`. See [Deployment](deployment.md#inside-a-tanstack-start-app-on-vercel)                                                                                                                                                            |
| `@swirls/spools/testing`        | [What tests use](../packages/spools/src/testing/index.ts): `run`, `failure`, `installStandIns`, `createFakeStore`, and the `Tokens` and `RateLimiter` stand-ins                                                                                                                                                                                      |
| `@swirls/spools/config-schema`  | [The config's schema](../packages/spools/src/core/config-schema.ts), for checking a `spool.config.json`                                                                                                                                                                                                                                              |
| `@swirls/spools/scopes`         | [The rules of record scopes](../packages/spools/src/core/scopes.ts) as plain functions and types: `ScopeAccess`, `ScopeGrant`, `holdableScopes`, `writeReach`                                                                                                                                                                                        |
| `@swirls/spools/oxlint`         | [Lint rules](../packages/spools/src/oxlint/index.ts) that refuse a server function or endpoint without a handler                                                                                                                                                                                                                                     |
| `@swirls/spools/package.json`   | The package's manifest                                                                                                                                                                                                                                                                                                                               |

The adapters are listed [below](#adapters): `@swirls/spools/auth/*`, `database/*`, `files/*`,
`email/*`, `vault/*`, `agents/*` and `rate-limits/*`.

`defineSpool` takes:

| Option       | Type               |                                                                                                              |
| ------------ | ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `config`     | the config         | Required. The contents of `spool.config.json`                                                                |
| `extensions` | `Extensions`       | Your hooks and handlers                                                                                      |
| `auth`       | `AuthAdapter`      | Required. See [Signing in](auth.md)                                                                          |
| `database`   | `StoreAdapter`     | Required. See [Database](database.md)                                                                        |
| `files`      | `FilesAdapter`     | Without it, files are off                                                                                    |
| `email`      | `EmailAdapter`     | Without it, emails are logged                                                                                |
| `vault`      | `VaultAdapter`     | Without it, no outside tokens are stored                                                                     |
| `agents`     | `AgentsAdapter`    | Without it, workflows are skipped and the assistant is off                                                   |
| `rateLimits` | `RateLimitAdapter` | Without it, rate limits are counted in memory, per instance                                                  |
| `modules`    | `SpoolModule[]`    | The [modules](modules.md) it uses, in order: their hooks run in that order, then yours                       |
| `overrides`  | paths              | What your app replaces of a module's part, by path. See [Modules](modules.md#how-the-parts-are-put-together) |

## `@swirls/spools/extensions`

What `src/app/extensions.ts`, a module's server code and your own endpoints import. Each
function returns a promise and runs with the access of whoever the code runs for:
[record scopes](security.md#record-scopes) and [role access](security.md#role-access) apply,
and `asSystem` lifts both. The source is
[`packages/spools/src/server/extension-api.ts`](../packages/spools/src/server/extension-api.ts).

| For                        | Exports                                                                                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The contract               | `defineExtensions`, and the types `Extensions`, `Hooks`, `Actor`, `RunContext`, `RunResult`, `RunTargetHandler`, `PostNetwork`, `AdNetwork`                           |
| Records                    | `createRecord`, `updateRecord`, `deleteRecord`, `getRecord`, `listRecords`, `countMatching`. Writes run hooks, the timeline and automations                           |
| The timeline, tasks, notes | `addActivity`, `listActivities`, `listTasks`, `createTask`, `updateTask`, `deleteTask`, `listNotes`, `createNote`                                                     |
| Server-kept fields         | `writeKeptFields`: writes `readonly` fields with no timeline line, hooks or automations. See [Extending](extending.md#kept-fields-values-the-server-keeps-for-itself) |
| Whose work it is           | `asSystem`: runs your code as the server itself. `runServer`, for a program written with Effect                                                                       |
| People and connections     | `listStaffUsers`, `findConnections`, `getAccessToken`. See [Integrations](integrations.md)                                                                            |
| Files                      | `filesConfigured`, `recordFolder`, `shareRecordFolder`. See [Files](files.md)                                                                                         |
| Run targets                | `runTarget`                                                                                                                                                           |
| A module's tables          | `moduleTables`: `find`, `first`, `count`, `insert`, `update`, `remove`. See [Modules](modules.md#private-tables)                                                      |
| Live updates               | `changedSince(keys, token?)` for whoever the code runs for, and `changedSinceAs(keys, token, mayRead)` with a check of your own                                       |
| An outside caller          | `bearerToken(headers)`, `verifyToken(token, { authorizedParties })`, `callerAddress(headers)` (`null` when it can't be known), `trustedHops`                          |
| Once-only writes           | `idempotent(request, { caller, keepFor?, bodyLimit? }, work)`, `verifiedCaller(namespace, ...verifiedIds)`, `isVerifiedCaller`                                        |
| Rate limits                | `hitLimit(bucket, key, limit)`, `peekLimit(bucket, key, limit)`, `consumeLimit(bucket, key, amount, limit)`, where `limit` is `{ max, windowMs }`                     |
| Your own secrets           | `sealText(text, owner)`, `openText(sealed, owner)`, `vaultProblem()`. See [Adapters](adapters.md#your-apps-own-secrets)                                               |

The last five rows are what an endpoint for people who are not teammates is built from. See
[Building your own door](extending.md#building-your-own-door).

## Handlers

`@swirls/spools/handlers` has one for each kind of endpoint and server function. Each checks
who is asking before your code runs.

| Handler                             | Who it answers                                                                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `apiRoute(name, answer, options?)`  | An endpoint, for signed-in teammates on the access list. With `{ idempotency: {} }`, a write sent with an `Idempotency-Key` runs once |
| `cronRoute(name, answer, options?)` | A scheduled job's endpoint: needs `CRON_SECRET`, and answers 504 after `limit`                                                        |
| `publicRoute(name, answer)`         | An endpoint that answers anyone: a webhook, or [your own door](extending.md#building-your-own-door). Your code checks who is calling  |
| `staffHandler(name, answer)`        | A server function of an app on TanStack Start, for signed-in teammates on the access list                                             |
| `publicHandler(name, answer)`       | A server function of an app on TanStack Start that answers anyone                                                                     |

An endpoint is added under `routes` in `src/server.ts`:

```ts
const spools = headlessServer({ routes: { '/api/hello': { GET: hello } } })
```

See [Extending](extending.md).

## Adapters

| Import                              | Exports                                          |
| ----------------------------------- | ------------------------------------------------ |
| `@swirls/spools/auth/clerk/backend` | `clerk`, for a Spool with no web framework       |
| `@swirls/spools/auth/clerk`         | `clerk`, for a Spool in an app on TanStack Start |
| `@swirls/spools/auth/better-auth`   | `betterAuth`                                     |
| `@swirls/spools/auth/dev`           | `devAuth`                                        |
| `@swirls/spools/database/postgres`  | `postgres`, `databaseUrl`                        |
| `@swirls/spools/database/pglite`    | `pglite`                                         |
| `@swirls/spools/database/prisma`    | `prisma`                                         |
| `@swirls/spools/files/drive`        | `drive`, `localBlobs`, `s3Blobs`                 |
| `@swirls/spools/files/flashdrive`   | `flashdrive`                                     |
| `@swirls/spools/email/resend`       | `resend`                                         |
| `@swirls/spools/vault/cipherstash`  | `cipherstash`                                    |
| `@swirls/spools/vault/aes`          | `aes`                                            |
| `@swirls/spools/agents/swirls`      | `swirls`                                         |
| `@swirls/spools/rate-limits/memory` | `memoryRateLimits`                               |
| `@swirls/spools/rate-limits/store`  | `storeRateLimits`                                |

[Adapters](adapters.md#what-ships) lists the packages and variables each needs.

## Writing an adapter

`@swirls/spools/adapter` has the [ports, types, and helpers](../packages/spools/src/adapter.ts)
an adapter is made from. [Write your own](adapters.md#write-your-own) has worked examples.

| Port          | Provides                                                                                                   | Adapter type                 |
| ------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `Auth`        | The people on the team and the accounts they sign in with                                                  | `AuthAdapter`                |
| `Store`       | Reading and writing tables                                                                                 | `StoreAdapter`               |
| `FileStore`   | Folders, files, uploads, and downloads                                                                     | `FilesAdapter`               |
| `Email`       | Sending, and reports of delivery                                                                           | `EmailAdapter`               |
| `Vault`       | Sealing and opening tokens                                                                                 | `VaultAdapter`               |
| `Agents`      | Running workflows and the assistant                                                                        | `AgentsAdapter`              |
| `RateLimiter` | Counting requests in a sliding window, and quotas in a fixed one (`hitLimit`, `peekLimit`, `consumeLimit`) | `RateLimitAdapter`           |
| `Tokens`      | Checking a token your front end forwards (`verifyToken`)                                                   | `tokens` on an `AuthAdapter` |

## The `spools` command

Run in a Spool's folder. The scripts in `package.json` call it for you.

| Command                  | What it does                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spools gen`             | Checks `spool.config.json`, with the modules' parts in it, and regenerates `prisma/schema.prisma`, `spool.config.schema.json` and `src/spool.types.ts`, then emits Prisma's contract (`--no-emit` leaves that step out). Lists every key of the config that nothing reads, a removed one with what became of it, and `--prune` takes them out of the file |
| `spools init`            | First run: names the Spool, sets who may use it, writes `.env` with fresh secrets                                                                                                                                                                                                                                                                         |
| `spools stats`           | Recomputes the last activity, last contact, and next task dates on every record                                                                                                                                                                                                                                                                           |
| `spools db`              | [Check, migrate or verify an isolated database](deployment.md#database-release-gate)                                                                                                                                                                                                                                                                      |
| `spools harden`          | Takes Supabase's Data API roles off the tables, and fails if row-level security is off anywhere                                                                                                                                                                                                                                                           |
| `spools scopes backfill` | Gives the rows that hang off records their record's scope. Run after every change to `scopes.objects`. See [Security](security.md#record-scopes)                                                                                                                                                                                                          |
| `spools modules`         | Lists what each module adds                                                                                                                                                                                                                                                                                                                               |
| `spools rules [object]`  | Lists the records that already break a `unique` rule, by id. Exits 1 while any do. Run before `db:push` or `db:plan`. See [Database](database.md#uniqueness-rules)                                                                                                                                                                                        |
| `spools timeline redact` | Rewrites old timeline lines that name records of an object someone is now kept from. See [Roles](roles.md#access)                                                                                                                                                                                                                                         |
| `spools keys`            | `create --name <name> --as <email> [--read-only] [--days <n> \| --never-expires]`, `list`, `revoke <id>`: API keys for scripts and services that call the HTTP API. See [Front ends](front-ends.md#api-keys)                                                                                                                                              |
| `spools plan`            | `prisma migration plan`, once the `db` ref is known to be where the migrations on disk end. Stops, and says what to pass as `--from`, when a plan would start from an older state. It is what `bun run db:plan` runs. See [Deployment](deployment.md)                                                                                                     |
| `spools check-client`    | Fails if server code reached a front end's browser bundle. Run it after the front end's build                                                                                                                                                                                                                                                             |

A new Spool's `package.json` has a script for most of them: `gen`, `init`, `db:harden`,
`db:stats`, `db:scopes`, `db:rules`.

`check-client` reads `dist/client`, and `.vercel/output/static` after a Vercel build. To
check another folder, name it: `spools check-client build/public`.
