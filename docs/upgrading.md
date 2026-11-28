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
