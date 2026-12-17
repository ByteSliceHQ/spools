# @swirls/create-spools

## 0.17.0

### Minor Changes

- fde5fd8: Add spools db status, migrate and verify and starter scripts. Set a trusted target before enabling the deployment gate. Existing db:migrate is unchanged.

## 0.16.0

No changes in this release.

## 0.15.0

No changes in this release.

## 0.14.0

No changes in this release.

## 0.13.0

### Minor Changes

- bff4112: Spools is headless. It is the backend for custom business software, behind an HTTP API, and draws nothing: the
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

## 0.12.0

No changes in this release.

## 0.11.0

No changes in this release.

## 0.10.0

### Minor Changes

- 4673b1f: The sidebar's order and Home's links are yours to set in `crm.config.json`.

  - **`ui.nav.order`**: the links above the records in the order you give, every other link after
    them in its usual place. A link is one of the CRM's own pages (`home`, `tasks`, `notes`,
    `files`, `reports`, `workflows`, `marketing`, `integrations`, `team`), `pages.<key>` for a page
    of your own, or `entry.<key>` for a link a module or the app adds
    (docs/layouts.md#the-sidebars-order).
  - **`ui.nav.hide`**: links left out of the sidebar. Presentation only: the page still opens.
  - **`home.links`**: up to eight links under Home's greeting, each `{ label, to, icon? }`, to a
    path in the CRM (docs/configuration.md#home).

  A page that isn't in `ui.pages`, a name that is no link and a link named twice are refused when
  the config is checked.

  **What existing apps do.** Nothing: without these keys the sidebar and Home are as before.
  `SidebarEntries` (internal, in `ui/slots`) is replaced by the `useSidebarEntries` hook; nothing
  documented used it. No table changes.

- 4673b1f: Turn a record of one object into a record of another, from `crm.config.json`.

  - **`conversions`**: by key, how a record of `from` becomes a record of `to`: each of the new
    record's `fields` from a field of the old one, a fixed value (`"@today"`, `"@me"` and
    `"@record"` among them), a value looked up in a `map`, or the first of a list that gives one.
    `link` names the relation on the old record that is set to the new one, and keeps a record
    from being converted twice. `set` puts values on the old record afterwards
    (docs/configuration.md#conversions).
  - **`"run": "convert:<key>"`**: a new built-in run target, for an action's button or an
    automation. The new record is made as any other is, by whoever ran it.
  - **`open` on a run target's result**: a handler may now return `{ message, open: "/deals/<id>" }`
    and the record page goes there once it has run. A conversion opens the record it made.

  The config's check refuses a conversion whose fields, objects or relations don't fit, and a
  `convert:` target on the wrong object. The starter has `dealFromContact`, behind "Make a deal" on
  a contact.

  **What existing apps do.** Nothing: `conversions` is optional and no table changes.

## 0.9.0

### Minor Changes

- 48f9674: Layouts: pages and record pages a Spool lays out itself, written in `crm.config.json` and drawn
  with a kit of Spools' own (docs/layouts.md). The classic pages stay, and are the default.

  - **`ui.pages.<key>`**: a page of your own at `/pages/<key>`, in the sidebar, with `label`,
    `icon`, `nav` and the `roles` whose sidebar lists it.
  - **`ui.records.<object>`**: that object's record page laid out as you say, for everyone or for
    some `roles`. A "Classic view" link (`?view=classic`) opens the page as it always was.
  - **Written in OpenUI Lang**, the open-source language for describing an interface, which people
    and coding agents both write well. Nothing is generated while someone uses the CRM: a layout is
    text in the config.
  - **The Spools kit**: 32 components (Page, Columns, Card, Tabs, Stat, RecordHeader, Stages,
    Fields, Records, Timeline, Tasks, Notes, Files, Panels, Button, Input and more) that use the
    CRM's own controls, so a field is edited in place as on the classic page.
  - **Tools** a layout reads and changes the CRM with: `record`, `records`, `me`, `update_record`,
    `create_record`, `run_action`, `create_task`, `add_note`. Each is one of the CRM's own server
    functions, so role access, record scopes, record rules and hooks apply as everywhere. A layout
    is presentation only.
  - **Your own components**: `defineLayoutComponent` in `@swirls/spools/ui/slots`, listed under
    `components` in `defineSpoolUi`.
  - **`spools ui check`** says what is wrong with each layout, and **`spools ui prompt`** prints
    what a coding agent needs to write one for this Spool. `spools gen` warns about both a layout
    that will not draw and a missing route file.

  **What existing apps do.** Nothing, until you want a layout. For pages of your own, add
  `src/routes/_crm/pages.$page.tsx` (docs/upgrading.md#layouts-09); new Spools have it. An object
  may not have the key `pages` in a Spool with `ui.pages`. No table changes.

## 0.8.1

No changes in this release.

## 0.8.0

### Minor Changes

- 18f87e3: Record page sections: an object's fields in named groups on its record page and new-record form,
  most of them collapsed, each role seeing what it cares about open (docs/configuration.md#record-page-sections).

  - **`objects.<key>.sections`**: an ordered list of `{ key, label, fields, collapsed? }`. Fields no
    section names go in a last, collapsed "More details" section (key `more`). The title field heads
    the page above every section. A field in two sections, an unknown field, the title field and two
    sections with one key are refused.
  - **`roles.<role>.record.<object>`**: `{ open?, hide? }`. Someone holding several roles has open
    every section any of them opens, and a section is left off only when every role they hold hides
    it. With no role, each section starts as the config says. `hide` is presentation only: role
    `access` is what keeps an object from a role (docs/roles.md#record-page-sections).
  - **Each person's toggles** are remembered in their browser per object and section, and never bring
    back a section their roles leave off.
  - **The new-record form** uses the same sections, with the title field and every required field
    first and open, whatever a role hides or collapses.
  - **Modules** add sections to an object they don't own with `extend.<object>.sections`, over any
    contributor's fields, checked on the composed config; a section key two contributors use is
    refused unless the app names `objects.<object>.sections.<key>` in `overrides`.
  - Section headers are buttons with `aria-expanded`, reachable from the keyboard.

  **What existing apps do.** Nothing: without `sections` an object's record page and form are as
  before. Run `bun run crm:gen` after adding them, so the editor knows the new keys. No table changes.

## 0.7.0

### Minor Changes

- ea83b95: Modules, record rules and role access, live updates, and the small pieces an app builds its own
  endpoints for outside callers from.

  **Modules** (docs/modules.md, the worked example in `examples/modules/approvals`): feature sets
  that plug into a Spool, bringing objects, fields and actions on objects others own, record rules,
  roles, guides, automations, hooks, handlers, run targets, integrations, private tables, their own
  settings in `crm.config.json`, panels and sidebar links, and pages and endpoints.

  - **`modules` in `defineSpool`**, in order: their hooks run in that order, then the app's.
    `before*` hooks chain (a throw refuses the change and stops the rest); every `after*` hook runs.
  - **Nothing is defined twice.** Two parts defining the same object, field, action, role, guide,
    handler, run-target kind, integration, network, table, uniqueness rule or route are refused,
    naming both; the app replaces a module's part only where `overrides` says so.
  - **`@swirls/spools/module`**: `defineModule`, `defineModuleSettings` and `moduleTable`;
    `moduleTables` in `@swirls/spools/extensions`. **Slots** (`@swirls/spools/ui/slots`) for panels
    and sidebar links. **`spools modules`** lists what each module adds and the route files it needs.

  **Record rules, role access and live updates**, declared in `crm.config.json` and enforced on
  every write path:

  - **`unique`** on an object, partial with `where`: a unique index on every store, refused as the
    new `Conflict` error naming the rule. `spools rules` lists records already breaking one.
  - **Conditions** (`where`, `lock.when`, `parentLock.when`): `equals`, `empty`, `in`, `notIn`
    (empty is none of the values) and `anyOf` groups, the same in the data layer and in PGlite's
    and Prisma's partial indexes.
  - **Field and record rules**: `immutable`, `readonly`, `audit: { note }` (its note `readonly`),
    `untrusted` on a field; `lock: { when, except }`, `appendOnly` and **`parentLock: { on, when }`**
    (once the record a relation points at meets `when`, records pointing at it are not added,
    changed, moved or deleted, checked with the parent held) on an object. A locked record, or one
    its parent locks, is deleted only by the server's own work (`asSystem`), and deleting such a
    parent takes the records it locks with it; a person is refused, and changes stay refused for
    everyone. **A person can no longer delete a locked record**, as they could before. A **`beforeDelete`**
    hook refuses a delete by throwing. `spools gen` warns of untrusted fields beside a title that
    isn't marked untrusted.
  - **Role access**: `access: { deny, readOnly }` on a role, `access.default`, and `assistant.deny`,
    enforced on every read and write path, carried into the app's own code (`asSystem` lifts it).
    Timeline lines never name a record a reader is kept from; `spools timeline redact` rewrites
    older ones. The tool API wraps every timeline line and untrusted value as `{ untrusted, text }`.
    A read-only object changes nothing of what hangs off its records either: no file or folder in
    a record's folder (or one inside it) is added, renamed, moved or deleted, no folder is made or
    shared for one, and no note, task, logged call, email, action, sequence enrolment, CSV import
    or change to a view everyone shares goes through; each is refused before the app's `before`
    hooks run, a workflow starts, an email is sent or the file store is asked. A role that may
    change no object (`readOnly: true`) changes nothing of the business's either (the file
    library, shared views, Marketing, shared connections), as a read-only person with record
    scopes. A file is reached through its folder, never its id alone, for anyone role access
    keeps something from, and a denied record's folder is not listed.
  - **Live updates**: `change_signals`, `"live": { "seconds" }`, and `signals: { also }`.
  - **Filters to the minute** on date-and-time fields.

  **An app's own door for people who are not teammates** (docs/extending.md#building-your-own-door):
  no framework concept, but helpers in `@swirls/spools/extensions` an app puts behind `publicRoute`:

  - **`verifyToken(token, { authorizedParties })`**: the user id a sign-in token was issued to, by
    the auth adapter's optional `tokens` (`clerk()`: checked locally against a keyring, or offline
    with `CLERK_JWT_KEY`; `devAuth({ outsiders })` in development), or null. With no origins named,
    only a developer's or a test's server takes any. **`bearerToken(headers)`** and
    **`callerAddress(headers)`** (honouring `TRUST_PROXY`, 1 to 10 proxies; `null` when the address
    can't be known, so no limit is ever counted under one shared value).
  - **`idempotent(request, { caller, keepFor?, bodyLimit? }, work)`**, whose caller is only a
    **`verifiedCaller(namespace, ...verifiedIds)`** (a branded type, checked at runtime too): a write sent with an
    `Idempotency-Key` runs once per caller, endpoint and key, across servers; answers sealed by the
    vault, finite bodies kept whole, otherwise withheld. `apiRoute(..., { idempotency: {} })` does
    the same for teammates. New table: `idempotent_requests`.
  - **`hitLimit`, `peekLimit` (how long a key must wait, counting nothing) and `consumeLimit`** on the new `RateLimiter` port (`memoryRateLimits()` by default,
    `storeRateLimits()` in the database, the same on every instance; new table `rate_limit_slots`).
    An app's buckets are kept apart from the framework's; bad numbers are refused.
  - **`sealText`, `openText`, `vaultProblem`**: the vault for an app's own secrets, sealed for an
    owner it names, apart from the framework's; nothing in the clear.
  - **`writeKeptFields`**: server-owned (`readonly`) fields written with no timeline line, hooks or
    automations, held, with an optional compare-and-set.
  - **`changedSince`** for whoever the code runs for, and **`changedSinceAs`** with the app's own check.

  **Files**: an upload may declare its type (`contentType`), passed to stores that can hold it to
  it. FlashDrive's stored size is read at finish, and a failed read leaves the upload open
  (`upload_size_unavailable`) instead of losing it.

  **Fixes**: the Prisma adapter names each column of an included record once; times on the record
  page draw the same on the server and the first render; a search still loading no longer replaces
  a filter that came after it.

  **What existing apps do.** Run `bun run crm:gen`, then `bun run db:push` (or plan a migration):
  new tables `change_signals` and `idempotent_requests`, `activities` gains `field`, and with
  `storeRateLimits()` the `rate_limit_slots` table. Before adding a `unique` rule to an object with
  records, run `bun run db:rules`. Make every `audit.note` field `readonly`. After denying an object
  to a role, to everyone without one or to the assistant, run `bunx spools timeline redact` once.
  Hooks and an `apiRoute`'s or a handler's own code now keep the role access of the teammate they
  run for: wrap what must reach further in `asSystem`. A rate limiter of your own implements
  `consume`. To show modules' panels and sidebar links, add `export const ui = defineSpoolUi({
  modules: [] })` to `src/spool.ui.ts` and put `<SpoolUiProvider ui={ui}>` around the document in
  `src/routes/__root.tsx` (both from `@swirls/spools/ui/slots`); without them the slots are empty.
  `modules` in `crm.config.json` is now the modules' settings: settings for a module
  `src/spool.server.ts` doesn't list are refused. A workflow of your own that reads a record's
  timeline through the tool API gets each line's `summary`, `body` and `actor` as
  `{ untrusted, text }`; copy the two lines about wrapped values from the starter's
  `swirls/assistant.swirls`. Otherwise a Spool with no `modules` and none of the new keys behaves
  as before. The whole list is in docs/upgrading.md.

## 0.6.0

No changes in this release.

## 0.5.0

No changes in this release.

## 0.4.0

### Minor Changes

- 7e6211b: A connection on the Integrations page can belong to the team, or to one group of it, instead
  of to the teammate who connected it.

  - **`shared` on an integration provider.** In `integrations` in `src/app/extensions.ts`,
    `shared: 'team'` makes a provider's connections everyone's (one accounting system for the
    company), and `shared: 'group'` with `groups` makes each one a group's, chosen when it is
    connected (one per branch or region). Left out, a connection is its teammate's own, as
    before. `canManage`, a list of email addresses or a function, limits who may connect,
    reconnect and disconnect a shared one; without it anyone on the access list may.
  - **`IntegrationProvider`** is exported from `@swirls/spools/extensions`, for an app that
    builds its providers with a function of its own.
  - **Using one.** `findConnections` takes `shared: 'team'`, `group: '<key>'` and `usableBy`,
    and `getAccessToken(id, { as })` takes the person the call is for. Both refuse someone who
    is not on the access list, their own connections included, and a personal connection to
    anyone but its owner. When the person named is nobody (`as: ctx.actor` or
    `usableBy: ctx.actor` in a handler that ran with no one signed in), `getAccessToken`
    refuses and `findConnections` finds nothing: a missing actor is never taken to mean
    "trusted". Code nobody is behind stays trusted by naming no person at all, exactly as
    before this release: `getAccessToken(id)` and `findConnections` without `usableBy`.
    `findConnections({ userId })` now means that teammate's own connections: it no longer
    returns one they connected for the team.
  - **Which account was connected comes from the provider.** A provider's `account` should ask
    the provider with `get`, which uses the token just issued. The callback's query string
    passes through the browser, so for a shared provider a connection whose `account` did not
    get an answer through `get` is refused. If yours reads `query.get(...)` and you add
    `shared`, have it confirm that value with `get` (docs/integrations.md, "Add a provider").
    Providers that are each person's own are not refused, but should do the same.
  - **One connection for each shared account.** Two people connecting the same account for
    the team at once now make one connection, not two, and a token renewed while its
    connection was being connected again or handed to the team no longer overwrites the new
    one.
  - **A token renewal is finished whoever asked for it.** A renewal started by a request (a
    post being published, an email being sent) used to stop when that request's browser went
    away. Everyone who needed the same connection afterwards waited on a renewal nobody was
    running, until the server restarted, and a provider that retires a refresh token when it
    is used could be left with one the CRM never stored. A renewal now runs to its end, or to
    the provider's time limit, and the next caller gets its answer.
  - **Disconnecting** no longer asks the provider to revoke the token while another connection
    holds the same account at the same OAuth client: at many providers that ended the other
    connection's access too. The stored tokens are deleted either way, and the last connection
    to an account is revoked as before.
  - **The page.** Shared connections are listed for everyone under "Shared with the team":
    the account, the whole team or which group, who connected it and when, and whether it
    needs reconnecting. Reconnect and Disconnect are for the people who may manage it.
  - **After someone leaves.** A shared connection keeps working, and stays listed with their
    name, when whoever connected it is removed from the access list. A connected mailbox still
    stops being read, as before: the built-in Google and Microsoft mailboxes can't be shared.
  - **The OAuth `state`** carries whose the connection will be, and the callback takes it from
    there alone. A shared connection's tokens are sealed for a name that includes its kind and
    group. A connection of one's own is signed and sealed exactly as it was.
  - **Marketing accounts** (LinkedIn, X, Google Ads) are shared connections now. Publishing is
    unchanged, and accounts already connected keep working without being touched. What changes:
    every teammate sees them on the Integrations page, and any teammate can reconnect or
    disconnect one, where only whoever connected it could before. To limit that, set
    `marketing.canManage` in `src/app/extensions.ts` (email addresses or a function, as
    `canManage` on a provider): only those people may then connect and disconnect the
    built-in networks' accounts, and everyone still publishes through them.

  **The tables change.** `integrations` gains `shared`, `group_key` (both default to empty),
  `connected_by_name`, `connected_at` and `owner_key`. Its unique set becomes user, provider,
  account, shared, group, and `owner_key` is unique on its own: it is filled in on a shared
  connection (provider, account, and the team or which group) and empty on a personal one, so
  there is one row per shared account whoever connected it and one per person otherwise.

  - **A Postgres you push to:** `bun run crm:gen`, then `bun run db:push`.
  - **A Postgres you migrate:** `bun run crm:gen`, then
    `bun run db:plan -- --name shared-connections`, commit the migration, and
    `bun run db:migrate`. Plan before you run `db:push` on a local database. If `db:plan`
    stops with `MIGRATION.HASH_NOT_IN_GRAPH` or `MIGRATION.PLAN_ORIGIN_UNKNOWN`, add
    `--from <the last migration's folder name>` (docs/upgrading.md, "When an update changes
    the tables").

  Either way it is the same eight operations: the old unique constraint on user, provider and
  account is dropped, the five columns are added, and the two unique constraints are added.
  Nothing is deleted, so the plan asks for no `--delete` or `--rename`, and a second run
  changes nothing. Both were run on Postgres 17 from a 0.3.0 database holding connected
  mailboxes, one inbox connected by two people, and marketing accounts: every row was kept,
  opened, renewed, and could be connected again and disconnected.

  No row needs rewriting: a row stored before is a personal connection as it stands, and a
  marketing account connected before gets its `owner_key` the next time it is connected. If
  two teammates had each connected the same marketing account, the page lists it twice and
  both rows keep working until then: each renews its own token, and either can be
  disconnected without ending the other. Connecting the account again leaves one connection,
  in the row of whoever connects it if they had one, with the other removed.

  **PGlite data directories upgrade by themselves.** PGlite's schema step now drops an index
  its table no longer declares, as well as adding what is missing. Before, a `.data/pglite`
  made by an earlier version kept the old unique index on user, provider and account, and
  anything the new rules allow but the old index did not failed with a database error:
  reconnecting a team account when you also hold that account as your own, or connecting one
  account for two groups. There is nothing to delete. An index you added to a PGlite table by
  hand is dropped too, since the table does not declare it; tables and columns are never
  dropped.

  No new route files: `?group=` is read by the connect route you already have.

## 0.3.0

### Minor Changes

- 5ecc9f2: Vercel is supported again, and an app's tests get the framework's own helpers.

  - **Vercel.** `vercel()` from `@swirls/spools/vite` packages the app as a Bun function when
    it is built on Vercel and does nothing anywhere else. A new Spool has it in
    `vite.config.ts`, with a `vercel.json`. Add `nitro` to an existing Spool to use it.
  - **No switch on Vercel.** The framework reads Vercel's own `VERCEL` variable, so the timers
    are off and `localBlobs()` is refused there without `SERVERLESS=1`. Other hosts with no
    long-lived process still set `SERVERLESS=1`.
  - **`spools check-client`** reads `.vercel/output/static` as well as `dist/client`, and
    checks a folder you name: `spools check-client build/public`.
  - **`@swirls/spools/testing`** has `run`, `failure`, `db`, `testRuntime`, `withEnv`,
    `runWithEnv`, `installStandIns`, `installLiveServices`, `bodyText` and `createFakeStore`.
  - **`@swirls/spools/guides`** has the guides the CRM offers (`resolveGuides`, `checkGuides`
    and the rest of `crm/guides`).

## 0.2.0

No changes in this release.

## 0.1.0

### Minor Changes

- 356e76b: First release of Spools. `defineSpool` puts a CRM together from a config,
  your own code and the services it runs on: auth (Clerk, Better Auth, a development
  sign-in), database (any Postgres, PGlite, Prisma 8), files (your database with local
  disk or S3, FlashDrive), email (Resend), vault (CipherStash, AES-256-GCM) and agents
  (Swirls). `bun create @swirls/spools` makes a new one.

### Patch Changes

- 356e76b: Fixes from a security and correctness review before the first release.

  - The assistant's replies never load an image, which text it had read could use to send
    CRM data to another server. Every answer now carries headers that keep the CRM out of
    another site's frame.
  - A deployment never accepts one of Clerk's test addresses (`+clerk_test`), which a
    development instance verifies for anybody, and says at start-up when it runs on a
    development instance's keys.
  - Mail sync reads whose mail it is from the address in the From header, never the name
    beside it, and with Gmail only the Sent label says a teammate sent a message.
  - Someone who isn't signed in is never shown the database's own error text.
  - A CSV import reports a bad row and carries on with the rest. It used to stop at the
    first one.
  - Sequence email is not sent without `APP_URL`. It used to go out with an unsubscribe
    link to `localhost`. **To do:** set `APP_URL` to the CRM's public address.
  - `{{field}}` in a sequence email shows a related record by its title, a choice by its
    label and a date as a date.
  - `SERVERLESS` is on only as `1` or `true`. `SERVERLESS=0` used to switch the built-in
    schedules off.
  - Running `spools init` again keeps everyone already on the access list.
  - The lint rules a new Spool ships with follow imports, so a server function or route
    can't skip the session check under another name, and they cover every file in
    `src/routes`, not only `src/routes/api`. **To do in an existing Spool:** in
    `.oxlintrc.json`, change the files of `spools/route-adapters` to `src/routes/**`.
  - `bun run check` in a new Spool no longer needs the Swirls CLI. Run `bun run swirls:check`
    after editing a `.swirls` file.
  - Creating, changing and deleting a record are each one transaction: a record is never
    saved without its line on the timeline, and two changes to one record happen one after
    the other. The store has `transaction` and `lock`. **To do in a database adapter of your
    own:** `sqlBackend` takes a second argument that runs a program as a transaction
    (`callbackTransaction` makes one from a driver's `begin`), and a `Backend` has
    `transaction` and `lock`.
  - An `after` hook runs once the change is kept. If it throws, the change stays and staff
    see "Saved, but a step after it failed".
  - A connected account's tokens are sealed for the row they are stored on and refused
    anywhere else. Tokens stored before this are tied to their row the first time they are
    used. `Vault.seal` and `Vault.open` take the owner, and `open` takes the shape expected.
  - A record made through the tool API (the assistant, a workflow) starts no automations.
  - With Microsoft, only the Sent Items folder says a teammate sent a message, and junk and
    deleted mail are read past.
  - The lint rules that were off for the framework are on, and its type assertions are gone
    but for four at the edge of a driver or a public contract, each with its reason beside it.
  - Browser tests (`bun run test:e2e`), and tests for the Swirls, Clerk and CipherStash
    adapters, the command-line tools and the scaffolder.
