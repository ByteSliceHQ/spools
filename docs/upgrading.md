# Upgrading

The framework is a package, so an update is a version:

```sh
bun update @swirls/spools
bun run gen
# Review schema changes and plan migrations before any local push.
bun run check
```

Read the [changelog](../packages/spools/CHANGELOG.md) first. Breaking changes are listed with what to do
about them. Your own files (`spool.config.json`, `src/`, `swirls/`) never change under you.

## Strict queries and conditional updates

Run `bun run gen` to pick up field and operator checks in the typed client.
No schema change is required. Existing lists stay forgiving. Opt into
[strict queries and conditional updates](search-and-filters.md#strict-reads-and-conditional-writes)
where stale or incomplete data could change a decision. Keep the user's draft on a conflict.

## A list with no view, writes as one (0.14)

One change to what an operation answers, and the rest is new.

- **`records.list` and `records.exportCsv` with no `viewId` are read through no view.** They
  answered through the object's first view, so a count taken without a view was that view's
  count and nothing said so. Now a request that names no view gets every record, newest
  first, unless it carries `filters` or a `sort` of its own. A list page that should open on a
  view names it: ask once, and pass the `id` of the first of `views` in the answer. With
  `useListState`, start the state with that view. A `viewId` that is no view of the object's
  (one deleted since) is refused with `not_found`, where it used to fall back to the first
  view: catch it and open the list with no view.
- **`records.list` answers `dropped`**: the conditions of the request's filters it did not
  apply, each with why. Nothing to change. Read it when a filter seems to do nothing.
- **`bun run db:plan` is `spools plan`** in a new Spool. Change the script in your
  `package.json` from `bun --bun x prisma migration plan` to `spools plan` to have a plan
  refused when the `db` ref is not where your migrations end
  ([When an update changes the tables](#when-an-update-changes-the-tables)).
- **`spools gen` lists the keys of `spool.config.json` nothing reads**, and `bun run gen --
  --prune` takes them out. Run it once after this update: the keys 0.13 removed (a view's
  `type`, `columns` and `groupBy`, an object's `icon` and `sections`, `ui`, `guides`) are
  listed with what became of each, and so is any key that was misspelled all along. `--prune`
  writes the file as plain JSON, so run your formatter after it. What 0.13 removed from
  TypeScript (a module's `routes`, the server functions) still shows as type errors, which
  `bun run check-types` lists.
- **New for your own code**: `writeTogether` and `upsertRecord` from
  `@swirls/spools/extensions` ([Several writes as one](extending.md#several-writes-as-one)).

No table changes.

## Spools is headless only (0.13)

Spools is now a backend and nothing else. The interface it came with has been
removed: a Spool answers an HTTP API, and the front end is the app's own, on any framework.
The config contract, the store, record rules, role access, record scopes, hooks, modules,
adapters, sequences, mailbox sync, files, integrations, marketing, the assistant's server side
and the CLI are as they were.

A Spool made before this version is easiest to move by making a new one with
`bun create @swirls/spools` and copying over what is yours: `spool.config.json`, `src/app`,
`src/spool.server.ts`, `swirls`, `migrations` and `.env`. Then take out of the config the keys
listed below, and run `bun run gen` and `bun run check`.

### The names say Spool

A Spool is the backend for whatever software a business runs on, so the names that said `crm`
now say `spool`. Rename the files and replace the names across your app; nothing in the
database changes.

| Before                                                       | Now                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------- |
| `crm.config.json`, `crm.config.schema.json`                  | `spool.config.json`, `spool.config.schema.json`         |
| `src/crm.types.ts`, its type `Crm`                           | `src/spool.types.ts`, `SpoolObjects`                    |
| `bun run crm:gen`                                            | `bun run gen`                                           |
| `defineSpool({ crm })`                                       | `defineSpool({ config })`                               |
| `crmConfig()`, `crmConfigSchema`, `CrmConfig`                | `spoolConfig()`, `spoolConfigSchema`, `SpoolConfig`     |
| `crmHandler`, `CrmUser`, `listCrmUsers`                      | `staffHandler`, `StaffUser`, `listStaffUsers`           |
| `CrmRecord`, `CrmField`, `CrmObject`, `CrmView` and the rest | `SpoolRecord`, `SpoolField`, `SpoolObject`, `SpoolView` |
| `crm_event`, `crm_assistant` and the `crm_*` tool workflows  | `spool_event`, `spool_assistant`, `spool_*`             |
| the `crm_app` secret, `CRM_APP_*` variables                  | `spool_app`, `SPOOL_APP_*`                              |

In your `.swirls` files rename the schema and the workflows, then run `bun run swirls:check`.
Someone part-way through connecting an account when you deploy starts again, because the
cookie that carries it was renamed.

### The CRM features are modules

Email sequences, mailbox and calendar sync, marketing and contact tracking (logging calls and
meetings, and the activity report) are now [built-in modules](modules.md#built-in-modules). A
Spool has each one only when `src/spool.server.ts` lists it, so to keep what you had, list all
four:

```ts
import { contactTracking, mailbox, marketing, sequences } from '@swirls/spools/modules'

export default defineSpool({
  // ...
  modules: [sequences, mailbox, marketing, contactTracking],
})
```

Listing all four changes no table. Leaving one out means `spools gen` no longer writes its
tables, its operations answer 404, and `campaigns` or `marketing` in `spool.config.json` is
refused until its module is back. `session.get` answers which are listed, as `features`.

What was removed, and what to use instead:

- **Pages, views and components** (`@swirls/spools/pages/*`, `@swirls/spools/ui/*`,
  `@swirls/spools/theme.css`, `@swirls/spools/auth/*/ui`, `@swirls/spools/guides`). Build the
  front end on the HTTP API with the typed client (`@swirls/spools/client`), the TanStack
  Query options (`@swirls/spools/query`) and the hooks that hold the state of a list, a
  record form and a relation picker (`@swirls/spools/react`, or `@swirls/spools/state` on
  another framework). See [Front ends](front-ends.md).
- **The starter's web app**: `src/routes`, `src/router.tsx`, `src/start.ts`,
  `src/spool.ui.ts`, `src/styles.css`, `vite.config.ts`, `server.prod.ts`, `vercel.json`,
  `bun run build` and `bun run demo`. The server is `src/server.ts`, which hands requests to
  `headlessServer()` from `@swirls/spools/headless`. `bun run dev` and `bun run start` run it
  with no build.
- **The framework's own server functions.** Every one is an operation of the HTTP API,
  called by name at `POST /api/v1/<name>`. An app on TanStack Start mounts the API with
  `serveApi` from `@swirls/spools/api/http` and asks it with `startClient` from
  `@swirls/spools/start/client`.
- **Pages and endpoints as route files.** An endpoint of your own is a path under `routes`
  in `src/server.ts`, behind `apiRoute`, `cronRoute` or `publicRoute` from
  `@swirls/spools/handlers`.
- **Browser halves**: `defineSpoolUi`, a module's browser half, slots and panels,
  `useAuth()` and the auth clients. Sign-in is drawn by your front end with the provider's
  own kit. With Clerk, a Spool with no web framework imports `clerk` from
  `@swirls/spools/auth/clerk/backend`, which needs `@clerk/backend` and `APP_URL` set to the
  address of your front end (or `authorizedParties`). See [Signing in](auth.md).
- **Layouts** (`ui` in `spool.config.json`, `spools ui`), **guides** (`guides` in the config,
  `CRM_GUIDES`) and **alerts**. Nothing replaces them: how a page is laid out and what it
  tells people is the front end's.
- **From the config**: an object's `icon` and `sections`; a view's `type`, `columns`,
  `groupBy`, card fields and stored calculations; a role's `record`, `hide` and
  `home.create`; `home.create`, `home.counts` and `home.links`; `assistant.greeting` and
  `assistant.suggestions`. A view is now `{ id, label, sort?, filters }`, a named filter and
  sort, and `records.list` takes `pageSize`, `fields` and `calculations` as input.
- **From a module**: `routes`, `guides` and `sections`. `spools modules` no longer lists
  route files.
- **`bun create @swirls/spools --headless`.** There is one template, and it is headless.

**The vault.** Both vaults are still here: `cipherstash()`, which a new Spool starts with,
and `aes()` with `VAULT_KEY` and `VAULT_OLD_KEYS`. What changed is what happens without
their variables. A production server no longer starts without them (`CS_WORKSPACE_CRN`,
`CS_CLIENT_ID`, `CS_CLIENT_KEY` and `CS_CLIENT_ACCESS_KEY`, or `VAULT_KEY`). On your own
machine, with them unset, a stand-in seals with a key that is in the framework's source: it
lets you work, protects nothing, and what it sealed is refused once the vault has its keys.
One vault does not open what the other sealed, so after changing vaults teammates connect
their accounts again ([Adapters](adapters.md#the-vault)).

This version [changes the tables](#when-an-update-changes-the-tables):

- **`api_keys`** is added. It holds the keys scripts and services call the HTTP API with
  ([API keys](front-ends.md#api-keys)). It is empty until someone runs `spools keys create`,
  and never read unless the server is given `keys: true`.
- **`guide_progress`** and the **`type` column of `saved_views`** are removed. A migration
  plan is refused until you say it may delete them ([Deployment](deployment.md)). PGlite
  keeps the column and what it holds, and stops requiring it when the server starts, so a
  `.data/pglite` from before the update keeps working.

More to know:

- `bun run gen` also writes `src/spool.types.ts`, the types of your records for a front
  end or a script. Commit it with the other generated files, and add it to what your
  formatter and linter leave alone. If CI checks that generated files are up to date, add
  it there too.
- **Clerk checks which front end a session was issued to.** On a production server,
  `clerk()` takes a session only when Clerk issued it to the origin of `APP_URL`. If people
  use the Spool at another address than `APP_URL` (a second domain, `www`), name every one:
  `clerk({ authorizedParties: ['https://api.example.com', 'https://www.example.com'] })`.
- **A sign-in link is spent only from your own site.** With Better Auth,
  `/api/auth/magic-link/verify` opened from another site goes to `/sign-in` and signs nobody
  in.
- **A repeated write shows less once access changes.** An `Idempotency-Key` repeat by
  someone whose scopes or role access changed since the first answer gets its status with
  `Idempotent-Body: withheld`, as a Spool with no vault always answers.

## When an update changes the tables

The changelog says when a version changes the tables, and what changes. What you run then
depends on how each of your databases is kept up:

| The database                       | What to run after `bun run gen`                                                          |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| A Postgres you push to (`db:push`) | `bun run db:push`                                                                        |
| A deployed Postgres                | Commit the plan and use the [database release gate](deployment.md#database-release-gate) |
| PGlite (`.data/pglite`)            | Nothing. The server brings it up to date when it starts                                  |

Existing projects can use `bun x spools db status`, `migrate` and `verify` directly after configuring a trusted target. The new starter aliases are `db:preflight`, `db:deploy` and `db:verify`. The older `db:migrate` script remains ungated.

If you push to a local database and migrate production, plan the migration before you push.
`db:plan` starts from the `db` ref (`migrations/app/refs/db.json`), and `db:push` moves that
ref on to the new tables, which leaves the plan nothing to start from. There is no ref at all
when you have only ever migrated, and a ref that is behind when the last migration was
applied with `db:migrate`. In each case `db:plan` plans nothing and prints the command to
run, which says where to start:

```sh
bun run db:plan -- --name <update> --from <the last migration's folder name>
```

Read the plan before you apply it: it lists each operation and the SQL. A plan that would
delete or rename a column is refused until you say so ([Deployment](deployment.md)), and the
changelog says when an update needs that. Running `db:push` or `db:migrate` a second time
changes nothing.

PGlite adds what is missing and drops an index a table no longer declares
([Database](database.md#pglite)). It never drops a table or a column, so there is nothing to
back up first and nothing to delete. A column its table no longer describes stays, and is
no longer required.

## Enabling durable operations

Skip this step if you do not use [durable operations and quotas](modules.md#durable-operations-and-quotas).
Register the module, regenerate, review and migrate its two tables, and verify hardening
before routing requests to the new handlers. Stop any previous dispatcher first.
Preserve outstanding request ids and existing usage until you have reconciled them.
A timeout alone cannot tell you whether a provider performed the work.

## Versioning

- The framework follows semantic versioning. Before 1.0, minor versions can include
  breaking changes.
- `"version"` in `spool.config.json` is the config format version. It changes only when
  the format breaks, and `bun run gen` tells you if your config is on an older one.
- The names of the HTTP API's operations, and the shape of what each takes and answers, are
  a public contract. A change to one is listed as breaking.

## Modules, record rules, role access and your own door (0.7)

A Spool with no `modules` and none of the new config keys works as before, apart from what
[changes without any new key](#what-changes-without-any-new-key). Everything else is off until
the config or `src/spool.server.ts` says otherwise.

### The database

| Table or column       | When                                            | Holds                                                                                     |
| --------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `change_signals`      | Always                                          | A "last changed" mark for each object and record ([Database](database.md#change-signals)) |
| `idempotent_requests` | Always                                          | Writes sent with an `Idempotency-Key` ([Extending](extending.md#idempotent-requests))     |
| `activities.field`    | Always                                          | For a change line, the key of the field it changed. Empty on lines written before         |
| `rate_limit_slots`    | Only with `rateLimits: storeRateLimits()`       | Rate limits counted in the database ([Adapters](adapters.md#rate-limits))                 |
| `<module>_<table>`    | Only with a module that keeps tables of its own | A module's private tables ([Modules](modules.md#private-tables))                          |
| A unique index        | Only for each `unique` rule in the config       | The rule, partial when it has `where` ([Database](database.md#uniqueness-rules))          |

Nothing is renamed or dropped, so no plan needs to be told it may delete anything.

```sh
bun update @swirls/spools
bun run gen
bun run db:push                                   # a database you push to
bun run db:plan -- --name modules-and-rules       # or one you migrate:
bun run db:migrate                                # commit the migration, then apply it
bun run check
```

PGlite adds the tables and the column as the server starts.

### What changes without any new key

- **`modules` in `spool.config.json` is now the modules' settings.** Before, a key the config's
  schema didn't know was ignored. Now settings under `modules.<name>` for a module that
  `src/spool.server.ts` doesn't list are refused when the server starts and by
  `bun run gen`, and so are settings for a module that takes none. If your config has a
  `modules` key of its own, rename it.
- **The tool API wraps every timeline line.** The summary, body and author of each line that
  `get` hands a workflow or the assistant are now `{ "untrusted": true, "text": "..." }`, not
  a string, whoever wrote the line. A workflow of yours that reads a record's timeline reads
  `.text`. Copy the two lines about wrapped values from the starter's
  [`swirls/assistant.swirls`](../apps/starter/swirls/assistant.swirls) into your assistant's
  instructions, then `swirls deploy`. See [Swirls](swirls.md#the-assistant).
- **New scripts.** A new Spool has `"db:rules": "spools rules"` in `package.json`. Add it, or
  run `bunx spools rules`.
- **Fixes.** The Prisma adapter names each column of an included record once.

### Modules

Listing a module is two edits ([Use a module](modules.md#use-a-module)): `modules` in
`src/spool.server.ts`, and its settings in `spool.config.json`. `bunx spools modules` lists
what each module adds.

### Record rules

- **Uniqueness rules** (`unique` on an object) are unique indexes. Run `bun run db:rules`
  (`spools rules`) after adding one and before `db:push` or `db:plan`: Postgres refuses to
  make the index over records that already break the rule. See
  [Database](database.md#uniqueness-rules).
- **A clash is a `Conflict`**, with the rule's name and your message, on every store. Code
  that relied on a constraint of your own (a migration adding a unique or exclusion
  constraint, and code that read the database's refusal) can move to `unique` in the config.
  Drop your own constraint in the same migration, or keep it: PGlite and Prisma leave a
  constraint they didn't make alone.
- **Hooks that guarded fields** (refusing a change to a field once written, keeping a field to
  the server, writing a correction trail) can become `immutable`, `lock`, `readonly` and `audit`
  ([Record rules](configuration.md#record-rules)). A `readonly` field is refused from a person's
  write before your `before` hook runs. Your hook, and code writing with `actor: null`, may
  still set it. An `audit.note` field must itself be `readonly`.
- **A locked record is deleted only by the server's own work.** A person, the assistant and
  code with nobody said are refused the delete of a record its `lock` holds, of a record its
  parent locks (`parentLock`), and of a parent that locks others. Code that must remove one (an
  erasure request, a submission made by mistake) does it inside `asSystem`, behind a check of
  your own for who may ask. See [Security](security.md#locks-and-deleting).
- **`beforeDelete`** is a new hook: throw in it to refuse a delete.

### Role access

`access` on a role, `access.default` and `assistant.deny` narrow what people and the
assistant reach ([Roles](roles.md#access)). Without any of them nobody's reach changes.
Once the config has one:

- **Your own code runs with the role access of the teammate it runs for.** A hook, a handler,
  a run target, a `staffHandler` or an `apiRoute` reads and writes through
  `@swirls/spools/extensions` as that person: an object their roles deny is not found, and a
  change to one they only read is refused. A hook that writes an object the person who caused
  it is kept from (an office-only ledger line when a designer closes a job) now fails until
  that write is inside `asSystem` ([Hooks and role access](extending.md#hooks-and-role-access)):

  ```ts
  import { asSystem, createRecord } from '@swirls/spools/extensions'

  await asSystem(() => createRecord('ledger', { jobId: record.id, amount }, actor))
  ```

- **A read-only object changes nothing of what hangs off its records.** Someone who only reads
  jobs adds no note, task or logged call to one, completes no task on one, sends it no email,
  starts no action or sequence for it, and adds, renames, moves or deletes no file in its
  folder or a folder inside it. A role with `"readOnly": true` changes nothing in the file
  library, shared views, marketing or shared connections either. Your own code's
  `addActivity`, `createTask` and `createNote` keep to the same for the teammate it runs for:
  wrap the server's own bookkeeping in `asSystem`. A file is opened or changed through the
  folder it is in for anyone role access keeps something from, so a link to
  `/api/files/<id>` adds `?folder=<the folder's id>`.
- **`asSystem` lifts role access as well as record scopes.** Code already inside it reaches
  every object. Keep its uses few, and never hand what it read to someone it is kept from.
- **Code with nobody behind it holds no role.** A cron route, a script, a `publicRoute` and
  the config's automations are not narrowed, and `access.default` does not apply to them.
- **Timeline lines stop naming records of a denied object.** A change to a relation that
  leads to an object any role, `access.default` or `assistant.deny` keeps from someone is
  written "updated Client", for everyone who reads the record. Lines written before are not
  changed until you run `bunx spools timeline redact`, once, after adding the first `deny`.
  It can't fix a line written under a label the field no longer has, nor a title in a note,
  an email or a line your own code wrote ([Roles](roles.md#access)).
- **The assistant is not narrowed by roles.** Name the objects it must never reach in
  `assistant.deny`.

### Live updates

Off until `"live": { "seconds": 20 }` is in the config
([Live updates](configuration.md#live-updates)). A front end asks what changed with the
`changes.since` operation.

### Your own door

Endpoints for people who are not teammates are built from helpers in
`@swirls/spools/extensions`, behind `publicRoute`
([Building your own door](extending.md#building-your-own-door)). Three things to set where
it runs ([Deployment](deployment.md#your-own-door)): `TRUST_PROXY`, your front end's origins
for `verifyToken`, and `CLERK_JWT_KEY` with `clerk()`. `apiRoute(name, answer, {
idempotency: {} })` gives a teammate's endpoint the same once-only writes.

If you built on this version before it was released, four things changed on the way:

- `callerAddress(headers)` answers `null` when the address can't be known (`TRUST_PROXY`
  unset or mistyped). There is no shared stand-in value. Skip the address limit for `null`,
  or refuse: never count a limit under it.
- `idempotent` takes only a caller made with `verifiedCaller(namespace, ...verifiedIds)`.
- A rate limiter of your own implements `consume` and `wait` beside `hit` and `record`.
- A person who could delete a record under its own `lock` no longer can (above).

## Record scopes

A Spool without `scopes` in `spool.config.json` needs the schema change and nothing more
(`bun run gen`, `bun run db:push`): seven system tables gain a `scope` column that stays
empty. Before you add `scopes`, and each time you change it:

- **Run `bun run db:scopes` after every change to `scopes.objects`**, not only the first
  time. It gives the rows that hang off records (timeline, tasks, notes, favourites, folders,
  uploads, sequence runs) their record's scope, where they have none or carry one from
  before the change. Until it has run, rows on a newly scoped object's records are only
  there for a role with `all`, and their sequence runs are held. A server that stays up says
  at start-up when rows are waiting. See [Security](security.md#record-scopes).
- **Code with nobody signed in changes no record until it says it is the system.** With
  scopes on, a script, a webhook or an endpoint of your own that creates or changes records
  with nobody behind it is refused, for a shared object's records too. Wrap the work in
  `asSystem` from `@swirls/spools/extensions`.
- **A workflow's write-back binds your hooks to its record.** With scopes on, a hook or an
  automation's handler set off by a tool call made under a grant reaches, through
  `@swirls/spools/extensions`, the one record the grant was made for. One that lists or
  creates other records there needs `asSystem`. See
  [Extending](extending.md#hooks-and-record-scopes).
- **Remove links that cross scopes.** A [`relations`](configuration.md#many-related-records)
  field between two scoped objects may hold links made before scopes were on that join
  records of two scopes. They are left as they are and shown only to someone who holds both,
  and such a record can't move scope or be deleted by someone who holds one. Unlink them as
  head office.
- **Send the grant back.** Workflows that write through the tool API send the `grant` from
  their input as the `X-Spools-Grant` header. See [Swirls](swirls.md#record-scopes).
- **Name the scopes there are.** A scope a person holds counts only when it is one of this
  Spool's: an option of the scope field where that is a select, and otherwise one the
  resolver lists. With Clerk organizations, name the ones that are scopes with
  `clerk({ scopes: 'organizations', scopesFrom: ['org_...'] })`; without it no organization
  is a scope. A resolver of your own needs `list` where a scope field is text or a relation.
  The server says at start-up when nothing is listed. See [Signing in](auth.md#record-scopes).
- **Someone who can change no record changes nothing else.** With scopes on, a read-only
  person and someone who holds no scope read marketing and integrations and are refused
  every change there: posts, the website's check and profile, ad results, and the accounts
  the team shares. If the people who run your marketing hold no scope, give them one with a
  role that writes.
- **Change a scope field with the server stopped.** If you move an object's scope to another
  field, run `bun run db:scopes` before anyone signs in again: until it has run, rows on a
  record are still read by the scope the old field gave them.

For code of yours that imported the server's modules: sending a record an email is
`sendRecordEmail` in `@swirls/spools/server/workspace`, and a store method can fail with
`ScopeRefused` beside `DatabaseError`.

## From a copy of the repository

Before Spools was a package, an app was a copy of the whole repository that merged updates from it. Moving
one over changes no data: the tables are the same, column for column, and `spool.config.json`
and every environment variable keep their names.

1. **Make a Spool** in a folder of its own with `bun create @swirls/spools`, and copy what is
   yours over it: `spool.config.json`, `src/app`, `swirls`, `migrations` and `.env`. Keep your
   repository's history by doing this on a branch of it. The copy's pages are not carried
   over: the front end is one you build ([above](#spools-is-headless-only-013)).
2. **Say what it runs on** in `src/spool.server.ts`. These are the services a copy used, so
   nothing behaves differently:

   ```ts
   export default defineSpool({
     config,
     extensions,
     auth: clerk(),
     database: prisma({ contract }),
     files: flashdrive(),
     email: resend(),
     vault: cipherstash(),
     agents: swirls(),
   })
   ```

3. **Change your imports.** In `src/app/extensions.ts`, `'../core/extensions'` and
   `'../server/extension-api'` are both `'@swirls/spools/extensions'`.
4. **Change your own server code** that used the database: it asks for `Store` instead of
   `Database` ([Database](database.md#using-the-store)). `AuthError` replaces `ClerkError` and
   `AgentsError` replaces `SwirlsError`.
5. **Find a home for changes you made to the framework.** Most fit an extension point:
   [hooks and handlers](extending.md), or an [adapter](adapters.md). Open an
   issue for one that doesn't.
6. Run `bun run gen` and `bun run check`. `gen` should leave `prisma/schema.json`
   exactly as it was, which is how you know the database needs no change.

The Resend webhook is at `/api/webhooks/email`. On a host with no long-lived process, set
`SERVERLESS=1` ([Deployment](deployment.md#a-host-with-no-long-lived-process)).
