# This CRM

A headless Spool: the backend of a CRM built on `@swirls/spools`, with no interface of its
own. A front end of any design, on any framework, talks to it over HTTP. The framework is in
`node_modules`; what is in this repository is the business's own.

- **The CRM is defined by `crm.config.json`.** Objects, fields, actions, automations, email
  sequences. After editing it run `bun run crm:gen`, then `bun run db:push` if
  `DATABASE_URL` is set (without it, restart the dev server). `views`, `ui` and `guides` in
  the config describe the stock interface, which this Spool doesn't have.
- **Rules about records go in the config, not in a hook.** `unique` (with `where` for some
  records only), `lock`, `parentLock` and `appendOnly` on an object, and `immutable`,
  `readonly`, `audit` and `untrusted` on a field. The server keeps them for every writer.
  Before adding a `unique` rule to an object that has records, run `bun run db:rules`.
- **What a role may reach goes in the config too**: `access: { deny, readOnly }` on a role,
  `access.default` for someone with no role, `assistant.deny` for the assistant. The server
  enforces it for every caller of the API, so a front end never decides who may see what.
- **Never hand-edit** `prisma/schema.*`, `crm.config.schema.json` or `src/crm.types.ts`:
  they're generated.
- **The API is every operation by name**: `POST /api/v1/<name>` with its input as JSON
  (`records.list`, `records.create`, `tasks.create`, ...). `GET /api/v1` lists them with what
  each takes, and `GET /api/v1/openapi.json` is the same as OpenAPI. A front end in
  TypeScript uses the typed client: `createClient<Crm>()` from `@swirls/spools/client`, with
  `Crm` from `src/crm.types.ts` (see `examples/client.ts`).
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
- **An endpoint of your own** is added in `src/server.ts`, before the request is handed to
  the Spool, behind a handler from `@swirls/spools/handlers` (`apiRoute`, `cronRoute`,
  `publicRoute`), which checks who is asking before your code runs.
- **Reach for config first**, then a hook or handler, then an endpoint, then an adapter.
  Never edit anything in `node_modules`, and never query the database directly.
- **Swirls never touches the database.** Workflows and the assistant in `swirls/` call the
  tool API. Run `swirls doctor` after editing a `.swirls` file.

```sh
bun run dev        # the API on http://localhost:3000/api/v1
bun run crm:gen    # after editing crm.config.json
bun run db:rules   # before adding a unique rule to an object that has records
bun run check      # types, lint, config, tests. Run it before you are done
bun run start      # production
```

Docs: https://spools.codes/docs/headless
