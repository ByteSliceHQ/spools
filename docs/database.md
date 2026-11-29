# Database

Records and the CRM's own tables are kept through one port, the **store**. Server code
asks it questions in terms of tables and conditions, never SQL or an ORM, so what is
underneath is a choice you make in `src/spool.server.ts`.

| Adapter                | When                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `pglite()`             | Trying a Spool out, development, tests. Postgres inside the server process: nothing to install |
| `postgres()`           | Deployments. Any Postgres 15 or newer (tested on 17): Supabase, Neon, RDS, Fly, your own       |
| `prisma({ contract })` | The same, through the Prisma 8 client, which is a release candidate today                      |

All three pass the same integration tests, and `postgres` and `prisma` read and write
the same tables.

## PGlite

```ts
database: pglite(),                          // in .data/pglite
database: pglite({ dataDir: "memory" }),     // gone when the process ends
```

Its tables are made when it starts and kept up with the config from then on. It adds
tables, columns and indexes, and never drops, renames or retypes a table or a column, so
a field you remove from the config leaves its column behind. A required field added to
an object that already has records is left empty on them. The one thing it removes is an
index a table no longer declares: an index holds no data, and a unique one left behind
would go on refusing rows the tables now allow. So a data directory made by an earlier
version keeps working after an upgrade that changes what must be unique.

One process can open a data directory at a time. Stop the dev server before
`bun run db:seed`, and use `postgres()` where several instances run.

## Postgres

```ts
database: postgres(),                        // DATABASE_URL, or POSTGRES_URL
database: postgres({ maxConnections: 20 }),
```

- `DATABASE_URL` wins. Without it `POSTGRES_URL` is used, which Supabase's and
  other hosting integrations set.
- `sslmode=require` in the URL means TLS with the certificate checked.
  `sslmode=no-verify` is TLS without checking it. `POSTGRES_URL` with `require` is
  relaxed to `no-verify`, because the Supabase pooler's chain isn't one a client
  trusts.
- On Supabase's transaction pooler (port 6543) prepared statements are turned off.
  Use the session pooler or a direct connection for migrations.

## Schema and migrations

`bun run crm:gen` writes `prisma/schema.prisma` from `crm.config.json`, the system
tables, and any tables your adapters keep. An object has a table, and so has each
[`relations`](configuration.md#many-related-records) field that owns its links:
`<object>_<field>`, with `source_id` and `target_id`, one row per pair, and a foreign
key on each that deletes the row with either record. Prisma's CLI migrates a Postgres
from it, whichever adapter the server uses:

```sh
bun run db:push                       # development: make the database match
bun run db:plan -- --name add-tier    # production: write a migration
bun run db:migrate                    # and apply it
```

Every table has row-level security on with no policies, and `spools harden` (which
`db:push` and `db:migrate` run) takes Supabase's Data API roles off them. The app
connects as a privileged role.

## Using the store

Server code in the framework, and an adapter that keeps its own tables, reach the
database like this:

```ts
import { asc, contains, or } from '../server/store/query'
import { Store } from '../server/store/store'
import { Task } from '../server/store/tables'

const store = yield * Store
const open =
  yield *
  store.find(Task, {
    where: { assigneeId: user.id, completedAt: null },
    filter: or(contains('title', 'call'), contains('title', 'email')),
    order: [asc('dueDate', 'last')],
    limit: 50,
  })
```

`where` is columns that must equal a value, and `null` means empty. `filter` is
anything else: comparisons, text, relations, full-text search
(`packages/spools/src/server/store/query.ts`). A links table is a table like any
other (`linkTables` and `linkSide` in `store/objects.ts`): each object's table has a
relation to its rows of it, so "has this tag" is `some('tagsLinks', eq('targetId', id))`,
with no condition of its own for an adapter to learn. A row's TypeScript type follows from its
table, and `update` and `remove` refuse to run with no condition.

### The first rows of each group

`perGroup` asks for no more than so many rows for each value of a column, in one read:

```ts
// The three tasks due soonest for each of these people.
const soonest =
  yield *
  store.find(Task, {
    filter: oneOf('assigneeId', people),
    order: [asc('dueDate', 'last'), asc('id')],
    perGroup: { by: 'assigneeId', limit: 3 },
  })
```

- The rows that share a value of `by` are a group, and rows with nothing in that column
  are a group too.
- `order` settles which rows are a group's first. End it with a column that leaves no
  ties (the id), or which of two equal rows comes back is the database's choice.
- The rows come back in `order`, all groups together, and `limit` and `offset` then count
  those rows. `where`, `filter`, `select` and `include` mean what they always do.

Use it where the alternative is one query for each row of a page. A list of fifty tags
reads the first hundred contacts of each this way: two reads of the links table (how
many each tag has, then these rows) whether a tag has three contacts or thirty thousand.
The answer is bounded, at the limit times the number of groups. The work the database
does is not: it passes over every row that matches, as a count does, so keep the
conditions to the groups you are showing.

Writes that belong together go in a transaction: everything in it is kept, or none of it.

```ts
const record =
  yield *
  store.transaction(
    Effect.gen(function* () {
      const made = yield* store.insert(Invoice, values)
      yield* store.insert(InvoiceLine, { invoiceId: made.id, ...line })
      return made
    }),
  )
```

A failure, a bug or the request going away undoes what the program had written. Inside one,
`store.lock(table, { where: { id } })` holds a row until the transaction ends, so reading a
row and then writing something that depends on it can't be interleaved with someone else
doing the same. One call takes its rows in the order of their ids. A transaction that holds
rows of several tables must take the tables in the same order as every other that holds the
same rows, or two of them can each wait for the other. Everything that writes links goes by
table name, then id, in `records.ts`. First the records (`holdRecords`): a change holds its
record and the records it names, a new record the records it names, a delete its record.
Then the links whose other end is not among those (`holdLinks`): the ones a list that
replaces lets go of, and all of a deleted record's. Only then is anything written. On Postgres a statement that fails ends its transaction, so inside one a
unique index is not something to run into and catch: hold what the new row depends on, look
for it, then add it. Creating, changing and deleting a record are each a transaction: a record is
never saved without its line on the timeline. Keep a transaction to store calls: code that
reaches the store some other way (an app's hook) is on another connection and doesn't see
what isn't kept yet.

Your own code in `src/app/extensions.ts` uses the promise functions instead
([Extending](extending.md)): `createRecord`, `listRecords` and the rest run hooks, the
timeline and automations, which the store knows nothing about.

## Tests

```sh
bun run test:integration                                  # PGlite, nothing to set up
TEST_STORE=postgres DATABASE_URL=... bun run test:integration
TEST_STORE=prisma   DATABASE_URL=... bun run test:integration
```

Point `DATABASE_URL` at a database made for tests, with the schema pushed
(`bun run db:push` in `apps/starter`). The tests write to it.

The tests of many-to-many relations have a config of their own
(`packages/spools/tests/fixtures/relations.config.json`), and so a database of
their own on Postgres: the one `DATABASE_URL` names with `_relations` after it,
on the same server. Make it and push that config's schema to it before a run on
`postgres` or `prisma`:

```sh
DATABASE_URL=... bun run --cwd packages/spools db:push:relations
```

It creates the database if it isn't there, writes the fixture's Prisma schema and
contract (not committed) and pushes them. Those tests empty that database's
records each time they start.
