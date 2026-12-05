# Roadmap

What's planned, roughly in order. Open an issue to discuss any of it.

## Shipped in 0.7

- **Modules**: feature sets that plug into a Spool, with objects, code, private tables,
  settings, panels and pages of their own ([docs](docs/modules.md)).
- **Record rules** in the config, kept for every writer: `unique` (partial too), `lock`,
  `parentLock`, `appendOnly`, `immutable`, `readonly`, `audit`, `untrusted`
  ([docs](docs/configuration.md#record-rules)).
- **Role access** the server enforces: objects a role never sees or only reads
  ([docs](docs/roles.md#access)).
- **Live updates**: pages that refresh when what they show changes.
- **Helpers for an app's own door** for people who are not teammates: token checks, rate
  limits, idempotent requests, sealed text ([docs](docs/extending.md#building-your-own-door)).

## Next

- **Run every adapter against live accounts.** Most are tested against stand-ins; a
  pass with real Clerk, Google, Microsoft, Resend, CipherStash, FlashDrive, S3 and
  Swirls accounts comes first.
- **SQLite and libSQL.** The store port asks for little that isn't Postgres: text
  search and a few casts.
- **More email adapters**: SMTP, Postmark, SES.
- **Field-level encryption with CipherStash.** Fields can already be marked
  `encrypted` in `spool.config.json`; they're stored as plaintext until
  `@cipherstash/stack-prisma` supports Prisma 8. When it does, the generator will
  emit encrypted column types and existing configs will work unchanged. Existing
  plaintext data will need a one-time migration, which we'll document.
- **Files over 1 GB.** The store takes them as a multipart transfer, which the
  browser upload does not do yet.
- **Automatic call logging** from a phone system.
- **Modules: views on objects they don't own, a public composed config for an app's tests, and
  change-signal keys for any record id the stores use** (today a module adds fields and actions
  to another object but not views, and signal keys take UUID record ids only).
- **The `route-adapters` lint rule knows a module's handlers.**
- **A denied or missing object's page answers 404** (today it renders "Record not found" as a 500).
- **Module UI slots with a loader each, run with the page's own loading, and a position for Home
  panels** (today a slot panel gets only `{ config }` or `{ objectKey, record, config }`, its data
  comes after first paint, and Home panels go after the counts).
- **The Files tab ignores a folder listing that arrives after another folder was opened** (today a
  late listing can draw over the folder just opened).
- **Portals are parked, and in no release.** A built-in door for people who are not teammates
  made Spools opinionated and complex for one app, so apps build their own from small helpers
  ([docs](docs/extending.md#building-your-own-door)).

## Later

- Finer permissions inside the CRM. Record scopes say which records a person reaches and
  whether they may change them, and role access says which objects a role sees or only
  reads. Still to come: permissions per field and per action, role access for the assistant
  (today `assistant.deny` is the same for everyone), and groups for shared connections that
  say who may use each one
- More view types (calendar, list), column resizing and drag-to-reorder
- Comments and mentions, notifications
- Settings pages for the data model, so objects and fields can be edited in the app
- An agent engine other than Swirls behind the same port
