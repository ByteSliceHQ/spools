# This CRM

A Spool: a CRM built on `@swirls/spools`. The framework is in `node_modules`; what is in
this repository is the business's own.

- **The CRM is defined by `crm.config.json`.** Objects, fields, views, actions,
  automations, email sequences. After editing it run `bun run crm:gen`, then
  `bun run db:push` if `DATABASE_URL` is set (without it, restart the dev server).
- **Rules about records go in the config, not in a hook.** `unique` (with `where` for some
  records only), `lock`, `parentLock` and `appendOnly` on an object, and `immutable`,
  `readonly`, `audit` and `untrusted` on a field. The server keeps them for every writer:
  the interface, imports, the assistant and your own code. Before adding a `unique` rule to
  an object that has records, run `bun run db:rules`.
- **What a role may reach goes in the config too**: `access: { deny, readOnly }` on a role,
  `access.default` for someone with no role, `assistant.deny` for the assistant. The server
  enforces it, and your hooks and handlers run with the access of the teammate they run for.
  A hook that must write an object that person is kept from wraps the write in `asSystem`.
- **Never hand-edit** `prisma/schema.*`, `crm.config.schema.json`, `src/crm.types.ts` or
  `src/routeTree.gen.ts`: they're generated.
- **Code goes in `src/app/extensions.ts`**: handlers (`"run": "local:<name>"`), hooks,
  run-target kinds, integration providers. It is plain TypeScript with promises, and
  imports from `@swirls/spools/extensions` (`createRecord`, `updateRecord`,
  `listRecords`, `createTask`, ...). Those writes run hooks, the timeline and
  automations.
- **Services are chosen in `src/spool.server.ts`**: auth, database, files, email,
  vault, agents, rate limits. An auth adapter's browser half goes in `src/spool.ui.ts`.
- **A module is a feature set that plugs in**: list it in `modules` in
  `src/spool.server.ts`, its browser half in `defineSpoolUi({ modules: [...] })` in
  `src/spool.ui.ts` (in the same order), and its settings under `modules.<name>` in
  `crm.config.json`. Then run `bun run crm:gen` and `bunx spools modules`, which lists the
  route files it needs. `src/routes/__root.tsx` already has the `SpoolUiProvider` that shows
  its panels. If your code and a module define the same thing the server refuses to start:
  name what yours replaces in `overrides`.
- **Pages** are small files in `src/routes` that mount the framework's. Delete one to
  drop a page, spread one to change it, add your own. Inside `src/routes/_crm` a page
  gets the CRM's shell and needs a signed-in teammate. Interface parts are in
  `@swirls/spools/ui/*`.
- **Your own server functions and endpoints** use a handler from `@swirls/spools/handlers`
  (`crmHandler`, `apiRoute`, `cronRoute`, `publicRoute`). It checks who is asking before your
  code runs and gives it the person. `bun run lint` refuses one that goes without.
- **An endpoint for people who are not teammates** goes behind `publicRoute`, which checks
  nothing: your code does, in the order the docs give, with `verifyToken`, `callerAddress`
  (`null` when the address can't be known: never count a limit under it), `hitLimit` and
  `idempotent` from `@swirls/spools/extensions`. Answer only the fields you name, and check
  every record id a caller sends. https://spools.codes/docs/extending#building-your-own-door
- **Reach for config first**, then a hook or handler, then a page, then an adapter. Never
  edit anything in `node_modules`, and never query the database directly.
- **Swirls never touches the database.** Workflows and the assistant in `swirls/` call
  the tool API. Run `swirls doctor` after editing a `.swirls` file.
- **Server code never reaches the browser.** It runs on Effect, and `bun run build` fails if
  Effect is in the browser bundle.

```sh
bun run dev        # http://localhost:3000
bun run crm:gen    # after editing crm.config.json
bun run db:rules   # before adding a unique rule to an object that has records
bun run build      # after adding a route file, so that it is typed
bun run check      # types, lint, config, tests. Run it before you are done
bun run swirls:check   # after editing a .swirls file; needs the Swirls CLI (swirls.ai/install)
bun run build && bun run start
```

Docs: https://spools.codes/docs
