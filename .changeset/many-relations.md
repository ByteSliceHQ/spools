---
'@swirls/spools': minor
---

Many-to-many relations: a field can hold any number of records of another object.

- **`"type": "relations"`** in `crm.config.json`, with `to` (the target object) and an
  optional `inverse` (a `relations` field on that object that shows the same links from
  the other side): a contact has many tags, a person is on several teams. Each field that
  owns its links gets a table, `<object>_<field>`, with one row per pair. Run
  `bun run crm:gen` and `bun run db:push` after adding one. Nothing changes for a config
  without the field: it generates the schema it did before.
- **Reading.** A record brings back `<field>` (id and title of each related record),
  `<field>Ids` and `<field>Count`. Lists, boards and record pages show them as chips.
- **Writing.** `<field>Ids` takes a list of ids, which replaces the set, or
  `{ add, remove }`. It goes through `createRecord` and `updateRecord` like any field, in
  the same transaction, with a line on the timeline for what was added and removed. Forms
  and table cells use the relation picker with several records ticked. One write names
  at most 1,000 ids (as many as an export writes), a record is never linked to itself,
  and the same pair linked from both sides at once is linked once. Creating, changing and
  deleting a record each hold the records whose links they write, and the links they let
  go of without naming the record at the other end, in one order, before they write. Two
  of them at once then take turns, whichever side or field each started from, and neither
  is ended by the database as a deadlock.
- **Filters.** "Has any of", "has all of", "has none of", "is empty" and "is not empty"
  (`anyOf`, `allOf`, `noneOf`, `empty`, `notEmpty`) in the filter box, saved views, the
  config's view filters and the assistant's search.
- **CSV.** Export writes the related titles in one cell, separated by `;`, and import
  matches them by title.
- **The store** reads the first rows of each group in one query:
  `store.find(table, { order, perGroup: { by: 'sourceId', limit: 100 } })` brings back at
  most 100 rows for each value of `sourceId`. A list reads the links of all its rows this
  way, in two reads for each relations field however many links a row holds.
- **For a database adapter:** an adapter built on `sqlBackend` or `sqlStore` needs no
  change. One that implements `Backend` itself has three things to do. Its `find` is now
  handed `perGroup` in the query and must cut each group down in the database: on
  Postgres, `selectSql`, `rowsOf` and `findWith` (new in `@swirls/spools/adapter`) do it
  with any way of running a statement. A store whose backend ignores `perGroup` stops
  with an error that says so. A relation in a table description may now say
  `onDelete: 'cascade'`, which an adapter that builds its own DDL from table descriptions
  needs to honour. And `lock` must take the rows of one call in the order of their
  primary keys (`lockSql` does), so two transactions that hold the same rows never wait
  for each other. The three adapters that ship do all three. No new condition was added.
- **The config** is now refused when an object's table or a relations field's links table
  would be one of the CRM's own tables (an object named `activities`, or `file` with a
  field `uploads`). `crm:gen` already refused these; a server that makes its own tables
  (PGlite) did not.
- **In your own code:** `formValues` (the form helper behind `RecordForm`) takes a
  `FormData` and answers `{ values, unreadable }`. `listRecords` with `fields` may name
  system columns, and reads the links of the relations fields it names only.
  `fieldTypes[type].column` can be `null` (a `relations` field has
  no column), and a field type you render yourself needs a case for `relations`. An
  assistant workflow that describes how to write fields should mention `<field>Ids`: see
  `swirls/assistant.swirls` in a new Spool.
