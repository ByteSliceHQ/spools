---
'@swirls/spools': minor
'@swirls/create-spools': minor
---

Modules, record rules and role access, live updates, and the small pieces an app builds its own
endpoints for outside callers from.

**Modules** (docs/modules.md, the worked example in `examples/modules/approvals`): feature sets
that plug into a Spool, bringing objects, fields and actions on objects others own, record rules,
roles, guides, automations, hooks, handlers, run targets, integrations, private tables, their own
settings in `crm.config.json`, panels and sidebar links, and pages and endpoints.

- **`modules` in `defineSpool`**, in order: their hooks run in that order, then the app's.
  `before*` hooks chain (a throw refuses the change and stops the rest); every `after*` hook runs.
- **Nothing is defined twice.** Two parts defining the same object, field, action, role, guide,
  handler, run-target kind, integration, network, table, uniqueness rule or route are refused,
  naming both; the app replaces a module's part only where `overrides` says so.
- **`@swirls/spools/module`**: `defineModule`, `defineModuleSettings` and `moduleTable`;
  `moduleTables` in `@swirls/spools/extensions`. **Slots** (`@swirls/spools/ui/slots`) for panels
  and sidebar links. **`spools modules`** lists what each module adds and the route files it needs.

**Record rules, role access and live updates**, declared in `crm.config.json` and enforced on
every write path:

- **`unique`** on an object, partial with `where`: a unique index on every store, refused as the
  new `Conflict` error naming the rule. `spools rules` lists records already breaking one.
- **Conditions** (`where`, `lock.when`, `parentLock.when`): `equals`, `empty`, `in`, `notIn`
  (empty is none of the values) and `anyOf` groups, the same in the data layer and in PGlite's
  and Prisma's partial indexes.
- **Field and record rules**: `immutable`, `readonly`, `audit: { note }` (its note `readonly`),
  `untrusted` on a field; `lock: { when, except }`, `appendOnly` and **`parentLock: { on, when }`**
  (once the record a relation points at meets `when`, records pointing at it are not added,
  changed, moved or deleted, checked with the parent held) on an object. A locked record, or one
  its parent locks, is deleted only by the server's own work (`asSystem`), and deleting such a
  parent takes the records it locks with it; a person is refused, and changes stay refused for
  everyone. **A person can no longer delete a locked record**, as they could before. A **`beforeDelete`**
  hook refuses a delete by throwing. `spools gen` warns of untrusted fields beside a title that
  isn't marked untrusted.
- **Role access**: `access: { deny, readOnly }` on a role, `access.default`, and `assistant.deny`,
  enforced on every read and write path, carried into the app's own code (`asSystem` lifts it).
  Timeline lines never name a record a reader is kept from; `spools timeline redact` rewrites
  older ones. The tool API wraps every timeline line and untrusted value as `{ untrusted, text }`.
  A read-only object changes nothing of what hangs off its records either: no file or folder in
  a record's folder (or one inside it) is added, renamed, moved or deleted, no folder is made or
  shared for one, and no note, task, logged call, email, action, sequence enrolment, CSV import
  or change to a view everyone shares goes through; each is refused before the app's `before`
  hooks run, a workflow starts, an email is sent or the file store is asked. A role that may
  change no object (`readOnly: true`) changes nothing of the business's either (the file
  library, shared views, Marketing, shared connections), as a read-only person with record
  scopes. A file is reached through its folder, never its id alone, for anyone role access
  keeps something from, and a denied record's folder is not listed.
- **Live updates**: `change_signals`, `"live": { "seconds" }`, and `signals: { also }`.
- **Filters to the minute** on date-and-time fields.

**An app's own door for people who are not teammates** (docs/extending.md#building-your-own-door):
no framework concept, but helpers in `@swirls/spools/extensions` an app puts behind `publicRoute`:

- **`verifyToken(token, { authorizedParties })`**: the user id a sign-in token was issued to, by
  the auth adapter's optional `tokens` (`clerk()`: checked locally against a keyring, or offline
  with `CLERK_JWT_KEY`; `devAuth({ outsiders })` in development), or null. With no origins named,
  only a developer's or a test's server takes any. **`bearerToken(headers)`** and
  **`callerAddress(headers)`** (honouring `TRUST_PROXY`, 1 to 10 proxies; `null` when the address
  can't be known, so no limit is ever counted under one shared value).
- **`idempotent(request, { caller, keepFor?, bodyLimit? }, work)`**, whose caller is only a
  **`verifiedCaller(namespace, ...verifiedIds)`** (a branded type, checked at runtime too): a write sent with an
  `Idempotency-Key` runs once per caller, endpoint and key, across servers; answers sealed by the
  vault, finite bodies kept whole, otherwise withheld. `apiRoute(..., { idempotency: {} })` does
  the same for teammates. New table: `idempotent_requests`.
- **`hitLimit`, `peekLimit` (how long a key must wait, counting nothing) and `consumeLimit`** on the new `RateLimiter` port (`memoryRateLimits()` by default,
  `storeRateLimits()` in the database, the same on every instance; new table `rate_limit_slots`).
  An app's buckets are kept apart from the framework's; bad numbers are refused.
- **`sealText`, `openText`, `vaultProblem`**: the vault for an app's own secrets, sealed for an
  owner it names, apart from the framework's; nothing in the clear.
- **`writeKeptFields`**: server-owned (`readonly`) fields written with no timeline line, hooks or
  automations, held, with an optional compare-and-set.
- **`changedSince`** for whoever the code runs for, and **`changedSinceAs`** with the app's own check.

**Files**: an upload may declare its type (`contentType`), passed to stores that can hold it to
it. FlashDrive's stored size is read at finish, and a failed read leaves the upload open
(`upload_size_unavailable`) instead of losing it.

**Fixes**: the Prisma adapter names each column of an included record once; times on the record
page draw the same on the server and the first render; a search still loading no longer replaces
a filter that came after it.

**What existing apps do.** Run `bun run crm:gen`, then `bun run db:push` (or plan a migration):
new tables `change_signals` and `idempotent_requests`, `activities` gains `field`, and with
`storeRateLimits()` the `rate_limit_slots` table. Before adding a `unique` rule to an object with
records, run `bun run db:rules`. Make every `audit.note` field `readonly`. After denying an object
to a role, to everyone without one or to the assistant, run `bunx spools timeline redact` once.
Hooks and an `apiRoute`'s or a handler's own code now keep the role access of the teammate they
run for: wrap what must reach further in `asSystem`. A rate limiter of your own implements
`consume`. To show modules' panels and sidebar links, add `export const ui = defineSpoolUi({
modules: [] })` to `src/spool.ui.ts` and put `<SpoolUiProvider ui={ui}>` around the document in
`src/routes/__root.tsx` (both from `@swirls/spools/ui/slots`); without them the slots are empty.
`modules` in `crm.config.json` is now the modules' settings: settings for a module
`src/spool.server.ts` doesn't list are refused. A workflow of your own that reads a record's
timeline through the tool API gets each line's `summary`, `body` and `actor` as
`{ untrusted, text }`; copy the two lines about wrapped values from the starter's
`swirls/assistant.swirls`. Otherwise a Spool with no `modules` and none of the new keys behaves
as before. The whole list is in docs/upgrading.md.
