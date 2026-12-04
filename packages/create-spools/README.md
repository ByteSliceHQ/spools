# @swirls/create-spools

Makes a new [Spool](https://spools.codes): a CRM you own, built on `@swirls/spools`.

```bash
bun create @swirls/spools my-crm
cd my-crm
bun run db:seed
bun run dev
```

| Option              | What it does                                       |
| ------------------- | -------------------------------------------------- |
| `--name <text>`     | Your business, as the CRM shows it                 |
| `--domain <domain>` | Who may use the CRM: everyone with an address here |
| `--email <address>` | Or one person                                      |
| `--headless`        | The backend alone, for a front end of your own     |
| `--yes`             | Take the defaults instead of asking                |
| `--no-install`      | Don't install packages or run the first-time setup |

The new folder is a copy of the Spool the framework is developed on: its config, its route
files, `src/spool.server.ts` for the services and `src/spool.ui.ts` for their browser halves.
It is ready for [modules](https://spools.codes/docs/modules): `src/routes/__root.tsx` has the
`SpoolUiProvider` their panels need, and `src/spool.ui.ts` the list to add them to. A Spool
made with an earlier version adds both by hand
([Upgrading](https://spools.codes/docs/upgrading#modules)).

With `--headless` the folder has no pages, no React and no TanStack Start: the config, the
services, your hooks and one `src/server.ts` that answers the HTTP API at `/api/v1`, with
`examples/client.ts` to show the typed client ([Headless](https://spools.codes/docs/headless)).

Licensed under [Apache-2.0](./LICENSE).
