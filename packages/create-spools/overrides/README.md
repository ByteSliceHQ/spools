# Your Spool's backend

A [Spool](https://github.com/ByteSliceHQ/spools): records, access, the timeline,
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
through the generated `src/spool.types.ts`, every field of your objects.

Until you choose real services it keeps its records in a Postgres inside the server
(`.data/pglite`) and takes every request as you. A production server refuses to start that
way.

| Change                                        | Where                                   |
| --------------------------------------------- | --------------------------------------- |
| Objects, fields, views, email sequences       | `spool.config.json`, then `bun run gen` |
| Record rules, and what each role may reach    | `spool.config.json`, then `bun run gen` |
| Which services it runs on, and which modules  | `src/spool.server.ts`                   |
| Your own handlers and hooks                   | `src/app/extensions.ts`                 |
| Which front ends may call it, your own routes | `src/server.ts`                         |
| Keys for scripts and services                 | `bunx spools keys`                      |
| Workflows and the assistant                   | `swirls/`                               |

When you're ready for real services, copy what you need from `.env.example` into `.env`:
`DATABASE_URL` for a Postgres (use `bun run db:push` only on a disposable local database and the [release gate](https://spools.codes/docs/deployment#database-release-gate) for deployment), Clerk's keys for sign-in. The
[docs](https://spools.codes/docs) cover the rest.

```sh
bun run check   # types, lint, config, tests
bun run start   # production
```
