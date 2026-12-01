---
'@swirls/spools': minor
'@swirls/create-spools': minor
---

Record rules, role access the server enforces, and live updates, all declared in `crm.config.json`.

- **Uniqueness rules.** `unique` on an object: `[{ "fields": [...], "where"?, "name"?, "message"? }]`,
  where `where` is a small condition language (`{ "field", "equals" }`, `{ "field", "empty" }`).
  Each is a unique index on every store, partial when it has `where` (PGlite makes it; Prisma's
  schema has ``@@index([...], unique: true, where: sql`...`)``). A write that breaks one fails
  with the new `Conflict` error, naming the rule and saying its `message`, from every write path,
  never as the database's own error. `spools rules` (`bun run db:rules` in the starter) lists the
  records that already break a rule, to put right before migrating.
- **Field and record rules.** `immutable`, `readonly`, `audit: { note }` and `untrusted` on a
  field; `lock: { when, except }` and `appendOnly` on an object. Enforced in the data layer for
  every caller; forms, inline editing and CSV import leave out what they refuse. A `readonly`
  field is set by the server's own code: a `before` hook, a write with `actor: null`, or the data
  layer. The tool API hands `untrusted` values to the assistant as `{ "untrusted": true, "text" }`.
- **Role access.** `access: { deny, readOnly }` on a role, and `access.default` for someone who
  holds no role, are enforced by the server on every read and write path: a denied object's
  records are not found, and never leak as a relation's title. Several roles give what any
  allows. `assistant.deny` keeps objects from the tool API, which can't say which person a call
  is for. Composes with record scopes. Without these keys nothing changes.
- **Live updates.** A new system table, `change_signals`, marks what changed, touched once a
  change is kept. With `"live": { "seconds": 20 }` list, board and record pages refresh behind
  the scenes. `signals: { also }` on an object refreshes related records' pages too.
  `changedSince(keys, token)` is exported from `@swirls/spools/server/signals`.
- **Filters to the minute.** Date-and-time fields have `newerThanMinutes` and
  `olderThanMinutes`.

**Migration.** One new table, `change_signals`: run `bun run crm:gen`, then `bun run db:push`, or
`bun run db:plan -- --name change-signals` and `bun run db:migrate` (PGlite adds it itself). Before
adding a `unique` rule to an object with records, run `bun run db:rules`. A config that uses none of
the new keys behaves as before. See docs/upgrading.md.
