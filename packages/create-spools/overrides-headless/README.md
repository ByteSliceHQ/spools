# Your CRM's backend

A headless [Spool](https://github.com/ByteSliceHQ/spools): records, access, the timeline,
automations, email sequences, files and the assistant, with no interface of its own. Build
the front end you want on top of its API.

```sh
bun run db:seed   # demo data, once
bun run dev       # the API on http://localhost:3000/api/v1
```

```sh
curl -X POST localhost:3000/api/v1/records.list -d '{"objectKey":"contacts"}'
curl localhost:3000/api/v1                # every operation, with what it takes
curl localhost:3000/api/v1/openapi.json   # the same, as OpenAPI 3.1
```

From TypeScript, `examples/client.ts` shows the typed client: it knows every operation and,
through the generated `src/crm.types.ts`, every field of your objects.

Until you choose real services it keeps its records in a Postgres inside the server
(`.data/pglite`) and takes every request as you. A production server refuses to start that
way.

| Change                                        | Where                                     |
| --------------------------------------------- | ----------------------------------------- |
| Objects, fields, actions, email sequences     | `crm.config.json`, then `bun run crm:gen` |
| Record rules, and what each role may reach    | `crm.config.json`, then `bun run crm:gen` |
| Which services it runs on, and which modules  | `src/spool.server.ts`                     |
| Your own handlers and hooks                   | `src/app/extensions.ts`                   |
| Which front ends may call it, your own routes | `src/server.ts`                           |
| Keys for scripts and services                 | `bunx spools keys`                        |
| Workflows and the assistant                   | `swirls/`                                 |

When you're ready for real services, copy what you need from `.env.example` into `.env`:
`DATABASE_URL` for a Postgres (then `bun run db:push`), Clerk's keys for sign-in. The
[docs](https://spools.codes/docs/headless) cover the rest.

```sh
bun run check   # types, lint, config, tests
bun run start   # production
```
