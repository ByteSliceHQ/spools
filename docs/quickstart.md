# Quickstart

Make a Spool, call its API, add a field and a view, and create a task when a deal
is won. You need [Bun](https://bun.sh) 1.4 or newer and no accounts.

## Make a Spool

```bash
bun create @swirls/spools my-app
cd my-app
bun run db:seed
bun run dev
```

The API is on http://localhost:3000/api/v1, and there are companies, contacts, and deals in
it.

Records are in a Postgres inside the server, which keeps its data in `.data/pglite`. The
development sign-in takes every request as you. A production server refuses to start with
either.

## Call the API

Every operation is called by name, with its input as JSON:

```bash
curl -X POST localhost:3000/api/v1/records.list -d '{"objectKey":"contacts"}'
curl localhost:3000/api/v1                # every operation, with what it takes
curl localhost:3000/api/v1/openapi.json   # the same, as OpenAPI 3.1
```

From TypeScript, use the typed client. `SpoolObjects` is generated from your config, so the client
knows each object's fields:

```ts
import { createClient } from '@swirls/spools/client'

import type { SpoolObjects } from '../src/spool.types'

const spool = createClient<SpoolObjects>({ baseUrl: 'http://localhost:3000/api/v1' })

const contacts = spool.records('contacts')
const { id } = await contacts.create({ name: 'Ada Lovelace', email: 'ada@example.com' })
const { rows, total } = await contacts.list({ q: 'ada' })
```

A new Spool has this as a script to run while the server is up: `bun examples/client.ts`.

## Look around

| File                    | What it holds                                                     |
| ----------------------- | ----------------------------------------------------------------- |
| `spool.config.json`     | Objects, fields, views, actions, automations, and email sequences |
| `src/spool.server.ts`   | The services your Spool runs on, and the modules it uses          |
| `src/server.ts`         | The server: which front ends may call it, and your own endpoints  |
| `src/app/extensions.ts` | Your hooks and handlers                                           |
| `src/spool.types.ts`    | The types of your records, generated for a front end or a script  |
| `swirls`                | Swirls workflows and the assistant                                |

## Add a field

Contacts have no field for LinkedIn. Add one under `objects.contacts.fields` in
`spool.config.json`:

```json
"linkedin": { "type": "url", "label": "LinkedIn", "searchable": true }
```

Check the config and regenerate what is made from it, then restart the server:

```bash
bun run gen
bun run dev
```

`records.get` and `records.list` now
answer with the field, `records.create` and `records.update` take it, `search.index` carries
it, and `SpoolObjects` in `src/spool.types.ts` has it, so the typed client knows it too.

## Add a view

A view is a named filter and sort over an object's records. How a list looks is the front
end's, so a view says nothing about columns or boards. Add one to `objects.contacts.views`:

```json
{
  "id": "qualified",
  "label": "Qualified",
  "filters": { "status": "qualified" },
  "sort": { "field": "createdAt", "dir": "desc" }
}
```

Run `bun run gen` and restart, then ask for the list through it:

```bash
curl -X POST localhost:3000/api/v1/records.list \
  -d '{"objectKey":"contacts","viewId":"qualified"}'
```

## React to a change

Hooks run for every change, whoever makes it: a teammate, a CSV import, or the assistant.
This one makes a task when a deal is won. Add `hooks` to what is already in
`src/app/extensions.ts`:

```ts
import { createTask, defineExtensions } from '@swirls/spools/extensions'

export default defineExtensions({
  // ...the handlers already in the file
  hooks: {
    async afterUpdate({ objectKey, record, previous, actor }) {
      const won = objectKey === 'deals' && record.stage === 'won' && previous.stage !== 'won'

      if (won) {
        await createTask(
          { title: `Send a welcome note for ${record.title}`, objectKey, recordId: record.id },
          actor?.id ?? 'system',
        )
      }
    },
  },
})
```

Set a deal's `stage` to `won` with `records.update`, then call `tasks.list`.

## Build a front end

The front end is your own, on any framework. [Front ends](front-ends.md) covers the typed
client, the TanStack Query options, the hooks that hold the state of a list, a form and a
relation picker, and who is asking.
[`examples/tanstack-start`](../examples/tanstack-start/README.md) is a small working one: a
list and a form on TanStack Start, with a Spool in the same server.

## Choose real services

Each service is one line in `src/spool.server.ts`. A new Spool already names Clerk for
sign-in and Postgres for records, and uses them once their variables are set. Copy what you
need from `.env.example` into `.env`: `DATABASE_URL` for your Postgres, and Clerk's keys.

The server says at startup which services are on and what the others still need. Create the
tables with `bun run db:push`. In production it also needs the vault's keys
([CipherStash](adapters.md#the-vault-is-cipherstash)), which seal every secret the Spool keeps.

## Next

- Say who may sign in with [`access`](configuration.md#access), and what each
  [role](roles.md#access) may reach.
- Keep records right with [record rules](configuration.md#record-rules): unique, locked,
  append-only and server-only fields.
- Add a feature set as a [module](modules.md), or let people who are not teammates in through
  [a door of your own](extending.md#building-your-own-door).
- Read about [signing in](auth.md), [databases](database.md), and
  [writing an adapter](adapters.md#write-your-own).
- Add [workflows and the assistant](swirls.md).
- [Deploy it](deployment.md).
