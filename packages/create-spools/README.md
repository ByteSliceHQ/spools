# @swirls/create-spools

Makes a new [Spool](https://spools.codes): the backend of business software you own, built on
`@swirls/spools`.

```bash
bun create @swirls/spools my-app
cd my-app
bun run db:seed
bun run dev
```

| Option              | What it does                                         |
| ------------------- | ---------------------------------------------------- |
| `--name <text>`     | Your business, as the Spool shows it                 |
| `--domain <domain>` | Who may use the Spool: everyone with an address here |
| `--email <address>` | Or one person                                        |
| `--yes`             | Take the defaults instead of asking                  |
| `--no-install`      | Don't install packages or run the first-time setup   |

The new folder is a copy of the Spool the framework is developed on: its config,
`src/spool.server.ts` for the services, `src/app/extensions.ts` for your own code, and one
`src/server.ts` that answers the HTTP API at `/api/v1`. It has no pages, no React and no web
framework. `examples/client.ts` shows the typed client, and
[Front ends](https://spools.codes/docs/front-ends) has what to build yours on.

Licensed under [Apache-2.0](./LICENSE).
