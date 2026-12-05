# Architecture

A Spool is the backend of a business's software. It is three things put together in `src/spool.server.ts`: a
config that describes your business, your own code, and the services it runs on.

```ts
export default defineSpool({ config, extensions, auth: clerk(), database: postgres(), ... });
```

The framework is a package, `@swirls/spools`. Your repository holds what is yours, so a new
version is a new version number. It draws nothing: a front end of your own asks it over HTTP.

## The picture

```
spool.config.json ── spools gen ──▶ prisma/schema.*, spool.config.schema.json, src/spool.types.ts
       │
       ▼
defineSpool({ config, extensions, modules, auth, database, files, email, vault, agents, rateLimits })
       │                                   └─ adapters, one for each port
       ▼
Your front end, scripts ─ HTTP API (server/http.ts) ─▶ operations (server/operations) ─┐
Your server's own code ── callAs (server/api.ts) ────▶ operations ─────────────────────┤
Swirls ─── tool API (server/tools.ts) ─────────────────────────────────────────────────┤
Scheduler ─ cron routes (api/*) ───────────────────────────────────────────────────────┤
Outsiders ─ your own endpoints (publicRoute) ──────────────────────────────────────────┤
                                                     ▼
                    boundary (server/runtime/boundary.ts): who is asking, typed errors, cancellation
                                                     │
                                                     ▼
                    service.ts ─▶ records.ts ─▶ Store ─▶ your database adapter
                        │             │
                        │             └─ record rules, role access, change signals
                        ├─▶ hooks        (your src/app/extensions.ts)
                        ├─▶ timeline     (activities table)
                        └─▶ automations  (actions.ts ─▶ run targets)

  ports (server/runtime/, server/store/): Auth, Store, FileStore, Email, Vault, Agents,
  RateLimiter, each provided by an adapter, with its time limit and retries in one table
  (policies.ts)
```

Paths on this page are inside `packages/spools/src` unless they start with the name of
one of your own files.

## Yours and the framework's

| Yours: edit freely      | What it is                                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `spool.config.json`     | Your Spool: objects, fields, views, actions, automations, sequences, [record rules](configuration.md#record-rules) and [roles](roles.md) |
| `src/spool.server.ts`   | Your Spool: which [adapters](adapters.md) it runs on and which [modules](modules.md) it uses                                             |
| `src/server.ts`         | The server: `headlessServer`, which front ends may call it, and your own endpoints                                                       |
| `src/app/extensions.ts` | Handlers, hooks, run-target kinds, email transport, integration providers                                                                |
| `swirls/**`             | Your Swirls workflows and assistant                                                                                                      |
| `scripts/seed.ts`       | Demo data                                                                                                                                |

| Generated: never edit                                                                                                | Source            |
| -------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `prisma/schema.prisma`, `prisma/schema.json`, `prisma/schema.d.ts`, `spool.config.schema.json`, `src/spool.types.ts` | `bun run gen`     |
| `migrations/**`                                                                                                      | `bun run db:plan` |

| The framework: `packages/spools` (`@swirls/spools`)             | What it is                                                                                                                                                 |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/**`                                                   | The config contract, the field types, the generator, and the pure rules the server and a front end share (filters, scopes, roles, list and form state)     |
| `src/server/**`                                                 | Operations, records, the service layer, the tool API, sequences, the ports and the Effect runtime (`src/server/runtime/`), the store (`src/server/store/`) |
| `src/adapters/**`                                               | The adapters that ship with it, by port                                                                                                                    |
| `src/api/**`                                                    | The handlers behind `/api/*`                                                                                                                               |
| `src/headless.ts`                                               | `headlessServer`: the HTTP API and every handler in `src/api` as one handler, with no web framework                                                        |
| `src/client.ts`, `src/query.ts`, `src/react.ts`, `src/state.ts` | The optional kit for a front end: the typed client, TanStack Query options, and the state of a list, a form and a relation picker                          |
| `src/start.ts`, `src/start-client.ts`                           | The binding to TanStack Start, for an app on it that has a Spool inside                                                                                    |
| `src/cli/**`                                                    | The `spools` command                                                                                                                                       |

If you need something the extension points don't cover, open an issue: the aim is
that nobody has to patch the framework.

## From the config to the schema

`spool.config.json` is the contract (`core/config-schema.ts`). `bun run gen` (`spools gen`)
checks it, with each module's part merged in, and writes what is made from it: Prisma's
schema for the database, a JSON Schema of the config for your editor, and
`src/spool.types.ts`, the types of your records for a front end or a script. A database you
push to or migrate follows the generated schema, and PGlite brings itself up to date when the
server starts ([Database](database.md)). The server reads the same config when it runs, so
nothing about an object is said twice.

## The Spool, ports and adapters

`defineSpool` puts the config, your extensions, the modules and the adapters together, once
for each process. The framework asks for a **port** (`yield* Store`) and never imports an
adapter, a vendor's SDK or your app; lint refuses it. Each port has a stand-in for tests, and
its time limit and retries come from one table (`policies.ts`). See [Adapters](adapters.md).

Feature sets that plug in from outside the app are [modules](modules.md), listed in `modules`
in `defineSpool`. Each brings config, code, private tables and settings, and is put together
with the app's when the Spool is defined (`core/compose.ts`): in order, refusing anything two
of them define. `defineSpool` merges each module's part of the config into the app's and
checks the whole against the contract, and composes their hooks (modules in order, then the
app). Everything after (`service.ts`, the registries, the store, `spools gen`) sees one
config and one set of extensions, as with no modules.

## Operations are the way in

Everything the Spool does for whoever asks is an **operation**, defined once
(`server/operations`): its name (`records.list`, `tasks.create`), whether it reads or writes,
what it takes, who may ask, and the program that answers. Every way in is made from them:

- **The HTTP API** (`server/http.ts`, `httpApi`) answers each at `POST /api/v1/<name>`, lists
  them at `GET /api/v1` and describes them as OpenAPI at `GET /api/v1/openapi.json`. A caller
  is known by the session cookie, a sign-in token or an API key
  ([Front ends](front-ends.md#who-is-asking)).
- **`callAs`** (`server/api.ts`) runs one from the server's own code as a teammate.
- **An app's own server functions**, on TanStack Start, run one with `staffHandler`.

So a rule that holds for one way in holds for all of them. An operation never checks who is
asking. The boundary does, before the operation runs.

`headlessServer` (`src/headless.ts`) is a whole Spool as one `Request` to `Response` handler:
the HTTP API, the built-in endpoints in `src/api` (sign-in, files and uploads, the
assistant's chat, connecting an account, the tool API, the email webhook, the cron routes,
unsubscribing, `/healthz`) and the endpoints your app names under `routes`. It also starts
what a server starts: the report of the environment, the check of the config's run targets,
and the schedules for sequences, mailbox sync and scheduled posts. Nothing on the server's
side imports a web framework but `src/start.ts` and `src/start-client.ts`.

## Layers

- **The boundary** is where a request becomes an [Effect](https://effect.website)
  program. The HTTP API runs each operation through it, and an endpoint uses a route adapter
  (`apiRoute`, `cronRoute`, `publicRoute`, `toolRoute`). It asks the auth adapter for the
  session and reads the request before the program starts, checks the access list, runs the
  program on the process's one runtime, interrupts it if the caller goes away, and turns a
  typed error into a status and a message written for staff. See
  [Writing server code](server-code.md).
- **`records.ts`** is the data layer: config-driven CRUD, search and filters. It
  validates every write against the field definitions and the object's
  [record rules](configuration.md#record-rules) (`record-rules.ts`), and checks
  [role access](security.md#role-access) on every read and write (`object-access.ts`), so
  both hold whoever calls it. After a change is kept it marks what changed
  (`signals.ts`), which is what `changes.since` answers from
  ([live updates](configuration.md#live-updates)).
- **`service.ts`** is what callers use to change records. It wraps the data layer
  with extension hooks, timeline entries and automations, so a change behaves the
  same whether it comes from a front end, a script or the assistant.
- **`views.ts`** merges the views in the config with the ones people saved,
  and **`workspace.ts`** holds tasks, notes, favourites, reports and CSV export.
  Neither goes through `service.ts`: they aren't config objects, so hooks and
  automations don't apply to them.
- **`actions.ts`** resolves `"run": "<kind>:<name>"` targets through a registry:
  `swirls`, `campaign` and `local` are built in, and extensions can add kinds.
- **Entry points** authenticate, then call the service: the HTTP API checks the caller and
  the access list, and the tool API and the cron routes each check a bearer token. An
  endpoint behind `publicRoute` is the one entry the framework checks nothing for: a webhook
  checks its signature, and [a door of your own](extending.md#building-your-own-door) for
  people who are not teammates checks its callers with the helpers in
  `@swirls/spools/extensions`.
- **Your code stays plain TypeScript.** Hooks and handlers in
  `src/app/extensions.ts` return promises.

All of the framework's server code is written with Effect. The few files that stay
plain TypeScript (the Spool itself, the start-up code, the pure SQL compiler) are
listed in `.oxlintrc.json`.

## The front-end kit

A front end needs nothing from the framework but HTTP. For one in TypeScript there is an
optional kit, none of which draws anything ([Front ends](front-ends.md)):

| Import                        | What it is                                                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `@swirls/spools/client`       | `createClient<SpoolObjects>()`: every operation by name, typed, with your objects' fields from `src/spool.types.ts` |
| `@swirls/spools/query`        | `createQueries`: the same operations as query and mutation options for TanStack Query                               |
| `@swirls/spools/react`        | `useListState`, `useRecordForm`, `useRelationSearch`: state only, no markup                                         |
| `@swirls/spools/state`        | The pure rules behind those hooks, for any framework                                                                |
| `@swirls/spools/api/http`     | `serveApi`: the API mounted in the routes of an app on TanStack Start                                               |
| `@swirls/spools/start/client` | `startClient`: the typed client that asks in-process on the server and over HTTP in the browser                     |

What a front end hides or offers is for its own sake. The server is what refuses.

## Registries

Two registries keep features open for extension, and a module is a third way in: it brings
entries for the others and more.

| Registry    | File                                                                           | Adds                                                                 |
| ----------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Field types | `core/field-types.ts` (schema, column, validation)                             | A new `type` for fields                                              |
| Run targets | `runTargets` in your `src/app/extensions.ts`                                   | A new `"<kind>:<name>"` for actions and automations                  |
| Modules     | `modules` in your `src/spool.server.ts` (`core/modules.ts`, `core/compose.ts`) | A feature set: objects, hooks, handlers, private tables and settings |

The rest of what your code adds goes through `src/app/extensions.ts` (hooks, handlers,
integration providers, marketing networks, the email transport, role and scope sources) and
through [adapters](adapters.md), one for each port.

See [Extending](extending.md) for worked examples.

## Addresses

The API is at `/api/v1` unless `basePath` says otherwise, and the built-in endpoints are
under `/api`, with `/unsubscribe` and `/healthz` beside them. The pages those lead back to
(after sign-in, after connecting an account, the unsubscribe page) are your front end's to
draw. An address under `routes` is looked at after the Spool's own, which it can't take.

## Request flow: a new record

1. A front end calls `records.create` for a contact (or the assistant does, through the tool
   API). The entry point checks who is asking, then calls `service.createRecord`.
2. `service.createRecord` runs `beforeCreate` hooks (each module's, then yours),
   validates the record against its fields and rules and inserts it, writes a timeline
   entry, runs `afterCreate` hooks, then fires `contacts.created` automations. The data layer
   refuses a person whose roles deny contacts, or only read them: nothing is written, and
   no `after` hook or automation runs.
3. The `swirls:new_contact` automation starts a Swirls workflow with
   `{ objectKey, record, actor, trigger }`.
4. The workflow qualifies the contact with AI, emails your team, and writes its
   summary back through `POST /api/swirls/tools/add_note`, which saves a note on
   the record.

## Data model

Every object in the config becomes a table with real, typed columns, plus `id`,
`created_at`, `updated_at`, `created_by`, and three dates kept from the record's
activities and tasks so that lists can filter and sort by them:
`last_activity_at`, `last_contacted_at` and `next_task_due` (`refreshStats` in
`server/records.ts`). A [`relations`](configuration.md#many-related-records) field has a links
table of its own (`contacts_tags`), with one row per pair of records. With
[record scopes](security.md#record-scopes), a scoped object's records say their scope in a
field of their own, the rows that hang off a record carry a copy of it in `scope`, and a link
belongs to the scope of each scoped record it joins. These system tables are always present (`server/store/tables.ts`), and an adapter may add its own:

| Table                 | Holds                                                                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `activities`          | The timeline for any record. Full-text indexed (`activities_search`) for search                                                          |
| `tasks`               | To-dos with a due date and assignee, optionally linked to a record                                                                       |
| `notes`               | Titled notes, optionally linked to a record. Full-text indexed (`notes_search`) for search                                               |
| `saved_views`         | Views people made, and their changes to config views                                                                                     |
| `favorites`           | Each user's starred records                                                                                                              |
| `email_suppressions`  | Addresses that bounced, complained or unsubscribed                                                                                       |
| `mailbox_sync`        | How far the mail and calendar sync has read each of a teammate's mailboxes. No credentials                                               |
| `record_folders`      | Which folder in the file store is a record's own. The folders and files themselves are in the store                                      |
| `file_uploads`        | A file on its way into the store, until the store confirms it                                                                            |
| `integrations`        | Accounts teammates connected, a teammate's own or shared, their OAuth tokens sealed by the vault first                                   |
| `sequence_runs`       | Each record's place in an email [sequence](campaigns.md): which email is next and when it is due                                         |
| `team_roles`          | The [roles](roles.md) `roles.assign` gives each person, by email                                                                         |
| `marketing_sites`     | What the last check of the business's website found, and what the assistant learned from it. See [Marketing](marketing.md)               |
| `marketing_posts`     | Social posts: drafts, the ones waiting for their time, and what went out                                                                 |
| `marketing_ads`       | Each ad campaign's results as last read from its network                                                                                 |
| `idempotent_requests` | Writes sent with an `Idempotency-Key`: who claimed each, and the answer to give again. See [Extending](extending.md#idempotent-requests) |
| `api_keys`            | The keys scripts and services call the HTTP API with, sealed by the vault. See [Front ends](front-ends.md#api-keys)                      |
| `change_signals`      | A "last changed" mark for each object and record, which `changes.since` answers from. See [Database](database.md#change-signals)         |

A [module](modules.md#private-tables) may keep tables of its own, named after it
(`approvals_decisions`). Like an adapter's, they are not Spool objects. Of the adapters that
ship, `storeRateLimits()` counts in `rate_limit_slots`
([Adapters](adapters.md#rate-limits)). Each `unique` rule of an object is a unique index on
its table ([Database](database.md#uniqueness-rules)).

All tables have row-level security enabled with no policies. The app connects as a
privileged role, which bypasses RLS. Supabase's Data API roles get nothing.
