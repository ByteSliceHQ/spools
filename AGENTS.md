# Agent instructions

## Commits

Every commit must follow the [Conventional Commits](https://www.conventionalcommits.org/)
specification:

```text
<type>(optional-scope): <imperative summary>
```

Use one of these types: `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`,
`revert`, `style`, or `test`.

- Keep the summary concise, lowercase, and free of a trailing period.
- Use `feat` for new user-facing behavior and `fix` for user-facing bug fixes.
- Use `!` before the colon and a `BREAKING CHANGE:` footer for breaking changes.
- Do not create commits such as `Update files`, `WIP`, or `Release package`.
- Give pull requests a Conventional Commit title so squash merges remain compliant.
- Run the repository's verification commands before committing.

## The repository

This repository is a framework, an app that uses it, and the website. The framework is
`packages/spools` (`@swirls/spools`): the backend for custom business software, of which a CRM is the first. It is the backend alone, behind an
HTTP API, and draws nothing. A front end is an app's own, on any framework.
`apps/starter` is a working Spool: a config-driven Spool's server, where the framework is
developed. `packages/create-spools` makes a new app from it. `examples/tanstack-start` is a
small front end on a Spool. `apps/docs` is the website, whose documentation is `docs/`.
Stack: Bun, Effect, and whichever services the Spool chose. This file is the map for
coding agents. Read `docs/architecture.md` first.

In the rest of this file `P` is `packages/spools/src`, and a path that starts with `src/`,
`swirls/`, `prisma/` or `spool.config.json` is in `apps/starter`.

## Golden rules

- **The Spool is defined by `spool.config.json`.** Objects, fields, views (a named filter and
  sort), actions, automations and campaigns live there (contract:
  `P/core/config-schema.ts`, docs: `docs/configuration.md`). After editing it, run
  `bun run gen`. Plan migrations before pushing to a verified disposable local database.
  Use the database release gate in docs/deployment.md for deployments. Never hand-edit
  `prisma/schema.prisma`, `prisma/schema.json`, `prisma/schema.d.ts`,
  `spool.config.schema.json` or `src/spool.types.ts`: they're generated, and CI fails if they drift.
- **A Spool chooses its services in `src/spool.server.ts`** (`defineSpool`). The framework asks for **ports** (`Store`, `Auth`,
  `FileStore`, `Email`, `Vault`, `Agents`, `RateLimiter`, and `Tokens`, which an auth
  adapter may also give) and never imports an adapter, a vendor's SDK or the app: lint refuses
  it. Adapters are in `P/adapters/<port>/<name>` (`docs/adapters.md`). Feature sets a Spool
  plugs in are `modules` in the same file (`docs/modules.md`).
- **Built-in features are opt-in modules.** Email sequences, mailbox and calendar sync, marketing
  and contact tracking (`FEATURES` in `P/core/features.ts`) are modules from
  `@swirls/spools/modules` (`P/modules.ts`), and a Spool has each only when it lists it
  (`spool().features`). A feature's tables are `featureTables` in `P/server/store/tables.ts`, its
  operations say `feature`, its routes in `P/headless.ts` and tools in `P/server/tools.ts` name
  it, and its schedule starts in `P/server/entry.ts` only when it is on. Code that works for
  another feature asks `hasFeature` (`P/server/features.ts`) before it touches one's tables,
  and iterates `presentSystemTables()`, never `systemTables`. The starter lists all four, which
  is what makes it a CRM. Tests: `tests/integration/features.test.ts`, on a Spool with one.
- **Extend, don't patch.** App-specific server code goes in `src/app/extensions.ts`
  (handlers, hooks, run-target kinds, email transport, integration providers, the file
  layout). Only change `packages/spools` when adding a framework capability.
- **Write through `P/server/service.ts`** (`createRecord`, `updateRecord`,
  `deleteRecord`): it runs hooks, the timeline and automations. `records.ts` is the raw
  data layer underneath; use it directly only for reads and activities.
- **The database is the `Store`** (`docs/database.md`): `find`, `first`, `count`,
  `insert`, `update`, `remove` over tables (`P/server/store/tables.ts`, an object's from
  `objectTable(key)`), with conditions from `P/server/store/query.ts`. No SQL, no ORM.
  `update` checks and changes in one step and says how many rows it changed. For the
  first few rows of each of many groups, `find` takes `perGroup`: never one query for
  each row of a page. Anything new must work on every store: run the integration tests
  on each (`TEST_STORE`).
- **Spools draws nothing.** No page, component, stylesheet or layout belongs in the
  framework, and nothing in the config says how anything looks. What a front end needs is
  an operation's answer, or state with no markup in `P/react.ts` over pure rules in
  `P/core/*.ts` (published as `@swirls/spools/state`). docs/front-ends.md
- **Everything a Spool does for whoever asks is an operation** (`P/server/operations`),
  answered by the HTTP API. Every `/api` handler uses a route adapter (`apiRoute`,
  `cronRoute`, `publicRoute`, `toolRoute`) from `P/server/runtime/boundary.ts`, and an
  app's own server function is `staffHandler(...)`, which checks the session and the
  allowlist.
- **Server code is written with Effect** (docs/server-code.md). Export
  `Effect.fn("module.name")(function* () { ... })`, fail with a typed error from
  `P/server/runtime/errors.ts` (its `message` is what staff read), and read env through
  `Config`. Lint refuses the old way (promises, `throw`, `fetch`, `process.env`)
  everywhere but the few files `.oxlintrc.json` leaves out. Effect never goes in code a
  browser loads (`P/core/**`, `P/react.ts`, `P/client.ts`, `P/query.ts`) or `src/app/**`.
- **The app's config and extensions come from the Spool** (`spool()`, `spoolConfig()`,
  `getObject(key)` in `P/server/spool.ts`), read when they are used. There is one Spool
  per process.
- **Agents never touch the database.** Workflows and the assistant call the tool API
  (`P/server/tools.ts`). Add a capability there, then a tool workflow in
  `swirls/assistant.swirls`.
- **An endpoint is handlers in `P/api/<name>.ts`**, given its address in `routes` in
  `P/headless.ts`. An app on TanStack Start mounts the same handlers in its own route
  files, so a new endpoint gets a line in the changeset telling those apps to add it.
- **Code a browser loads imports `P/core/naming.ts` for helpers**, not `config-schema.ts`
  (which pulls Zod and the whole config schema into a front end's bundle). Type-only
  imports are fine.
- **System columns.** Every object's table has `createdAt`, `updatedAt`,
  `createdBy`, `lastActivityAt`, `lastContactedAt` and `nextTaskDue`
  (`SYSTEM_COLUMNS` in `P/core/filters.ts`). They can be shown, sorted and
  filtered, not edited, and their names can't be used as field keys.
- **System tables** are described in `P/server/store/tables.ts`, not the config. They
  aren't Spool objects: no hooks or automations, and an object whose table would be one of
  them (`tasks`, `notes`, `activities`) is refused. An adapter may add its own (`tables`), which must not depend on the environment.
- **Timeline summaries are sentence fragments** that follow the actor's name
  ("changed Stage to Won", "added a note: Pricing call"): lower-case, no full stop.
- **Single business per deployment**, deny-by-default `access` allowlist. Everyone on it
  reaches every record unless the config gives a role `access` (role access, below) or has
  `scopes` (record scopes: `P/core/scopes.ts`, docs/security.md#record-scopes). With scopes
  every store is behind the guard in `P/server/store/scope.ts`, which narrows each call to the
  scopes of whoever the request is for (`CurrentAccess`). Don't work around it: code with
  nobody signed in (a cron route, a schedule, a script) runs inside `asSystem(...)` or it is
  refused a scoped table, and a new store method doesn't build until it says what it does
  about scopes. The file store is checked separately, in `P/server/files.ts`. Anything the
  server does outside its database (an email, a workflow, the app's own code, the file store)
  comes after the check that says who may: `mustWrite` in `P/server/scopes.ts` and role
  access's `mustEdit` (`P/server/object-access.ts`) for a record, `folderInReach` for a folder
  (it asks both). `packages/spools/tests/unit/effects-after-checks.test.ts`
  lists every such place and fails for one that is new or checks late. A row that hangs off a
  record carries a copy of its record's scope, which is stale after a change to
  `scopes.objects` until `spools scopes backfill` (`P/server/scope-backfill.ts`). A scope a
  resolver says someone holds counts only when it is one of this Spool's (`holdableScopes` in
  `P/core/scopes.ts`; every resolver is behind `Scopes.holdable`), and someone who can change
  no record changes nothing that is the whole business's either: a write to Marketing or to a
  shared connection starts with `mustChange` (`P/server/scopes.ts`). What a front end
  offers someone is `writeReach` in `P/core/scopes.ts` and `pageReach` in `P/core/reach.ts`
  (pure, in `@swirls/spools/state`). That is for the front end's sake only: the guard is
  what refuses.
- **Encryption:** fields marked `"encrypted"` are stored as plaintext because
  `@cipherstash/stack-prisma` 1.2.1 only supports Prisma Next 0.17, not Prisma 8.
  `gen` warns about each one. Don't remove the markers.

- **Record rules and role access are the data layer's.** An object's `unique`, `lock` and
  `appendOnly` and a field's `immutable`, `readonly`, `audit` and `untrusted`
  (`P/core/rules.ts`, pure; config keys in `P/core/rules-schema.ts`) are enforced in
  `P/server/records.ts` through `P/server/record-rules.ts`, for every caller, and `readonly` and
  `audit` in `P/server/service.ts` (a person's write is one with an `actor`; `null` is the
  server). A uniqueness rule is a (partial) unique index on every store and refuses with
  `Conflict`, never a `DatabaseError`. Role `access` is `CurrentObjectAccess`
  (`P/server/object-access.ts`), set by the boundary for a person and from `assistant.deny` for
  the tool API, and carried into the app's promise code as scopes are (`fromHook`, `runServer`): anything new that reads records, or rows hung off them, checks it (`mustSee`,
  `mustEdit`, `seen`); a denied object is "not found". A front end hides what either
  refuses (`fieldEditable`, `pageReach`), for its own sake only.
- **`asSystem` is what marks the server's own work.** Both forms (the Effect one in
  `P/server/scopes.ts`, the promise one in `P/server/extension-api.ts`) set `SystemWork`
  (`P/server/runtime/access.ts`), which is carried into the app's promise code with the rest.
  It lifts record scopes and role access, and it alone deletes a record a `lock` or a
  `parentLock` holds (`deleteRecord` in `P/server/records.ts`): a person, the assistant and code
  with nobody said are refused. Writing with `actor: null` is a different thing: it says no
  person is to be put down for the change (which lets a `readonly` field be set), and lifts
  nothing. Never read "no actor" as "the system".

## Where things go

- **Spool object, field, view, action, automation, campaign.** `spool.config.json` → `bun run gen` → review the schema and plan migrations
- **App-side action handler (`"run": "local:<name>"`).** `handlers` in `src/app/extensions.ts`
- **Record lifecycle logic (validate, react to changes).** `hooks` in `src/app/extensions.ts`
- **New run-target kind (`"run": "<kind>:<name>"`).** `runTargets` in `src/app/extensions.ts`
- **A feature set as a module (objects, code, private tables, settings).** The contract is `P/core/modules.ts` (`defineModule`, `defineModuleSettings`, `moduleTable`; published as `@swirls/spools/module`); how modules and the app are put together, and every clash refused, is `P/core/compose.ts`, called by `defineSpool` (`P/server/spool.ts`), so the server and `spools gen` agree. Modules are listed in `modules` in `src/spool.server.ts` (order is hook order, the app's last), their settings under `modules.<name>` in `spool.config.json`. The app replaces a module's part only through `overrides` in `defineSpool`. Private tables are read and written with `moduleTables` (`P/server/extension-api.ts`), never as Spool objects. `spools modules` (`P/cli/modules.ts`) lists what each module contributes. A module's own endpoint is handlers the app names under `routes` in `headlessServer`. Example and tests: `examples/modules/approvals`, `packages/spools/tests/unit/modules.test.ts`, `tests/integration/modules.test.ts`; docs/modules.md
- **New field type.** `P/core/field-types.ts` (compiler lists what's missing), and what a form does with it in `P/core/record-state.ts`
- **Pipelines: dependent select options (`dependsOn`, `when`), win `probability`.** Rules in `P/core/options.ts` (no Zod, shared by server and client); enforced on every write in `P/server/records.ts`
- **Swirls workflow (`"run": "swirls:<name>"`).** `swirls/<name>.swirls`, root `inputSchema: spool_event`; validate with `swirls doctor`. Started by `Agents.executeWorkflow` (the port `P/server/runtime/agents.ts`; the Swirls adapter `P/adapters/agents/swirls`: workflow ids cached a minute, the `agentsRead`/`agentsRun` policies; a start is never retried)
- **Assistant capability.** A tool in `P/server/tools.ts` (each returns an Effect; a typed failure reaches the agent as `{ ok: false, error }`), served by `toolRoute` at `/api/swirls/tools/*`, + a tool workflow in `swirls/assistant.swirls`
- **The assistant's chat.** Pure helpers (chat groups, titles, tool steps, linked records) `P/core/assistant.ts`; operations `P/server/operations/assistant.ts`; the streaming endpoint `P/api/assistant-stream.ts`. The agent engine keeps the chats; the server side gets one only through `Agents.chat` (`P/server/runtime/agents.ts`). Its name, and what it is denied: `assistant` in `spool.config.json`. docs/swirls.md#the-assistant
- **The agent engine (`"run": "workflow:<name>"`, the assistant).** The `Agents` port (`P/server/runtime/agents.ts`) has two adapters, and neither is the only one: Swirls (`P/adapters/agents/swirls`, hosted) and eve (`P/adapters/agents/eve`, an agent the app's owner runs). The eve adapter starts a workflow as a session whose first message names it, keeps whose chat is whose in its own table (`eve_chats`: eve has no such record, so a chat is checked there before the agent is asked), and turns eve's events and messages into the AI SDK's in `translate.ts` (pure). Its tests replay a turn recorded from a real agent (`tests/fixtures/eve/turn.ndjson`): record a new one from an agent on eve's `mockModel` when the stream version changes, never write one by hand. docs/eve.md
- **Email sequences (campaigns).** When each email is due, and sending hours, in `P/core/sequences.ts` (pure). The engine is `P/server/campaigns.ts`: an enrolment is a row in `sequence_runs`, and `tick` sends what is due. `startSequences` forks `sequenceSchedule` (a tick now, then once a minute) on a server that stays up; on a serverless host a cron job calls `/api/cron/sequences` (`P/api/sequences.ts`). Nothing is kept in memory or on disk. A run is taken with one `Store.update` that checks and changes it (`hold`), never by reading then writing, or two ticks send the same email. Every send carries an `idempotencyKey`, and only a send that has one is retried (the `resend` policy). Transport: the app's `email.send`, else the `Email` port (`P/server/runtime/email.ts`); templates, unsubscribe tokens and suppression in `P/server/email.ts`; unsubscribing in `P/server/operations/email.ts`. Tests replace `Email` and `Sequences` (`P/server/sequences.ts`) through `installStandIns`; docs/campaigns.md
- **What a front end is built on.** The typed client `P/client.ts`; query and mutation options `P/query.ts`; React hooks that hold state and draw nothing `P/react.ts` (`useListState`, `useRecordForm`, `useRelationSearch`), over pure rules in `P/core/list-state.ts`, `P/core/record-state.ts`, `P/core/links-form.ts` and `P/core/reach.ts`, published together as `@swirls/spools/state` (`P/state.ts`). `createClient` marks, in types only, which objects it was made for (`MadeFor`), which is how `createQueries` knows them. Tests: `tests/unit/client.test.ts`, `query.test.ts`, `react.test.ts`, `list-state.test.ts`, `record-state.test.ts`. A working one: `examples/tanstack-start`. docs/front-ends.md
- **Pages the server sends a browser to.** It draws none, and knows where three of the front end's are: `frontEnd` in `defineSpool` (`P/server/front-end.ts`: `toPage`, `pageFrom`). Never write a front end's address into a handler. The link in an email is answered by `P/api/unsubscribe.ts` when the front end has no page for it. An app's route under `routes` in `headlessServer` must be made by a route adapter (`madeByAdapter` in `P/server/runtime/boundary.ts`), or the server does not start
- **Saved views, calculations over a list.** `P/server/views.ts`. A view is a named filter and sort (`{ id, label, sort, filters }`); `records.list` reads through the view a request names and through none when it names none (never the first view: `namedView` in `P/server/operations/workspace.ts`), and says under `dropped` the filter conditions it did not apply (`droppedFilters` in `P/core/filters.ts`); which columns, cards or totals a list shows is the front end's, asked for with `fields` and `calculations` on `records.list`
- **Reading many records cheaply.** Lists ask for related records by title only (`relations: "titles"` in `listRecords`) and for the fields they show only (`fields`); look up many titles with `recordTitlesOf`, never one `getRecord` per row. On Vercel or another serverless host (`config.serverless`), `/api/cron/warm` keeps the function from going cold (docs/deployment.md)
- **Logged calls and meetings, team activity report.** Kinds, outcomes, date ranges and the per-person counts in `P/core/activity.ts` (pure, shared); storage and queries in `P/server/workspace.ts`
- **Teammates' mail and calendar, sending from their mailbox.** Through the Google or Microsoft account they sign in with (the auth provider keeps its tokens) and any mailbox they connected on the Integrations page. Scopes and what they allow in `P/core/mailbox.ts` (pure, shared); sign-in accounts and the auth provider's tokens through the `SignIns` service (`P/server/sign-ins.ts`); accounts from both sources, tokens, provider calls (the `mailApi` policy: reads retried on 429/5xx with `Retry-After`, sends never repeated) and sending in `P/server/mailbox.ts`; provider readers (Gmail, Graph), matching addresses to records, `ingest` and the schedule (`syncSchedule`, a fiber started by `startSync` in `src/server.ts`) in `P/server/sync.ts`; cron entry `P/api/mail-sync.ts`; operations `P/server/operations/mailbox.ts`. Synced activities carry `externalId` and go through `addActivityOnce`; docs/mailbox.md
- **Files.** Folders and files over the `FileStore` port (`P/server/runtime/files.ts`), whose adapters are `P/adapters/files/*`. Names and limits in `P/core/files.ts` (pure, shared); breadcrumbs, listing, record folders (`record_folders`), uploads (`file_uploads`) and the library in `P/server/files.ts`; operations `P/server/operations/files.ts`; handlers `P/api/file.ts`, `P/api/upload.ts`. An object opts in with `files: { folders, under }`; top-level `files` names the shared library. Tests of the FlashDrive adapter use ``createFakeStore`from`@swirls/spools/testing` (`P/testing/fake-file-store.ts`)`; an app's hooks reach record folders through `@swirls/spools/extensions`; docs/files.md
- **Accounts teammates connect (more mailboxes, other services).** OAuth flow, token refresh and the built-in Google and Microsoft providers in `P/server/integrations.ts`; tokens are sealed by the `Vault` port (`P/server/runtime/vault.ts`; no plaintext fallback), whose adapters are CipherStash (`P/adapters/vault/cipherstash`, the one a new Spool starts with) and AES under a key the app keeps (`P/adapters/vault/aes`, `VAULT_KEY`): a production server does not start without its vault's variables, and outside production without them `P/adapters/vault/stand-in.ts` seals with a key that is in the source (`vaultFor` and `aesVaultFor` say which), so a new vault adapter does the same and never seals with nothing or stores plaintext; token exchange and refresh go through `HttpClient` with the `oauth` policy. Handlers `P/api/integration-*.ts`, operations `P/server/operations/integrations.ts`. An app adds a provider under `integrations` in `src/app/extensions.ts` and gets tokens from `getAccessToken` in `@swirls/spools/extensions`. A connection is its teammate's own unless its provider says `shared: 'team'` or `shared: 'group'` (with `groups`, and `canManage` for who may connect and disconnect): the row says whose it is (`shared`, `groupKey`), its tokens are sealed for that (`ownerOf`), the signed `state` carries it (`readState`), and nothing about a shared connection may depend on its connector still being on the access list. Who may use one is decided in one place (`usableBy`), who may manage one in another (`mayManage`), and what a front end is sent is built in `connectionsOverview`. A token renewal runs beside whoever asked for it (`tokenOnce`), never inside their request: a request is interrupted when its browser goes away, and a renewal must finish. Tests use `Vault.layerTest` through `installStandIns`; docs/integrations.md
- **Marketing: the website's tags, social posts, ad results.** Set up under `marketing` in `spool.config.json`. Tags (how each is found in a page, its install code), post limits and UTM parameters in `P/core/marketing.ts` (pure, shared). The engine is `P/server/marketing.ts`: the site scan (the `website` policy), posts (`marketing_posts`) and ad results (`marketing_ads`). Networks are a registry (`P/server/marketing-networks.ts`): the built-in ones (linkedin, x, facebook; meta, google) call each API through `HttpClient` with the `marketingApi` policy (reads retried, a post never), and an app adds or replaces one under `marketing` in `src/app/extensions.ts`. A network gets its token from the environment or from a teammate's connection (`accessToken`); the OAuth providers for the built-in ones are in `P/server/marketing-providers.ts` and are offered for connecting only while the config uses them. A channel or ad account is reached `direct` (that code) or `via: "swirls"` (`publish_<network>` / `ads_<network>` through `Agents.executeWorkflow`, answered by the tools `post_result` and `save_ads`); `site_profile` is always a workflow. A post is taken with one `Store.update` (`hold`) and never sent twice: a `NetworkFailure` that is `uncertain` leaves a note to look at the channel first. Scheduling and publishing are operations only (`P/server/operations/marketing.ts`): the tool API can draft and nothing more. `tick` publishes what is due (`startMarketing`, or `/api/cron/marketing` on a serverless host). Tests replace `MarketingSource` (`P/server/marketing-source.ts`), `Agents` and `fetch` through `installStandIns`. Workflows: `swirls/marketing.swirls` (`site_profile`) and `examples/swirls/marketing-networks.swirls` (every network, for `via: "swirls"`); docs/marketing.md
- **Tasks, notes, favourites, reports, CSV export.** `P/server/workspace.ts` + `P/server/operations/workspace.ts`; CSV parsing in `P/core/csv.ts`
- **Choosing a related record.** A picker searches the server as someone types (`searchTitles` in `P/server/records.ts`, the operation `records.searchTitles`; the hook `useRelationSearch` in `P/react.ts`); never send a front end the list of records a relation could point at. A value known only by its id gets its title from `titles` when the answer has it (a list sends the ones its filters name) or from `records.titles`. CSV import matches names on the server (`matchTitles`)
- **Many-to-many relations (`"type": "relations"`).** A field with no column: its links are rows of a table of their own, described in `P/server/store/objects.ts` (`linkTables`, `linkSide`: which column is this record's, which the other's, and the relation from the object's table to its links). Names, limits and which side owns the table (the one without `inverse`) in `P/core/links.ts` (pure, shared). Only `P/server/records.ts` reads and writes links (`withLinks`, `writeLinks`, `removeLinks`), through the store with ordinary conditions. `withLinks` reads the links of a whole page in two reads for each field, however many links a row has: a count for each row, then the first of each row's with `perGroup` (never one read for each row); `changeRecord` says what a write linked and let go, which `service.ts` puts on the timeline. Written as `<field>Ids`: a list replaces the set (refused when the record holds more than a read shows), `{ add, remove }` changes it, and a form always sends the second (`P/core/links-form.ts`, pure: the change a form sends, and whether a picker knows a record is held; `useRecordForm` uses it). A write to links happens with its records held, always in the one order (`holdRecords`, over `inHoldOrder` in `P/server/store/hold.ts`: by table name, then id), which is what keeps two changes to the same links from deadlocking or writing a pair twice. A change holds its record and the records it names (`holdRecord`), a new record holds the records it names before it is made, and a delete holds its record. Links whose other end is not held are held themselves, after the records and before the first link is written (`holdLinks`: links tables by name, a table's rows by id, all of a change's fields together): the ones a list that replaces lets go of, and every link of a record being deleted. Never write a link first and hold a record after, never hold one end and then the other, and never hold or write links field by field in the order an object has its fields. Their tests run on a Spool of their own (`packages/spools/tests/support/relations-spool.ts`), which on Postgres needs `bun run db:push:relations` first. Filters (`anyOf`, `allOf`, `noneOf`) compile to `related` conditions in `P/server/filter-query.ts`. A field key must never reach a store `select`, order or `where` unless its type has a column (`fieldTypes[type].column`)
- **Links under record scopes, and the order rows are held in.** A links table with a scoped object at either end is marked `scope: { kind: 'link' }` (`P/server/store/objects.ts`) and has no scope column: the guard (`P/server/store/scope.ts`) narrows it through its two relations, so a link is read by whoever reads each scoped record it joins and written by whoever writes them, never joins two scopes, and blocks a move or a delete that would leave it across scopes or remove it out of the caller's reach. Read and write links through `records.ts` as before; nothing there checks scopes itself. Rows are held in one order (`inHoldOrder` and `holdAll` in `P/server/store/hold.ts`): records by table name and then id, then rows of links tables by table name. `holdRecords` and `holdLinks` in `records.ts` and the guard's own holds all go through it, and anything new that holds rows of more than one table must too: there is no second implementation. With scopes, what a change names includes the scoped records its relation fields point at (`namedBy`). A `find` with `perGroup` is narrowed like any other: the scope is in the condition, and the backend cuts each group after it. Only a database adapter touches what is under the guard (`sqlBackend`, `findWith`, `rowsOf`): `packages/spools/tests/unit/scopes.test.ts` fails if framework code imports them. A line on a shared record's timeline counts scoped records and never names them (`namesOutOfScope` in `P/server/service.ts`). Tests: `packages/spools/tests/integration/scopes-links.test.ts`, on the fixture `tests/fixtures/scoped.config.json` (run `bun run test:scopes:gen` in `packages/spools` after changing it). docs/security.md#record-scopes
- **Laws.** A promise of the data layer checked as an oracle, in `packages/spools/tests/laws/<name>.law.ts` (TanStack Oracles: a law with its authority in `docs/`, generated histories, a model written from the docs alone that never reads the server's answer, a driver on a real Spool from `tests/laws/world.ts`, the states a history must enter, and calibrations: guards broken on purpose that the law must reject). They run under Vitest on Node, not `bun test` (`bun run test:laws`; a failure prints the `ORACLE_SEED` line that replays it). The first is record scopes. Before trusting a new law, break the code it judges and see it fail
- **A test's own Spool (a fixture config, modules).** `openFixtureStore` in `packages/spools/tests/support/fixture-store.ts`: a PGlite of its own, or on `TEST_STORE=postgres|prisma` a database beside `DATABASE_URL` (`_<name>`) pushed with the Spool's own Prisma schema, as an app's would be. Every new suite that defines a Spool uses it, so it runs on every store
- **An app's own door for outside callers.** No framework concept: an app builds it behind `publicRoute` from small helpers in `@swirls/spools/extensions` (docs/extending.md#building-your-own-door): `bearerToken`, `callerAddress` (`TRUST_PROXY`), `verifyToken` (the auth adapter's optional `tokens`, the `Tokens` port `P/server/runtime/tokens.ts`; Clerk's keyring `P/adapters/auth/clerk/keyring.ts`, no network call per token), `hitLimit`/`consumeLimit` (the `RateLimiter` port `P/server/runtime/rate-limit.ts`, adapters `P/adapters/rate-limits/*`; app buckets are `app:<bucket>`), `idempotent` (`P/server/idempotency.ts`, `idempotent_requests`; the claim is the insert, the work runs as it would without a key; app callers are `app:<caller>`, staff `staff:<id>`), `changedSinceAs`, `sealText`/`openText`, `writeKeptFields`. Promise wrappers in `P/server/extension-api.ts`, Effect forms in `P/server/callers.ts`, `P/server/runtime/boundary.ts` (`idempotent`). What must hold across servers (a claim, a limit) is raced from runtimes of the test's own (`tests/support/servers.ts`), in the door world (`tests/integration/door-world.ts`).
- **Record CRUD.** `P/server/records.ts` (data) under `P/server/service.ts` (hooks, timeline, automations)
- **Several writes as one, and a record by its key.** `writeTogether` and `upsertRecord` in `P/server/service.ts` (promise forms in `P/server/extension-api.ts`). Each change in `service.ts` is three steps: its checks and `before` hook (`readyCreate`, `readyUpdate`, `readyDelete`), its write in a transaction, and what follows once it is kept. One change runs them in turn; `writeTogether` runs every write's first step, then all the writes in one transaction, then everything that follows, so anything new a change does goes in the step it belongs to and never in `createRecord` itself. Before its first write the transaction holds what every write will hold, in one go (`heldBy` and `holdRows` in `P/server/records.ts`): each write holds its own rows in the one order, and several would still take theirs out of it between them. A record made in the list is given its id up front, so a later write's `{ ref }` is an id before any hook sees it. `upsertRecord` takes only the fields of a `unique` rule with no `where`, which is what settles two callers who both found none. Tests: `tests/integration/together.test.ts`. docs/extending.md#several-writes-as-one
- **Record rules, role access, change signals.** Rules: `P/core/rules.ts` (pure), `P/server/record-rules.ts` (checks, `Conflict` from a database refusal with `clashOr`, the `spools rules` pre-flight `uniqueViolations`), the indexes in `P/server/store/schema-sql.ts` (`conditionSql`, PGlite) and `P/core/codegen.ts` (Prisma `@@index(..., unique: true, where:)`); tests `tests/integration/rules.test.ts` on `tests/fixtures/rules.config.json`. Role access: `objectAccess` in `P/core/roles.ts`, enforcement `P/server/object-access.ts`, every read path walked in `tests/integration/role-access.test.ts`. Signals: the `change_signals` table, `P/server/signals.ts` (`touchRecord`/`touchHanging` queue with `afterCommit` in `P/server/store/store.ts`; `changedSince`, `changedSinceFor`), the operation `changes.since` in `P/server/operations/core.ts` (`live` in the config says how often a front end should ask). docs/configuration.md#record-rules, docs/roles.md#access
- **Filters and sorting.** What a condition is, the operators each field type has (and each encryption mode allows), relative dates (in days for every date, and to the minute for a `datetime`: `MINUTE_OPS`) and `cleanFilters` in `P/core/filters.ts` (pure, shared). `P/server/filter-query.ts` turns conditions into a store predicate for `listRecords` and `countMatching`. Everything that arrives from a page address, a saved view, the config or the assistant goes through `cleanFilters` first: it drops what the config doesn't allow and cuts a filter back to the size limits declared beside it (a filter fits in a link, so its cost must be bounded). For programmatic lists use `strict: true` to refuse any condition that cleaning or role access would remove. Use `records.get` for a primary key. For edits derived from a snapshot, pass `expected` to the update and handle a conflict without automatically resending. Filters and sort a person changes live in a list page's address (`f`, `s`) until saved to the view: `P/core/list-state.ts` reads and writes that address, and `useListState` holds it. docs/search-and-filters.md
- **Search.** A front end matches records itself against an index of titles and unencrypted `searchable` fields: matching, ranking and the index store in `P/core/search.ts` (pure), built by `quickIndex` in `P/server/search.ts`. Never put an `encrypted` field other than the title in it, nor long text. Notes, emails, calls and tasks are searched by `deepSearch` (Postgres full-text indexes declared in `P/core/codegen.ts`)
- **Last activity, last contacted, next task due.** Columns on every object's table, recomputed by `refreshStats` in `P/server/records.ts` whenever an activity or task is written (`addActivity`, the task functions in `workspace.ts`). Which activity kinds count is in `P/core/filters.ts`. Write activities through `addActivity`, or run `bun run db:stats` afterwards (it exits non-zero if any object fails)
- **Tables and the schema.** Described in `P/server/store/tables.ts` (system) and `objects.ts` (from the config). `P/core/codegen.ts` (pure) turns them into Prisma's schema for `spools gen` (`P/cli/gen.ts`); `P/server/store/schema-sql.ts` into the SQL PGlite makes for itself. A change here must leave `prisma/schema.json` as it was unless it means to change the database
- **A database adapter, or the store port.** `P/server/store/store.ts` (the port, `Backend`, `makeStore`), `sql.ts` (conditions as Postgres SQL, pure), `sql-store.ts` (a store over Effect's `SqlClient`); adapters `P/adapters/database/*`; what a store promises is `packages/spools/tests/unit/store.test.ts`. docs/database.md
- **Auth.** The port `P/server/runtime/auth.ts` (directory, `session`, `handle`); adapters `P/adapters/auth/*`. Who may use the Spool is `P/server/users.ts`, from the config's access list and the verified email. docs/auth.md
- **What an app may import.** `exports` in `packages/spools/package.json`; listed for people in docs/api.md
- **Config keys nothing reads, and where a migration plan starts.** `spools gen` compares the config as written with the config as read and lists what went in and did not come out (`P/core/unknown-keys.ts`, pure; a key an update removes gets a line in `REMOVED` there, with what became of it). `spools plan` (`P/cli/plan.ts`) is what `db:plan` runs: it refuses a plan when the `db` ref is not where the migrations on disk end (`P/core/plan-origin.ts`, pure)
- **A `spools` command.** `P/cli/<name>.ts`, named in `P/cli/main.ts`, with a row in docs/api.md and, when an app runs it often, a script in `apps/starter/package.json`
- **Documentation.** `docs/<page>.md`, each listed in `apps/docs/src/nav.ts`. `bun run index-docs` in `apps/docs` rewrites `apps/docs/src/docs-manifest.json`, and `apps/docs/src/docs.test.ts` fails when it is stale, a page is missing from the menu, or a link between pages or to a file in the repository leads nowhere. What an existing app must do after an update goes in `docs/upgrading.md` and the changeset. What a new Spool's agent is told is `packages/create-spools/overrides/AGENTS.md`
- **What a new Spool starts as.** `apps/starter`, through `packages/create-spools/scripts/template.ts`, with `packages/create-spools/overrides` on top. `bun run check:package` makes one from the packed packages and runs it
- **Env vars.** `.env.example`, the `Config` declaration (and `features` entry, for the boot report) in `P/server/runtime/config.ts`; required ones in `P/server/env.ts`
- **New server module.** `P/server/<name>.ts` with `Effect.fn` functions; tests use `run`/`failure` (integration) or `testRuntime` with fake layers (unit) from `@swirls/spools/testing` (`P/testing/run.ts`). docs/server-code.md
- **New API route, or an app's own server function.** Routes use an adapter from `P/server/runtime/boundary.ts`; an app on TanStack Start writes `.handler(staffHandler("name", ({ data, user }) => program))` (or `publicHandler` for signed-out callers). Lint enforces both
- **Errors staff see.** A `Schema.TaggedError` with a staff-readable `message` (shared ones in `P/server/runtime/errors.ts`, a module's own next to it), added to `StaffError`. The boundary shows the message as it is; anything else is logged in full and rethrown
- **New outside service, time limits and retries.** A port in `P/server/runtime/` with a stand-in, an adapter in `P/adapters/<port>/<name>` (only it imports the SDK; HTTP goes through Effect's `HttpClient`, never `fetch`), a row in `policies.ts` (`withPolicy`), its option in `defineSpool` and its layer in `appLayer` (`runtime/app.ts`)
- **Something the Spool does for whoever asks (a new operation).** An operation in `P/server/operations/<area>.ts` (`staff` or `open` from `define.ts`: name `area.verb`, `kind`, `summary`, zod `input`, `run`), listed in `P/server/operations/index.ts`. Nothing more binds it: the HTTP API (`httpApi` in `P/server/http.ts`, `@swirls/spools/http`) answers every listed operation at `POST <base>/<name>`, and the typed client (`P/client.ts`) knows it by name, so the name and the shape of its input and answer are a public contract: changing one is a breaking change. `callAs` (`P/server/api.ts`) runs one from server code as a teammate. The server's side imports no web framework: TanStack Start is bound in `P/start.ts` (which tells the boundary how to reach a server function's request, `P/server/runtime/host.ts`) and `P/start-client.ts`, React in `P/react.ts`, and `packages/spools/tests/unit/framework-free.test.ts` fails for anything else. For an app on TanStack Start: `serveApi` (`P/api/http.ts`) is the API as an endpoint's handlers, mounted by two route files of the app's (`examples/tanstack-start/src/routes/api`); `startClient` (`P/start-client.ts`, `@swirls/spools/start/client`) is the typed client that asks the API in this process on the server and over HTTP in the browser, and names the server only inside `.server(...)` because the browser loads the file too; `createQueries` (`P/query.ts`, `@swirls/spools/query`) gives operations as query and mutation options and imports nothing but the client's types. `headlessServer` (`P/headless.ts`, `@swirls/spools/headless`) is a whole Spool with no web framework, which the starter's `src/server.ts` serves: the HTTP API, every handler in `P/api` at its address (`routes`), and the app's own under the `routes` option. A caller of the HTTP API is known by the session cookie (same site only), a sign-in token (`tokens.authorizedParties`) or an API key (`P/server/api-keys.ts`, the `api_keys` table, `spools keys` in `P/cli/keys.ts`): a key acts as one teammate through `forStaff`, never as the system, and no operation makes one. Keys are taken only with `keys: true` on `httpApi`, end after `DEFAULT_DAYS` unless made with `neverExpires`, and are kept sealed by the `Vault` for their own row (`sealKey`: the hash of the secret and the row's user, read-only flag and expiry), which is what a key is judged by, so a row written by hand or changed opens nothing and a Spool with no vault has no keys: anything new a row says a key may do goes under the seal. A read-only key is refused every `write` operation, and its reads run with `ReadOnlyCaller` (`P/server/runtime/access.ts`) set: anything a read does on the side outside the database (making the file library) checks it. An operation a front end is built on says what it answers (`answer`, schemas in `P/server/operations/answers.ts`), which the OpenAPI document carries and `tests/integration/http.test.ts` holds each real answer to. An idempotent answer is sealed for its caller's access (`accessMark` in `P/server/runtime/boundary.ts`), so a repeat after their access changed is withheld. The types of an app's records for its own front end are written by `spools gen` (`P/core/codegen-types.ts`, pure, to `src/spool.types.ts`). Clerk's adapter is `P/adapters/auth/clerk/core.ts`, given its client and session by `server.ts` (TanStack Start) or `backend.ts` (no web framework: the cookie only, never a bearer token). Tests: `tests/integration/http.test.ts`, `tests/unit/clerk-backend.test.ts`, `tests/unit/codegen-types.test.ts`. docs/front-ends.md
- **Calling Effect code from promise code.** `src/app/extensions.ts`: `@swirls/spools/extensions` (`P/server/extension-api.ts`). Scripts: `runServer(program)` and `disposeRuntime()` from `P/server/runtime/app.ts`. Never `await` a framework function directly: it returns an Effect, and awaiting it does nothing
- **Calling promise code from Effect code.** The app's own hooks, handlers and settings: `fromHook` (`runtime/errors.ts`)

## Commands

At the root, over every workspace:

```sh
bun run dev                # the starter's API on :3000 and the website on :8788
bun run demo               # the starter alone
bun run docs               # the website alone
bun run verify             # everything below
bun run check-types
bun run test               # unit tests
bun run test:integration   # the server on PGlite; TEST_STORE=postgres|prisma with DATABASE_URL for the others.
                           # A suite with a Spool of its own opens its store with openFixtureStore
                           # (packages/spools/tests/support/fixture-store.ts), so it follows TEST_STORE too
bun run test:laws          # the laws (packages/spools/tests/laws), under Vitest on Node
bun run lint               # oxlint
bun run fmt                # oxfmt, in place
bun run check:package      # builds and packs the packages, makes a new Spool from them and runs it
bun run changeset
```

In `apps/starter`:

```sh
bun run dev          # the API on http://localhost:3000/api/v1; with no keys set, PGlite and the development sign-in
bun run db:seed      # demo data
bun run gen      # config -> Prisma schema + JSON Schema + contract emit (spools gen)
bun run db:push      # sync the database at DATABASE_URL to the contract (prisma db update)
bun run db:stats     # refill last activity / last contacted / next task due
bun run swirls:check # swirls doctor
bun run start        # production server (src/server.ts with NODE_ENV=production)
```

Bun loads `.env` from the folder a command runs in, so the app's is `apps/starter/.env`.
`DATABASE_URL` in a command's environment wins over it, and an empty one means PGlite
(`DATABASE_URL= bun run dev`). Check what it points at before running anything that writes.

## Bun and the server

- Bun is the package manager, script runner, test runner and runtime. Prefer Bun APIs
  (`Bun.file`, `Bun.$`, `bun:test`, `bun:sqlite`). The framework has no build of its own to
  run: the starter is `bun src/server.ts`. Vite is only in `apps/docs` and
  `examples/tanstack-start`, which are TanStack Start apps.
- Run the Prisma CLI as `bun --bun x prisma …` so Bun loads `.env` (Node won't,
  and there's no dotenv).
- `src/server.ts` is the starter's server: it defines the Spool, then serves
  `headlessServer` (`P/headless.ts`) with `Bun.serve`, which starts the schedules (sequence
  emails, mailbox sync, marketing). On SIGTERM/SIGINT it stops taking requests and disposes
  the Effect runtime (closing the database pool). An app on TanStack Start wraps its server
  entry in `serveSpool` (`P/server/entry.ts`) instead.
- One Effect runtime per process (`runtime()` in `P/server/runtime/app.ts`), built on
  first use and kept on `globalThis`, so a dev reload doesn't open a second pool.
- In this repository `@swirls/spools` is its source, so a change shows at once. What npm gets
  is `packages/spools/dist`: JavaScript and declarations, built by
  `packages/spools/scripts/assemble.ts`. `P/start.ts`, `P/start-client.ts` and `P/react.ts`
  are loaded by browsers too, so the server's half of each is said only where a bundler
  drops it (`tests/unit/framework-free.test.ts`).
- `bunfig.toml` uses hoisted installs so an app and the framework share one React.

## Prisma 8 notes

Prisma migrates every Postgres, and is one of the database adapters
(`P/adapters/database/prisma`).

- Schema files must start with `// use prisma-8`.
- Row-level security is declared with `@@rls` on every model (Prisma reverts RLS
  that's only set in SQL). `spools harden` revokes the Supabase API roles.
- Generated ids use `@onCreate(uuid())`. Dates are `DateString`, money is
  `NumericString(14, 2)` (both come back as strings).
- Its raw SQL refuses `null` and `Date` parameters; `store/sql.ts` writes them out.

## Swirls DSL

Use the `swirls-lang` skill before writing `.swirls` files, and run
`swirls doctor` after. HTTP nodes can't reach private addresses, so local
write-backs need a tunnel (see `docs/swirls.md`).
