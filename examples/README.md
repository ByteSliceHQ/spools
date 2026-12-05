# Examples

Adapters written the way an app would write one, with nothing but `@swirls/spools/adapter`.
Copy one into your app's `src/app` and name it in `src/spool.server.ts`. The
[adapter guide](https://spools.codes/docs/adapters#write-your-own) explains each.

[`modules/approvals`](./modules/approvals) is a module: a feature set written with nothing but
the framework's public APIs, which a Spool lists in `modules` ([Modules](../docs/modules.md)). The
framework's tests run it (`packages/spools/tests/unit/modules.test.ts`,
`tests/integration/modules.test.ts`).

| File                                       | What it is                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------ |
| [`postmark.ts`](./postmark.ts)             | An email adapter that sends through Postmark                                   |
| [`bun-postgres.ts`](./bun-postgres.ts)     | A database adapter on Bun's own Postgres client                                |
| [`modules/approvals`](./modules/approvals) | A module: send records for approval, with its own table, settings and endpoint |
| [`tanstack-start`](./tanstack-start)       | A small front end on TanStack Start, with a Spool in the same server           |

```bash
bun run examples   # checks their types and runs their tests
```

`bun-postgres.test.ts` needs a Postgres it may write to, named in `EXAMPLES_DATABASE_URL`, and is
skipped without one.
