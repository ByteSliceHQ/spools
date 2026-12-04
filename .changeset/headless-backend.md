---
'@swirls/spools': minor
'@swirls/create-spools': minor
---

A Spool can run headless: the CRM's server with no interface, behind a front end of your own.

- **Operations.** Everything the CRM does for whoever asks is now defined once, as an
  operation (`@swirls/spools/operations`). The interface's server functions run them, and
  so does everything below.
- **The HTTP API.** `httpApi()` from `@swirls/spools/http` is one `Request` to `Response`
  handler that answers every operation at `POST /api/v1/<name>`, on any server. Whoever
  calls is checked as in the interface: the access list, record scopes and role access all
  apply. A caller is known by the session cookie on the same site, or by a sign-in token
  sent as a bearer token, which is taken only from the front ends you name.
- **A typed client.** `createClient` from `@swirls/spools/client` knows every operation by
  name, what it takes and what it answers.
- **Your objects, typed.** `spools gen` writes `src/crm.types.ts` from the config, and
  `createClient<Crm>()` then knows every field: `crm.records('deals').create({ ... })`.
  `GET /api/v1/openapi.json` describes the API as OpenAPI 3.1.
- **API keys.** `spools keys create --name ... --as <email>` makes a key for a script or a
  service, once the server says it takes keys (`keys: true`). It acts as that teammate,
  with their access and no more, can be read-only, and ends after 90 days unless you say
  otherwise. What is kept is sealed by the vault: the hash of the key and what
  it may do, so neither reading the table nor writing to it yields a working key. A Spool
  with no vault has no keys.
- **In a TanStack Start app.** `serveApi` from `@swirls/spools/api/http` mounts the API
  as two route files, `startClient` from `@swirls/spools/start/client` is the typed client
  that asks the API in-process on the server and over HTTP in the browser, and
  `createQueries` from `@swirls/spools/query` gives every operation as query and mutation
  options for TanStack Query. A new Spool serves the API at `/api/v1`. To have it in an
  existing one, add `src/routes/api/v1.ts` and `src/routes/api/v1.$.ts`
  (docs/upgrading.md).
- **CipherStash is the vault.** `@swirls/spools/vault/aes`, `VAULT_KEY` and `VAULT_OLD_KEYS`
  are removed. `vault: cipherstash()` seals everything a Spool keeps secret, and a production
  server does not start without the `CS_*` variables. Without them outside production a
  stand-in seals with a key that is in the source, which protects nothing and which a server
  with CipherStash does not open.
- **A headless server and template.** `headlessServer()` from `@swirls/spools/headless`
  answers everything a Spool answers except pages, with no TanStack Start, and
  `bun create @swirls/spools my-crm --headless` starts a Spool that is only that.
- **Clerk without TanStack Start.** `clerk()` from `@swirls/spools/auth/clerk/backend` reads
  the session from the request with Clerk's backend SDK. It takes a session cookie only
  from the front end at `APP_URL`, or the origins in `clerk({ authorizedParties })`.
- **Better Auth in an app.** `betterAuth({ bearer: true })` lets a phone or desktop app
  carry its session as a bearer token, handed over in a `set-auth-token` header at sign-in.
- **Answers in the API's description.** The reference and the OpenAPI document say what the
  record operations answer, not only what they take.
- **No web framework on the server's side.** Nothing but `@swirls/spools/start` and the
  server functions imports TanStack Start, and React and TanStack are now optional peer
  dependencies. See [Headless](https://spools.codes/docs/headless).

This version changes the tables: it adds `api_keys`. After updating run `bun run crm:gen`,
then `bun run db:push` or your migration.

Things to know for an app that uses the interface:

- `spools gen` now also writes `src/crm.types.ts`. Commit it, and add it to what your
  formatter, linter and any generated-files check in CI leave alone or look at.

- The spans of server functions are named after their operations now (`records.get` where
  it was `crm.getRecord`). A dashboard or alert that reads span names needs the new ones.
- **Clerk checks which front end a session was issued to.** On a production server
  `clerk()` takes a session only from the origin of `APP_URL`. If people use the CRM at
  another address as well, name them all with `clerk({ authorizedParties: [...] })`.
- With Better Auth, a sign-in link opened from another site signs nobody in.
- A write repeated with its `Idempotency-Key` by someone whose access has changed since is
  answered with its status and `Idempotent-Body: withheld`.
- The request middleware moved from `src/server/middleware.ts` to `src/start.ts` inside
  the package. Apps import it as `@swirls/spools/start`, which is unchanged.
