# A front end on TanStack Start

Spools draws nothing. This is a small app that does: a contacts list and a form, on
[TanStack Start](https://tanstack.com/start), with a Spool in the same server. It is an
example to read and copy from, and no part of the framework.

```sh
bun ../../apps/starter/scripts/seed.ts   # demo data, once
bun run dev                              # http://localhost:3200
```

It keeps its records in a Postgres inside the server (`.data/pglite`) and signs you straight
in, so it needs no account.

| File                    | What it shows                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `src/spool.server.ts`   | The Spool: the config, the app's code and its services                                    |
| `src/server.ts`         | Start's server entry, which defines the Spool before anything is served                   |
| `src/start.ts`          | The request middleware a Spool on Start needs                                             |
| `src/routes/api/v1*.ts` | The Spool's HTTP API, mounted in the app's own routes with `serveApi`                     |
| `src/spool.ts`          | The typed client (`startClient`) and every operation as Query options                     |
| `src/router.tsx`        | One `QueryClient` for each request, handed from the server to the browser                 |
| `src/routes/index.tsx`  | A list whose search, filter, sort and page are the page's address (`useListState`)        |
| `src/routes/new.tsx`    | A form made from the config (`useRecordForm`) and a relation picker (`useRelationSearch`) |
| `src/styles.css`        | All of its design, which is the app's own                                                 |

The client asks the API over HTTP in the browser, and in the same process on the server, so
a loader reads the first page before it is sent. Either way it is the API that answers, with
the checks it always makes: who is asking, what their role may reach, and every rule the
config puts on a record.

The Spool here is the starter's (`apps/starter`), so there is one config to read. An app of
your own has its own `spool.config.json` and `src/spool.types.ts`.

## Try a conflict

Open the list in two windows. In one, assign a contact to yourself. In the other, without refreshing the list, use Assign to me on the old row. The handler compares its timestamp under lock, reports a conflict and the query cache refreshes. Disable refetch on focus when testing with tabs that refresh automatically.

The server function in src/assign.ts uses the Effect boundary. The client and Start server functions share src/session.ts. The example runs with dev auth. In an app with Clerk, install its middleware and provider and await the SDK's getToken before sending. No token goes into a query key.
