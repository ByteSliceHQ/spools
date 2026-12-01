# Upgrading

The framework is a package, so an update is a version:

```sh
bun update @swirls/spools
bun run crm:gen
bun run db:push                # a database you push to; for one you migrate, see below
bun run check
```

Read the [changelog](../packages/spools/CHANGELOG.md) first. Breaking changes are listed with what to do
about them. Your own files (`crm.config.json`, `src/`, `swirls/`) never change under you.

## When an update changes the tables

The changelog says when a version changes the tables, and what changes. What you run then
depends on how each of your databases is kept up:

| The database                                     | What to run after `bun run crm:gen`                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| A Postgres you push to (`db:push`)               | `bun run db:push`                                                                     |
| A Postgres you migrate (`db:plan`, `db:migrate`) | `bun run db:plan -- --name <update>`, commit the migration, then `bun run db:migrate` |
| PGlite (`.data/pglite`)                          | Nothing. The server brings it up to date when it starts                               |

If you push to a local database and migrate production, plan the migration before you push.
`db:plan` starts from the `db` ref (`migrations/app/refs/db.json`), and `db:push` moves that
ref on to the new tables, which leaves the plan nothing to start from. `db:plan` then stops
with `MIGRATION.HASH_NOT_IN_GRAPH`. It stops with `MIGRATION.PLAN_ORIGIN_UNKNOWN` when there
is no ref at all, because you have only ever migrated. Either way, say where to start:

```sh
bun run db:plan -- --name <update> --from <the last migration's folder name>
```

Read the plan before you apply it: it lists each operation and the SQL. A plan that would
delete or rename a column is refused until you say so ([Deployment](deployment.md)), and the
changelog says when an update needs that. Running `db:push` or `db:migrate` a second time
changes nothing.

PGlite adds what is missing and drops an index a table no longer declares
([Database](database.md#pglite)). It never drops a table or a column, so there is nothing to
back up first and nothing to delete.

## Versioning

- The framework follows semantic versioning. Before 1.0, minor versions can include
  breaking changes.
- `"version"` in `crm.config.json` is the config format version. It changes only when
  the format breaks, and `bun run crm:gen` tells you if your config is on an older one.
- New pages and endpoints are new route files. The changelog gives them to you to copy;
  until you do, the feature is off.

## Record rules, role access and live updates (0.7)

The update adds one system table, `change_signals`, and nothing else to the database of a
config that uses none of the new keys: `bun run crm:gen`, then `bun run db:push`, or
`bun run db:plan -- --name change-signals` and `bun run db:migrate`. PGlite adds it as it
starts. Everything works as before until the config says otherwise.

- **Uniqueness rules** (`unique` on an object) are new unique indexes. Run `spools rules`
  (`bun run db:rules`) after adding one and before migrating: Postgres refuses to make the index
  over records that already break the rule. See [Database](database.md#uniqueness-rules).
- **Code that relied on hand-written constraints** (a migration of your own adding a unique or
  exclusion constraint, and code that read the database's refusal) can move to `unique` in the
  config: the refusal becomes a `Conflict` with your message, on every store. Drop your own
  constraint in the same migration, or keep it: PGlite and Prisma leave a constraint they
  didn't make alone.
- **Hooks that guarded fields** (refusing a change to a field once written, keeping a field to
  the server, writing a correction trail) can become `immutable`, `lock`, `readonly` and `audit`
  ([Record rules](configuration.md#record-rules)). A `readonly` field is refused from a person's
  write before your `before` hook runs; your hook, and code writing with `actor: null`, may
  still set it.
- **Role access** (`access` on a role, `access.default`) narrows what people reach. Without
  either nobody's reach changes, and roles still only shape Home and the sidebar.
- **Live updates** are off until `"live": { "seconds": 20 }` is in the config. Pages call one new
  server function (`changedSinceFn`), which needs no route file.

## Record scopes

A Spool without `scopes` in `crm.config.json` needs the schema change and nothing more
(`bun run crm:gen`, `bun run db:push`): seven system tables gain a `scope` column that stays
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
  person and someone who holds no scope read Marketing and Integrations and are refused
  every change there: posts, the website's check and profile, ad results, and the accounts
  the team shares. If the people who run your marketing hold no scope, give them one with a
  role that writes.
- **Change a scope field with the server stopped.** If you move an object's scope to another
  field, run `bun run db:scopes` before anyone signs in again: until it has run, rows on a
  record are still read by the scope the old field gave them.

For code of yours that imported the server's modules: what `sendEmailFn` does is now
`sendRecordEmail` in `@swirls/spools/server/workspace`, and a store method can fail with
`ScopeRefused` beside `DatabaseError`.

## From a copy of the repository

Before Spools was a package, a CRM was a copy of the whole repository that merged updates from it. Moving
one over changes no data: the tables are the same, column for column, and `crm.config.json`
and every environment variable keep their names.

1. **Make a Spool** in a folder of its own with `bun create @swirls/spools`, and copy what is
   yours over it: `crm.config.json`, `src/app`, `src/styles.css`, `swirls`, `migrations`,
   `.env`, `vercel.json` if you changed it, and any pages you added to `src/routes`. Keep your
   repository's history by doing this on a branch of it.
2. **Say what it runs on** in `src/spool.server.ts`. These are the services a copy used, so
   nothing behaves differently:

   ```ts
   export default defineSpool({
     crm,
     extensions,
     auth: clerk(),
     database: prisma({ contract }),
     files: flashdrive(),
     email: resend(),
     vault: cipherstash(),
     agents: swirls(),
   })
   ```

3. **Change your imports.** In `src/app/extensions.ts`, `'../crm/extensions'` and
   `'../server/extension-api'` are both `'@swirls/spools/extensions'`.
4. **Change your own server code** that used the database: it asks for `Store` instead of
   `Database` ([Database](database.md#using-the-store)). `AuthError` replaces `ClerkError` and
   `AgentsError` replaces `SwirlsError`.
5. **Find a home for changes you made to the framework.** Most fit an extension point:
   [hooks, handlers, pages](extending.md), or an [adapter](adapters.md). Open an
   issue for one that doesn't.
6. Run `bun run crm:gen` and `bun run check`. `crm:gen` should leave `prisma/schema.json`
   exactly as it was, which is how you know the database needs no change.

The Resend webhook keeps its address: `/api/webhooks/resend` is now the same as
`/api/webhooks/email`. The stubbed-sign-in harness reads `DEV_AUTH_EMAIL` and
`DEV_AUTH_SIGNED_OUT` where it read `E2E_EMAIL` and `E2E_SIGNED_OUT`.

On a host with no long-lived process other than Vercel, set `SERVERLESS=1`. Vercel is still
worked out from the host. Its build is now `vercel()` from `@swirls/spools/vite` in
`vite.config.ts`, where a copy carried its own Nitro plugin.
