---
'@swirls/spools': minor
---

Portals: people who are not teammates (installation crews, clients, vendors) reach a narrow
part of the CRM's records through a front end of your own, with their own sign-in token.

- **`portals` in crm.config.json.** A roster object whose records are the members
  (`members: { object, login, active, name }`), an optional `role` the sign-in provider must
  give them, and for each object which records they reach (`rows`: `"all"`, a relation to the
  roster, one hop `through` a relation, and `where`/`unless` conditions), the fields they
  `read`, `create` and `update`, and the record folders they may upload into. Deny by
  default: an object without `rows` is refused. `spools gen` and start-up refuse unknown
  objects and fields, an encrypted field in `read` unless `allowEncrypted` names it, a
  `relations` field, and a roster `login` that is not plain text or that any portal lets
  members write.
- **`portalRoute`** (from `@swirls/spools/handlers`, and as an Effect in
  `runtime/boundary.ts`) checks, before your code: the portal's front-end origins
  (`PORTAL_<KEY>_ORIGINS`; without them every request is refused unless `NODE_ENV` is
  `development` or `test`), failed checks per
  address, the bearer token, the member's rate limit, their account and role, and their roster
  record. Refusals are `{ error }` with 401, 403 or 429 and nothing else. A session cookie
  counts for nothing.
- **Enforced in the store.** While a member's request runs (and in the hooks it sets off, and
  through `@swirls/spools/extensions`), reads bring back only the portal's fields, conditions
  and sorts on other fields are refused, writes set only `create`/`update` fields, and every
  other table is refused. A member's changes are theirs on the timeline. `asSystem` is the one
  escape. With record scopes, a member holds their roster record's scope.
- **Token checks are an optional auth adapter capability** (`tokens`, the `Tokens` port):
  `clerk()` and `devAuth({ portalPeople })` have it. A Spool with portals on an adapter
  without it (`betterAuth()`, for now) refuses to start.
- **Idempotent requests.** A write with an `Idempotency-Key` runs once per caller (the member
  and their sign-in), method, path and query: automatic in `portalRoute`, and
  `apiRoute(name, answer, { idempotency: {} })` for teammates. A key changes nothing about what
  the route's code reaches. Answers are kept a week, sealed by the vault; without a vault only
  the status and the body's SHA-256 are kept, and a repeat says `Idempotent-Body: withheld`. A
  running request renews its claim, and only the request holding a claim answers or releases it.
- **Rate limits are a port** (`RateLimiter`), chosen with `rateLimits` in `defineSpool`:
  `memoryRateLimits()` (the default, per server instance) or `storeRateLimits()` (in the
  database, the same on every instance; adds the `rate_limit_slots` table). Stand-ins in
  `@swirls/spools/testing`: `Tokens.layerTest`, `RateLimiter.layerTest`.
- **Uploads by portal members** (`startPortalUpload`, `finishPortalUpload`, `portalFileLink`
  in `@swirls/spools/extensions`), into a record's folder the portal names, with a declared
  content type and size cap, and a per-member day's quota (`limits.uploadsPerDay`,
  `limits.uploadMegabytesPerDay`). `FileStore.startUpload` takes an optional `contentType`; the S3
  blobs pass it to the upload.
- **Modules can ship portals.** A module's config may have `portals` (checked with the
  composed config; a key defined twice is refused by name, and the app replaces a module's
  with `overrides: ['portals.<key>']`), and a route claim's `portal` says which portal an
  endpoint serves. A member's program may use the module's private tables
  (`moduleTables`), which are its bookkeeping, never CRM records.

**What existing apps must do.** Every Spool gains one system table, `idempotent_requests`,
whether or not it has portals: run `bun run crm:gen`, then `bun run db:push` or plan a
migration (`bun run db:plan`) and apply it before deploying this version. PGlite makes it
itself. Nothing else changes for a Spool without `portals`. An object can no longer be named
so that its table would be `idempotent_requests`. With `storeRateLimits()`, the
`rate_limit_slots` table too. See docs/portals.md.
