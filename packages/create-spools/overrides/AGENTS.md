# This Spool

A headless Spool: a backend built on `@swirls/spools`, with no interface of its
own. A front end of any design, on any framework, talks to it over HTTP. The framework is in
`node_modules`; what is in this repository is the business's own.

- **The Spool is defined by `spool.config.json`.** Objects, fields, views, actions, automations,
  email sequences. After editing it run `bun run gen`. Restart the dev server for PGlite.
  Plan migrations before any `db:push`, which is only for a verified disposable development
  database. For deployment follow https://spools.codes/docs/deployment#database-release-gate
  in protected CI. Never derive approval from the command's own output. A view is a named filter and
  sort over an object's records. How anything looks is the front end's business, so the
  config says nothing about columns, boards, icons or pages.
- **Rules about records go in the config, not in a hook.** `unique` (with `where` for some
  records only), `lock`, `parentLock` and `appendOnly` on an object, and `immutable`,
  `readonly`, `audit` and `untrusted` on a field. The server keeps them for every writer.
  Before adding a `unique` rule to an object that has records, run `bun run db:rules`.
- **What a role may reach goes in the config too**: `access: { deny, readOnly }` on a role,
  `access.default` for someone with no role, `assistant.deny` for the assistant. The server
  enforces it for every caller of the API, so a front end never decides who may see what.
- **Staff pickers and custom modules** run inside the Effect `staffHandler` from
  `@swirls/spools/server/runtime/boundary`. Use `server/team` to list candidates and
  validate a changed owner. Use `server/access` to check business roles, the parent
  record and its child's stored parent id. An admin flag alone grants no business role.
- **Never hand-edit** `prisma/schema.*`, `spool.config.schema.json` or `src/spool.types.ts`:
  they're generated.
- **The API is every operation by name**: `POST /api/v1/<name>` with its input as JSON
  (`records.list`, `records.create`, `tasks.create`, ...). `GET /api/v1` lists them with what
  each takes, and `GET /api/v1/openapi.json` is the same as OpenAPI. A front end in
  TypeScript uses the typed client: `createClient<SpoolObjects>()` from `@swirls/spools/client`, with
  `SpoolObjects` from `src/spool.types.ts` (see `examples/client.ts`). A React front end gets the same
  operations as query and mutation options from `@swirls/spools/query`, and the state of a
  list, a record form and a relation picker from the hooks in `@swirls/spools/react`. A
  TanStack Start app mounts the API in its own routes with `serveApi` from
  `@swirls/spools/api/http` and asks it with `startClient` from `@swirls/spools/start/client`.
- **Read by id with `records.get`.** Use `strict: true` on programmatic lists. Filters are
  an array of groups, each an array of conditions. When editing from a snapshot pass
  `expected: { updatedAt: record.updatedAt }` on the update. Refresh on a conflict and let
  the person review their changes before trying again.
- **Who is asking** is a teammate on the config's access list, known by the auth adapter's
  session cookie (a front end on the same site), a sign-in token sent as a bearer token (a
  front end elsewhere, once `tokens.authorizedParties` in `src/server.ts` names it), or an
  API key (`bunx spools keys create --name ... --as <email>`), for a script or a service,
  taken once `src/server.ts` says `keys: true`.
- **Code goes in `src/app/extensions.ts`**: handlers (`"run": "local:<name>"`), hooks,
  run-target kinds, integration providers. It is plain TypeScript with promises, and imports
  from `@swirls/spools/extensions`. Those writes run hooks, the timeline and automations.
- **Services are chosen in `src/spool.server.ts`**: auth, database, files, email, vault,
  agents, rate limits.
- **The CRM features are modules in `src/spool.server.ts`**: `sequences` (email sequences),
  `mailbox` (mail and calendar sync), `marketing` and `contactTracking` (logged calls and
  meetings, the activity report), from `@swirls/spools/modules`. Take one out of `modules`
  when the business has no use for it, then take its part out of `spool.config.json`
  (`campaigns`, `marketing`) and run `bun run gen`. A module of the business's own goes in the
  same list.
- **An endpoint of your own** is added under `routes` in `src/server.ts`, behind a handler from `@swirls/spools/handlers` (`apiRoute`, `cronRoute`,
  `publicRoute`), which checks who is asking before your code runs.
- **Reach for config first**, then a hook or handler, then an endpoint, then an adapter.
  Never edit anything in `node_modules`, and never query the database directly.
- **Billable external work** can use the optional `@swirls/spools/server/durable`
  module. Authorize first. Derive the actor, quota subject and limit on the server.
  Reuse the request key and reconcile uncertain results before retrying. Keep provider
  calls outside database transactions.
- **Swirls never touches the database.** Workflows and the assistant in `swirls/` call the
  tool API. Run `swirls doctor` after editing a `.swirls` file.

```sh
bun run dev        # the API on http://localhost:3000/api/v1
bun run gen    # after editing spool.config.json
bun run db:rules   # before adding a unique rule to an object that has records
bun run check      # types, lint, config, tests. Run it before you are done
bun run start      # production
```

Docs: https://spools.codes/docs
