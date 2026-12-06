---
'@swirls/spools': minor
---

A list that names no view is read through none, several record writes can be made as one, and
the places a Spool did nothing without saying so now say so.

**Breaking:** `records.list` and `records.exportCsv` with no `viewId` used to answer through
the object's first view. They now answer every record, newest first, unless the request
carries `filters` or a `sort`. A list page that should open on a view passes that view's `id`
(the first of `views` in the answer). A `viewId` that is no view of the object's is refused
with `not_found` where it used to fall back to the first view. See
[docs/upgrading.md](../docs/upgrading.md).

- `writeTogether` in `@swirls/spools/extensions` makes several record writes as one: every
  `create`, `update`, `upsert` and `delete` of a list is kept, or none is, each with its
  hooks, timeline lines and automations. A new record is named with `as` and pointed at by a
  later write with `{ ref: "<name>" }`.
- `upsertRecord` changes the record that holds a `unique` rule's values, or makes it.
- `records.list` answers `dropped`: the filter conditions it did not apply, each with why (a
  boolean field takes `yes` or `no`, not `is`).
- `spools gen` lists the keys of `spool.config.json` that nothing reads, with what became of
  the ones 0.13 removed, and `--prune` takes them out. It also runs in an app that has no
  `prisma/schema.json` yet.
- `spools plan` is `prisma migration plan` once the `db` ref is known to be where the
  migrations on disk end. It plans nothing, and prints the `--from` to pass, when a plan
  would start from an older state. A new Spool's `bun run db:plan` runs it; in an existing
  app, change the `db:plan` script in `package.json` to `spools plan`.
- Docs: what each field type is read and written as, and signing in with Clerk in an app on
  TanStack Start ([docs/front-ends.md](../docs/front-ends.md)).
