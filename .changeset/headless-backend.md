---
'@swirls/spools': minor
'@swirls/create-spools': minor
---

Spools is headless. It is the backend for custom business software, behind an HTTP API, and draws nothing: the
front end is yours, on any framework.

**Removed.** The interface a Spool came with is gone, with everything that existed only to
describe it:

- The pages, views and components (`@swirls/spools/pages/*`, `ui/*`, `theme.css`,
  `auth/*/ui`), the framework's own server functions, and the starter's `src/routes`,
  `src/spool.ui.ts`, `vite.config.ts` and build.
- Layouts (`ui` in `spool.config.json`, `spools ui`), in-app guides (`guides`,
  `@swirls/spools/guides`, the `guide_progress` table) and alerts.
- A module's browser half, routes, guides and sections.
- From the config: an object's `icon` and `sections`; a view's `type`, `columns`, `groupBy`
  and stored calculations (a view is now a named filter and sort, and `records.list` takes
  `pageSize`, `fields` and `calculations`); a role's `record`, `hide` and `home.create`;
  `home.create`, `home.counts` and `home.links`; `assistant.greeting` and
  `assistant.suggestions`.
- `bun create @swirls/spools --headless`: there is one template, and it is headless.
- Starting without a vault's keys. A production server does not start without the `CS_*`
  variables (`vault: cipherstash()`) or `VAULT_KEY` (`vault: aes()`), and on your own
  machine a stand-in seals until they are set.

**What a Spool is now.**

- **Operations.** Everything a Spool does for whoever asks is defined once, as an operation
  (`@swirls/spools/operations`).
- **The server.** `headlessServer()` from `@swirls/spools/headless` answers the API and
  every endpoint a Spool has (sign-in, files, the assistant, webhooks, cron), with no web
  framework, and takes `routes` for endpoints of your own. A new Spool's `src/server.ts` is
  that, and `bun run dev` serves it with no build.
- **The HTTP API.** `httpApi()` from `@swirls/spools/http` answers every operation at
  `POST /api/v1/<name>`, on any server, and describes itself at `GET /api/v1` and as OpenAPI
  3.1 at `/api/v1/openapi.json`. A caller is known by the session cookie on the same site, a
  sign-in token from a front end you name, or an API key. The access list, record scopes,
  role access and record rules apply to every one of them.
- **API keys.** `spools keys create --name ... --as <email>` makes a key for a script or a
  service, once the server says `keys: true`. It acts as that teammate, can be read-only,
  and ends after 90 days unless you say otherwise. What is kept is sealed by the vault.
- **A typed client.** `createClient<SpoolObjects>()` from `@swirls/spools/client` knows every
  operation and, through the `src/spool.types.ts` that `spools gen` writes, every field of
  your objects.
- **Query options.** `createQueries` from `@swirls/spools/query` gives every operation as
  query and mutation options for TanStack Query.
- **React hooks.** `useListState`, `useRecordForm` and `useRelationSearch` from
  `@swirls/spools/react` hold the state of a list, a record's form and a relation picker,
  and draw nothing. The rules they are made of are in `@swirls/spools/state`, for any
  framework.
- **In a TanStack Start app.** `serveApi` from `@swirls/spools/api/http` mounts the API as
  two route files, `startClient` from `@swirls/spools/start/client` asks it in-process on the
  server and over HTTP in the browser, and `staffHandler` from `@swirls/spools/handlers` checks
  who is asking in your own server functions. `examples/tanstack-start` is a small front
  end that uses all of it.
- **Clerk without TanStack Start.** `clerk()` from `@swirls/spools/auth/clerk/backend` reads
  the session from the request with Clerk's backend SDK.
- **Better Auth in an app.** `betterAuth({ bearer: true })` lets a phone or desktop app
  carry its session as a bearer token.
- **Where your front end is.** `frontEnd` in `defineSpool` says where its sign-in,
  integrations and unsubscribe pages are, for the few answers that send a browser to one.
  Without an unsubscribe page the server answers the link in an email itself.
- **Routes that check who is calling.** `headlessServer` refuses to start with a route
  whose handler was not made with `apiRoute`, `cronRoute` or `publicRoute`.
- **More in the answers.** `marketing.get` answers the tag report with install code and each
  ad's click rate and costs, `files.startUpload` takes a `contentType`, and
  `@swirls/spools/state` has the search matching and the marketing checks.

**Renamed.** The names that said `crm` say `spool`: `spool.config.json`, `src/spool.types.ts`,
`bun run gen`, `defineSpool({ config })`, `spoolConfig()`, `SpoolConfig`, `staffHandler`,
`StaffUser`, `SpoolRecord` and the rest, and `spool_event` and the `spool_*` workflows in
`.swirls` files. [Upgrading](https://spools.codes/docs/upgrading) has the whole list.

**Built-in modules.** Email sequences, mailbox and calendar sync, marketing and contact
tracking are modules now, from `@swirls/spools/modules`. A Spool has each only when it lists
it: add `modules: [sequences, mailbox, marketing, contactTracking]` to `defineSpool` to keep
all four. Without one, its tables are not made, its operations and routes are not there, and
its part of the config is refused. `session.get` answers the ones listed as `features`.

This version changes the tables: it adds `api_keys`, and removes `guide_progress` and the
`type` column of `saved_views`. After updating run `bun run gen`, then `bun run db:push`
or your migration. See [Upgrading](https://spools.codes/docs/upgrading).
