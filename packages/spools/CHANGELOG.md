# @swirls/spools

## 0.17.0

### Minor Changes

- fde5fd8: Add spools db status, migrate and verify and starter scripts. Set a trusted target before enabling the deployment gate. Existing db:migrate is unchanged.
- 355b98e: Opt in to the durable module for external operation claims and refundable usage reservations. Run gen, plan, migrate and harden before enabling handlers.
- f47522c: Use strict list filters and conditional updates. Regenerate app types with bun run gen for field and operator checks. No database migration.
- 6475e13: Use server/team for scoped pickers and individual assignment checks. Use server/access to require business roles and accessible parents in staff handlers. No configuration or migration required.

## 0.16.0

### Minor Changes

- 9ae6ca3: Add an optional `beforeRequest` hook to `startClient` for browser requests. Use `withBeforeRequest` from `@swirls/spools/start/client` to apply the same check to TanStack Start's `serverFns.fetch`. Server rendering continues to use the incoming request's session.

## 0.15.0

### Minor Changes

- 6361dcd: A list that names no view is read through none, several record writes can be made as one, and
  the places a Spool did nothing without saying so now say so.

  **Breaking:** `records.list` and `records.exportCsv` with no `viewId` used to answer through
  the object's first view. They now answer every record, newest first, unless the request
  carries `filters` or a `sort`. A list page that should open on a view passes that view's `id`
  (the first of `views` in the answer). A `viewId` that is no view of the object's is refused
  with `not_found` where it used to fall back to the first view. See
  [docs/upgrading.md](../docs/upgrading.md).

  - `writeTogether` in `@swirls/spools/extensions` makes several record writes as one: every
    `create`, `update`, `upsert` and `delete` of a list is kept, or none is, each with its
    hooks, timeline lines and automations. A new record is named with `as` and pointed at by a
    later write with `{ ref: "<name>" }`.
  - `upsertRecord` changes the record that holds a `unique` rule's values, or makes it.
  - `records.list` answers `dropped`: the filter conditions it did not apply, each with why (a
    boolean field takes `yes` or `no`, not `is`).
  - `spools gen` lists the keys of `spool.config.json` that nothing reads, with what became of
    the ones 0.13 removed, and `--prune` takes them out. It also runs in an app that has no
    `prisma/schema.json` yet.
  - `spools plan` is `prisma migration plan` once the `db` ref is known to be where the
    migrations on disk end. It plans nothing, and prints the `--from` to pass, when a plan
    would start from an older state. A new Spool's `bun run db:plan` runs it; in an existing
    app, change the `db:plan` script in `package.json` to `spools plan`.
  - Docs: what each field type is read and written as, and signing in with Clerk in an app on
    TanStack Start ([docs/front-ends.md](../docs/front-ends.md)).

## 0.14.0

### Minor Changes

- 96624be: A second agent engine: [eve](https://eve.dev), Vercel's open source agent framework, beside
  Swirls. `agents: eve()` from `@swirls/spools/agents/eve` connects a Spool to an eve agent you
  run yourself (`EVE_URL`, and `EVE_TOKEN` when its route asks for one; install `eve`). A
  workflow starts a session on the agent, and the assistant's chat speaks to it through the
  same `/api/assistant` endpoints, with each person's chats kept apart in a new `eve_chats`
  table. See [docs/eve.md](../docs/eve.md).

  - A run target can be written `workflow:<name>`, whichever engine the Spool has.
    `swirls:<name>` still works and means the same.
  - A workflow's line on a record's timeline is signed with the engine's own name.
  - When the assistant is not connected, `assistant.*` says how to connect the engine this
    Spool chose (the adapter's `setup`).

### Patch Changes

- 988440a: A connection is no longer renewed a second time when a request read its stored tokens before a renewal wrote new ones. Some providers retire a refresh token as soon as it is used, so the second renewal was refused and the connection had to be connected again.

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

### Minor Changes

- 57c69a9: Alerts: one place the CRM tells whoever is using it what is happening.

  The CRM's shell now draws alerts over the bottom of the page. The CRM raises them itself when a field changed in place or a `Stages` step is refused by the server, and when a record action runs for a while, ends, or fails.

  Yours to use:

  - `@Alert(text, tone?)` in a layout's `Action`: `Button("Mark won", Action([@Run(win), @Refresh(), @Alert("Marked won", "success")]))`.
  - `useAlerts()` from `@swirls/spools/ui/alerts` in a layout component, a module's panel or a page of your own: `show`, `change`, `dismiss`, and `during(promise, { doing, done, failed })`, which says work is going on if it takes a while and how it ended.
  - `onAlert` in `defineSpoolUi`, called with every alert as it is raised, the CRM's own included.

  See docs/alerts.md.

  What existing apps do. Nothing, unless a test of yours reads a record action's result or a refused `Stages` step where it used to be drawn: the action's message was a line under the buttons (a strip under the top bar on the classic record page) and the refusal a line under the steps. Both are alerts now, inside `[data-alerts]`.

### Patch Changes

- 57c69a9: A value changed in place shows at once and stays: it no longer goes back to the old value while
  the page reads the record again.

  - **A field edited in place** (a table cell, the record page's details, a layout's `Field` and
    `Fields`) shows what was typed or picked from the moment it is, instead of the old value dimmed
    until the page had read the record again. A save the server refuses puts the old value back and
    says why.
  - **`Stages` on a laid-out record page** keeps the step that was chosen. It used to show the new
    step, then the old one again for as long as the record's read took, then the new one: the
    router says a reload is done before the record's route has its new data.
  - **A layout's components draw the page's own record** when they are handed that record, so a
    `RecordHeader`, `Fields` or `Stages` follows a save as soon as the page has it, without waiting
    for the layout's other Queries.

  **What existing apps do.** Nothing: no config, route or table changes.

## 0.11.0

### Minor Changes

- 7ebbac6: Layouts can count and add up every record, not a page of them, and draw the result
  (docs/layouts.md#tools).

  - **`summary`**, a tool for `Query`: every record of an object that `where` keeps, counted, and a
    number or currency field added up, grouped `by` a select, user, relation, boolean or text
    field. A select's groups are its options in order, with each option's `weighted` sum when
    options have a `probability`; a teammate's group is named, a related record's titled. `top`
    brings each group's largest few records. `{owner: "@me"}` keeps it to whoever is signed in. It
    reads through the same list as `records`, so role access and record scopes apply; it counts up
    to 10,000 records and says `capped` past that.
  - **`where` asks more than equality**, in `records` and `summary`: a field takes `{op, value}`,
    one of the list filters' questions. `{closeDate: {op: "inNext", value: 30}}`,
    `{status: {op: "notIn", value: ["received"]}}`, `{dueDate: {op: "before", value: $today}}`. A
    question a field can't be asked is refused, as a field the object hasn't is.
  - **`Funnel(groups, object, format?, fields?, hideEmpty?, empty?)`**: a summary as bars, one for
    each group, with its sum and count. A group that came with records opens to list them.
  - **`Stats(groups, show?, format?)`**: a tile for each group of a summary.
  - **`Stat`** takes `to`, a page of the CRM the tile links to.
  - **`Steps(steps, records, stops?)`**: one line of steps that a record and the records it leads
    to move along (a deal, then the job it became), with values that end the line early.

  **What existing apps do.** Nothing: no config, route or table changes. `spools ui prompt` now
  describes the new tool and components. An app component of your own named `Stats`, `Funnel` or
  `Steps` is now shadowed by the kit's: rename it.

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

### Patch Changes

- 69705bf: Answer an email webhook whose signature does not check out with 401 Invalid signature, as documented, instead of 200.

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

### Patch Changes

- eda11ed: The Prisma database adapter reads a record whose relation leads to an object with more than 50
  columns. A record page (and any read with `relations: 'full'`) brought each related record back inside
  the same statement, built with one `json_build_object` call that takes two arguments a column, and
  Postgres refuses a call with more than 100 ("cannot pass more than 100 arguments to a function"), so
  the page failed for every record of that object. Such a read now goes as the Postgres adapter reads:
  the rows in one statement, then one more read for each relation it includes. Reads of narrower records
  are unchanged. No table changes.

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

### Minor Changes

- 4d41b39: The Team page can set roles that are kept at the sign-in provider.

  - **Clerk public metadata.** With `clerk({ roles: 'metadata' })` an admin ticks a role
    on the Team page and the CRM writes it to that person's public metadata through
    Clerk's Backend API. What else their metadata holds is kept, roles that are not this
    CRM's included, and a lone `role` is folded into the `roles` list. The change shows on
    their next page. The person must have signed in once: until then the page says there
    is no account to write to.
  - **A source says whether it can be written.** `Roles` gains an optional
    `set(user, roles, by)`. The CRM's own table has it, and so does Clerk's metadata.
    A role in a Clerk organization and an app's own resolver do not, and the Team page
    only shows those, as before.
  - Still only for the people `access.admins` names, and only roles the config has: the
    server checks both before anything is written.

## 0.5.0

### Minor Changes

- b98f49f: A pipeline can have more than one person on each record.

  - **`home.pipeline.owner` takes a list** of up to three `user` fields:
    `"owner": ["owner", "designer"]`. A record is in someone's pipeline on Home when any of
    the fields names them, and is counted once however many do. A single field name works
    as before.
  - **Home.** "View all" and each stage open the list filtered to the records that name the
    person in any of the fields. The New button fills in the first field with the person
    adding the record.
  - **Reports** shows one table for each owner field: the same records by who sold them and
    by who designs them.
  - No table changes. Run `bun run crm:gen` after changing the config.

- b98f49f: Roles: what someone does in the business decides what Home and the sidebar show them.

  - **`roles` in `crm.config.json`.** Each role has a `label`, the objects its sidebar
    leaves out (`hide`), and its Home: whether the New button is there (`home.create`), and
    its part of the pipeline (`home.pipeline`): which owner fields make a record theirs, the
    whole team's (`team`), or none (`false`). A role changes what is shown, never what can
    be reached: for that, use record scopes.
  - **Several roles.** Someone can hold more than one and gets what any of them is given:
    the records of each, and a sidebar that leaves out only what all of them hide. Someone
    with no role sees what everyone saw before.
  - **The Team page** (`/team`), for the people `access.admins` names: everyone who has
    signed in, with a box for each role. Roles are kept by email, so someone can be given
    theirs before they first sign in. The server refuses both of the page's calls for
    anyone who is not an admin.
  - **Where roles come from is yours to choose.** The CRM keeps them itself by default (the
    Team page). An auth adapter can say instead: `clerk({ roles: 'metadata' })` reads a
    user's public metadata (`roles`, or `role`), and `clerk({ roles: { organization:
    'org_...' } })` their role in one named organization. Or your own code can, with `roles`
    in `src/app/extensions.ts`. Your code wins over the adapter, and the adapter over the
    CRM. With roles kept elsewhere the Team page shows them and changes nothing.
  - **To add roles to a Spool made before this:** add `roles` and `access.admins` to the
    config, and the route file `src/routes/_crm/team.tsx`:

    ```ts
    import { createFileRoute } from '@tanstack/react-router'

    import { teamPage } from '@swirls/spools/pages/team'

    export const Route = createFileRoute('/_crm/team')(teamPage)
    ```

  - **The tables change.** One new table, `team_roles` (email, role, who set it). Run
    `bun run crm:gen`, then `bun run db:push` or plan a migration. Every Spool gets the
    table, with or without roles.
  - "team" can no longer be an object's key: it is the page's address.

  See docs/roles.md.

## 0.4.0

### Minor Changes

- 7602588: Home can show each person their own pipeline and a button that adds a record.

  - **`home` in `crm.config.json`.** `home.create` names an object: Home shows a
    "New <record>" button beside the greeting, which opens the same form as the list and
    then the new record. When it is the pipeline's object, the form starts with the
    person adding it as the owner. `home.pipeline` names the object people sell from, its stage
    (`select`) and owner (`user`) fields, and which stages are `won` and `lost`;
    optionally a `value` (`currency`) field to total and a `closed` (`date`) field.
  - **A shorter Home.** `home.counts: false` leaves the tile per object off Home.
  - **Your pipeline.** With `home.pipeline`, Home shows the signed-in person how many open
    records name them, what they add up to (and the total weighted by stage `probability`,
    when the stages have one), their win rate, and each open stage with its count and
    total. A stage opens the list filtered to it. The win rate is won over won and lost,
    for records closed in the last 90 days when `closed` is set and for every closed
    record otherwise. Someone no record names is shown the whole team's figures.
  - **Reports.** With `home.pipeline`, Reports shows the same figures for everyone: each
    person's open records and total, what they won and lost, and their win rate, with a
    line for the team. New guide anchor `report-pipeline`.
  - **Nothing changes without it.** A config with no `home` key gets the Home page it had.
    Run `bun run crm:gen` after adding the key: it checks the fields and regenerates
    `crm.config.schema.json`. No table changes.
  - **Guides.** Two new anchors, `home-new` and `home-pipeline`, and a step for the
    pipeline in the built-in Home guide, shown only where the pipeline is.

- e3b42d0: Many-to-many relations: a field can hold any number of records of another object.

  - **`"type": "relations"`** in `crm.config.json`, with `to` (the target object) and an
    optional `inverse` (a `relations` field on that object that shows the same links from
    the other side): a contact has many tags, a person is on several teams. Each field that
    owns its links gets a table, `<object>_<field>`, with one row per pair. Run
    `bun run crm:gen` and `bun run db:push` after adding one. Nothing changes for a config
    without the field: it generates the schema it did before.
  - **Reading.** A record brings back `<field>` (id and title of each related record),
    `<field>Ids` and `<field>Count`. Lists, boards and record pages show them as chips.
  - **Writing.** `<field>Ids` takes a list of ids, which replaces the set, or
    `{ add, remove }`. It goes through `createRecord` and `updateRecord` like any field, in
    the same transaction, with a line on the timeline for what was added and removed. Forms
    and table cells use the relation picker with several records ticked. One write names
    at most 1,000 ids (as many as an export writes), a record is never linked to itself,
    and the same pair linked from both sides at once is linked once. Creating, changing and
    deleting a record each hold the records whose links they write, and the links they let
    go of without naming the record at the other end, in one order, before they write. Two
    of them at once then take turns, whichever side or field each started from, and neither
    is ended by the database as a deadlock.
  - **Filters.** "Has any of", "has all of", "has none of", "is empty" and "is not empty"
    (`anyOf`, `allOf`, `noneOf`, `empty`, `notEmpty`) in the filter box, saved views, the
    config's view filters and the assistant's search.
  - **CSV.** Export writes the related titles in one cell, separated by `;`, and import
    matches them by title.
  - **The store** reads the first rows of each group in one query:
    `store.find(table, { order, perGroup: { by: 'sourceId', limit: 100 } })` brings back at
    most 100 rows for each value of `sourceId`. A list reads the links of all its rows this
    way, in two reads for each relations field however many links a row holds.
  - **For a database adapter:** an adapter built on `sqlBackend` or `sqlStore` needs no
    change. One that implements `Backend` itself has three things to do. Its `find` is now
    handed `perGroup` in the query and must cut each group down in the database: on
    Postgres, `selectSql`, `rowsOf` and `findWith` (new in `@swirls/spools/adapter`) do it
    with any way of running a statement. A store whose backend ignores `perGroup` stops
    with an error that says so. A relation in a table description may now say
    `onDelete: 'cascade'`, which an adapter that builds its own DDL from table descriptions
    needs to honour. And `lock` must take the rows of one call in the order of their
    primary keys (`lockSql` does), so two transactions that hold the same rows never wait
    for each other. The three adapters that ship do all three. No new condition was added.
  - **The config** is now refused when an object's table or a relations field's links table
    would be one of the CRM's own tables (an object named `activities`, or `file` with a
    field `uploads`). `crm:gen` already refused these; a server that makes its own tables
    (PGlite) did not.
  - **In your own code:** `formValues` (the form helper behind `RecordForm`) takes a
    `FormData` and answers `{ values, unreadable }`. `listRecords` with `fields` may name
    system columns, and reads the links of the relations fields it names only.
    `fieldTypes[type].column` can be `null` (a `relations` field has
    no column), and a field type you render yourself needs a case for `relations`. An
    assistant workflow that describes how to write fields should mention `<field>Ids`: see
    `swirls/assistant.swirls` in a new Spool.

- a640bf9: Record scopes: one Spool for a business whose groups (branches, regions, teams) must each see only their own records. Add `scopes` to `crm.config.json` (the scope field of each scoped object, and the roles a scope is held with) and say who holds what with `clerk({ scopes: 'organizations', scopesFrom: ['org_...'] })`, `devAuth({ scopes })` or `scopes` in `src/app/extensions.ts`. Every store is then behind a guard that narrows each read, count, change and delete to the scopes of whoever the request is for, so pages, search, reports, exports, imports, the tool API and extensions all keep to it. A Spool without `scopes` is unchanged. The scope tests run on PGlite, Postgres and Prisma.

  With Clerk, a scope is the organization's id (`org_...`), never its slug, which an organization's administrators can rename. A role marked `all` counts only from the organizations named in `everyScopeFrom`, by id: without it nobody reaches every scope, and the server says so when it starts. Every membership and organization is read, a page at a time.

  For everyone, with or without scopes: seven system tables (`activities`, `tasks`, `notes`, `favorites`, `record_folders`, `file_uploads`, `sequence_runs`) gain a nullable `scope` column. Run `bun run crm:gen` and `bun run db:push` (or plan and apply a migration). Nothing else changes until you add `scopes`.

  Turning scopes on: give every record of a scoped object its scope, then run `spools scopes backfill` (add `"db:scopes": "spools scopes backfill"` to your scripts) so rows written before take their record's scope. Workflows that write back through the tool API must send the `grant` from their input as the `X-Spools-Grant` header: the starter's `new_contact` and `enrich_contact` now do, and `crm_event` in `swirls/schemas.swirls` lists `grant`; copy both changes into a Spool made before, and deploy the workflows. A grant is for the one record its workflow was started for (`get`, `update` and `add_note` answer about that record only; `search` and `create` are refused under it), is refused once the person who started the workflow is off the access list, reaches no more than that person holds when it is used (a scope they have lost is lost to their workflows too), and lasts 15 minutes unless `scopes.grantMinutes` says: set it longer for a workflow that waits before it writes back. Running an action, an automation's target or a sequence for a record needs the right to change that record, checked before anything starts. The assistant needs federation, and its record tools are refused in chat. See docs/security.md#record-scopes.

  What the guard refuses besides: deleting a record while records of a scope the deleter can't change point at it (the database would clear their relation), a shared record included; deleting a record that others take their scope from, when a scope field is a relation (that relation is now `ON DELETE RESTRICT` in the schema: `bun run crm:gen` and push, if you have one); changing a record's id; and `*`, or a value a select scope field doesn't offer, as a record's scope. A scope the resolver doesn't list is refused when a record is saved. A refusal is its own failure, `ScopeRefused`, in every store method's failures beside `DatabaseError`: code that names the store's failures in a type adds it, and `catchTag('DatabaseError', ...)` no longer sees refusals. Sequence runs held for want of a scope are left out of each tick's batch, so they never keep later runs from being sent.

  Someone who can't change what a page shows is given no controls for it: no adding, importing or deleting records, no editing in a cell, on a board or in a record's details, no record actions, tasks, notes, logged calls or emails, and no file changes. The server refuses each as before.

  For a database adapter that writes its own `ORDER BY` (one built on `sqlBackend` needs nothing): `OrderBy` has a new form, `{ related: [relation, column], where }`, which the guard hands on in place of `[relation, column]` when the related object is scoped. A row whose related record doesn't meet `where` must sort as a row with none. See docs/database.md#record-scopes. The guard holds a record a new row points at, and a record being deleted while what points at it is counted, so a backend's `lock` must be a real row lock.

  For a file store adapter of your own: the `FileStore` port has a new method, `fileFolder(id)`, which says which folder a file is in (`null` at the top level; a `FilesError` with `status: 404` when the file is gone). A Spool with scopes asks it about a file that a folder's listing, which stops at a limit, didn't reach.

  Also new: `asSystem` in `@swirls/spools/extensions` for scripts, `@swirls/spools/scopes` (the types), the `spools scopes backfill` command, and `/api/files/<id>?folder=<folder id>`, which the file browser's links now carry. A folder listing says whether its reader can change it (`canWrite`, on the listing and on each folder), and `update`, `remove` and `lock` on the store refuse a call with no condition of the caller's own, whoever makes it.

  With many-to-many relations (`"type": "relations"`): a link has no scope of its own and belongs to the scope of each scoped record it joins. Two scoped records are linked only inside one scope (a link across scopes is a `ScopeRefused`, for a role marked `all` too). A link between a scoped record and a shared object's record is the scoped record's: whoever reads that record reads the link, and adding or removing it takes the right to change that record, so a shared record (a tag) shows each person only the linked records of the scopes they hold, in `<field>`, `<field>Ids` and `<field>Count`, in filters, footer counts, exports and the tool API. A list of ids that replaces a field's records removes only the links its writer was shown. A record can't move to another scope while it is linked to scoped records that would stay behind, and can't be deleted while it is linked to a record of a scope its deleter can't change. A links table with a scoped object at either end refuses a call with nobody said. Under a grant made for one record, only that record's links are written. A line on a shared record's timeline counts the scoped records a field gained or lost ("added Contacts: 2") and says "updated Maker" for a relation to a scoped record, where it used to name them. No schema change: a links table has no scope column. A Spool without `scopes` reads and writes links as before.

  Rows are held in one order everywhere (`inHoldOrder` and `holdAll` in `store/hold.ts`): records by table name and then primary key, then rows of links tables by table name. Creating, changing and deleting a record and the guard's own holds all go through it. With scopes, a change also holds the scoped records its relation fields point at, with everything else it names, so a change that points at one record and links to others can't end up waiting on another change for ever, a move of scope included.

  A read of the first rows of each group (`perGroup`) is narrowed before the groups are cut: a person gets the first links of each record that they can reach, and a count of those. For a database adapter of your own under scopes: apply the conditions before `perGroup`, answer `some` and `none` nested and over both kinds of relation, and keep the backend and its pieces (`sqlBackend`, `findWith`, `rowsOf`) inside the adapter. See docs/adapters.md#under-record-scopes. `TableScope` has a third kind, `{ kind: 'link', ends }`, for code that reads a table's `scope`.

  With shared connections: connections are shared across scopes, and a provider's group is a label for which account to use, not a scope. Nothing about who may use a connection changes when `scopes` is on. A handler that uses one still reads and writes records with the access of whoever it runs for.

  Closing what a second review found, before any of this was released:

  - **A row's mark as everyone's is no longer taken at its word.** A note, task, timeline line, favourite, folder, upload or sequence run made on a record while its object was shared is stamped `*`. Once that object is named in `scopes.objects` the stamp is stale: such a row is now out of reach of every scope, and only there for a role with `all`, until `spools scopes backfill` has given it its record's scope. The backfill does that in one check-and-change per batch that never undoes a move made beside it, gives a shared object's rows to everyone when the object is taken out of `scopes.objects`, and is to be run after every change to `scopes.objects`. A server that stays up says at start-up when rows are waiting (`scopesWaiting` in `server/scope-backfill`). A sequence run with a stale stamp is held, not sent. `*` in a record's own scope field is no scope, and a row hung on an object the config doesn't have is refused, or kept with no scope for the system.
  - **Nothing outside the database happens before the right to make the change is known.** An email to a record's address is sent only for someone who may change the record (a read-only person's used to go out, with only its timeline line refused). The app's `before` hooks, a workflow, the app's handlers and the file store are likewise reached only for a change that can go ahead: `mustWrite` now refuses work with nobody said and a change that names a scope its maker can't write, a file's upload is not reserved for a record its uploader can't change, an upload begun by someone who has since lost the right is not passed on or kept, and the library folder is not made for a caller who is given nothing. `sendEmailFn`'s work moved to `sendRecordEmail` in `server/workspace`. A unit test reads the server's source for every such place (`tests/unit/effects-after-checks.test.ts`).
  - **With nobody said, no record is changed, a shared object's included.** The guard refuses it itself (`ScopeRefused`), where it used to be the timeline write that did. Code with nobody signed in that writes a shared object's records now says it is the system (`asSystem`).
  - **Saved views everyone shares are changed only by someone who can change something.** A read-only person, and someone who holds nothing, are refused renaming, re-filtering, rearranging, deleting and resetting them, and are shown "Save as my view" in place of the controls. Views only their maker sees stay theirs. A change to a view no longer makes a private one shared.
  - **A grant's one record goes with the call into the app's own code.** A hook, handler or run target set off by a tool call made under a grant is bound to that record through `@swirls/spools/extensions`: the functions about that record work, and `listRecords`, `countMatching`, `createRecord`, `updateTask`, `deleteTask` and `shareRecordFolder` are refused. `asSystem` lifts it.
  - **A `required` relation's refusal is in words for staff.** Deleting a record that others must have says "This product can't be deleted while parts need it", with or without scopes, where the database's own error named its foreign key.

  Closing what a third review found:

  - **A scope counts only when it is one of this Spool's.** A scope a resolver says a person holds gives them something only when it is holdable: an option of a scoped object's scope field where that field is a select, and for a text or relation field, one the resolver lists (`holdableScopes` in `@swirls/spools/scopes`; every resolver is behind `Scopes.holdable`). Before this, any scope at all, an organization someone made for themselves at Clerk included, let its holder change shared records, shared views, the file library, and whatever else "whoever writes some scope" may. `clerk()` takes `scopesFrom`, the organizations that are scopes, by id: a membership in any other gives nothing, `list` holds only those, and without it no organization is a scope and the server says so. `toGrants` takes them as a third argument. A resolver of your own must `list` its scopes where a scope field is text or a relation.
  - **The backfill gives every row its record's scope, not only rows with none.** After a change of which field holds an object's scope, rows kept the old field's scope, and where both fields use the same scope names the old scope's people went on reading a record's timeline, notes, tasks and files. The backfill now settles any row that carries another scope than its record's, holding the record and reading its scope again in the transaction that writes the row, so a move beside it is waited for or waits. A row on a record with no scope is given none; a row whose record is gone is left. The guard can't close this before the backfill runs, so the start-up check also holds a sample of each table's rows against their records and names what is exposed. `scopesWaiting` answers `{ unsettled, astray }` and `waitingNotices` replaces `waitingNotice`.
  - **Marketing is not written under a record's grant, or from a chat.** `draft_post`, `save_site_profile`, `post_result` and `save_ads` are refused under a grant made for one record, and with scopes on `draft_post` is refused with no grant at all.
  - **Someone who can change nothing changes nothing of the business's.** With scopes on, a read-only person and someone who holds no scope read Marketing and Integrations and are refused every write and everything sent from there, before it happens: posts (draft, edit, schedule, unschedule, publish, release, delete), the website's check and profile, ad results, and connecting, replacing or disconnecting a connection the team or a group shares. The pages show them no controls. Their own connections, guides, favourites and private views stay theirs. A Spool without scopes is unchanged.

  The browser tests gain a server with record scopes laid over the starter's config (`e2e/scoped.ts`), two branches' records and a stand-in file store, and the `e2e_as` cookie that makes a request one of the teammates. `E2E_PORT` now moves six ports: the fourth is left free.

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

- 7602588: Sequences can start when a record reaches a stage, and write to a related record's address.

  - **`when` on an automation.** `{ "on": "deals.updated", "when": { "stage": ["lost"] },
    "run": "campaign:winBack" }` runs only for records whose `select` fields hold one of the
    values named. On `.updated` it runs when a record comes to hold them, not each time a
    record that already does is changed. An automation without `when` runs as before.
  - **A campaign's `emailField` may be a related record's.** `"emailField": "contact.email"`
    on a campaign for deals writes to the contact each deal names. The sequence stays the
    deal's: its timeline, its `stopWhen`. A deal with no contact, or a contact with no
    address, has the email skipped.
  - **`{{relation.field}}` in a subject or body** prints a field of the related record:
    `{{contact.name}}`.
  - **Compose email on a record with no address of its own.** A deal's page offers
    "Compose email" to the first related record that has an address (its contact). The
    message is kept on the deal's timeline.
  - The Workflows page shows an automation's `when` beside it. `crm:gen` checks the fields
    and values each names. No table changes.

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

### Minor Changes

- d066059: Marketing: a page for the business's website, its social posts and its ad results, set up
  under `marketing` in `crm.config.json`.

  - **Website.** The page checks which tracking tags the site carries (Tag Manager, Google
    Analytics, Google Ads, Meta Pixel, LinkedIn Insight) against the ids in the config, and
    gives the install code for the ones that are missing. A `site_profile` workflow reads
    the site so the assistant's drafts sound like the business.
  - **Posts.** Drafts for LinkedIn, X and Facebook pages, published now or at a set time. A
    teammate approves each one: the assistant can draft and nothing more. A post is never
    sent twice.
  - **Ads.** Spend and results by campaign for Meta Ads and Google Ads.
  - **Networks are yours to add.** The CRM reaches the built-in networks itself, with a
    teammate's connected account or a token from the environment. An app adds a network, or
    replaces a built-in one, under `marketing` in `src/app/extensions.ts`. Any channel can
    go through a Swirls workflow instead with `"via": "swirls"`.

  An integration provider can now set `refreshToken: 'optional'`, for a provider that issues
  a long-lived access token and no refresh token (LinkedIn does, for most apps).

  To add it to an existing Spool:

  - Add `src/routes/_crm/marketing.tsx` and `src/routes/api/cron/marketing.ts`, as in the
    starter.
  - Copy `swirls/marketing.swirls` from the starter, and the two new tool workflows
    (`crm_marketing_context`, `crm_draft_post`) in `swirls/assistant.swirls`, then
    `swirls deploy`.
  - Run `bun run crm:gen` and `bun run db:push`: there are three new tables
    (`marketing_sites`, `marketing_posts`, `marketing_ads`).
  - On a serverless host, point a cron job at `/api/cron/marketing`.

  `marketing` is now a reserved route: an object can no longer have that key.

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

- 7166a65: Someone who is signed in but not on the access list gets the "no access" page with a 403.
  It used to come with a 500, which read as a fault of the server's.
