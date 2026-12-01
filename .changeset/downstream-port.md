---
'@swirls/spools': minor
---

What an app ported onto modules and portals had to work around, closed in the framework:

- **FlashDrive's stored size at finish.** A failed read of the kept document's size no longer
  reads as "the store can't say", which refused and deleted a portal member's upload: the
  finish fails (`upload_size_unavailable`) and the upload stays open to finish again.
  docs/files.md says how each store checks the stored size.
- **Replays are kept without racing a clock.** With a vault, an answer built in memory or one
  that declares its `Content-Length` is read whole (up to 256 KB) however busy the server is;
  only event streams, chunked bodies, oversize bodies and undeclared streams are withheld.
  `KEEP_READ_MS` is gone.
- **Conditions take `in`, `notIn` and `anyOf` groups**, in `unique.where`, `lock.when` and a
  portal's `rows` alike; partial unique indexes say the same in PGlite and Prisma. An existing
  rule's index keeps its name.
- **A portal's `rows` can say a rule to read and one to write** (`{ "read": ..., "write": ... }`;
  a write needs both, so it never widens reading), and **`through` without `member`** reaches
  records related to whatever the member reads of the object it leads to (one hop). A store-level
  insert by a member through a `member` tie now also checks the rule's conditions, as the record
  layer did.
- **Portal members can delete** where a portal object says `"delete": true`: only records in
  their reach to write, never one a `lock` holds, rechecked once held; the records it pointed at
  say who deleted it. `deleteRecord` is open to a member's request; the store guard lets the
  app's own code remove rows the same way.
- **Portal files can be listed and read**: `listPortalFiles` (id, name, size, type, date: never
  who added it or where it is) and `readPortalFile` (bytes up to a cap, at most 25 MB), under the
  same reach and folders as `portalFileLink`. An upload now needs the record in the member's reach
  to write.
- **Fix: `portalFileLink` checked the file was in the named folder only with record scopes on.**
  Without them, a member's route could be handed a link to any file of the drive by its id. The
  file is now asked where it is whatever the scopes.
- **`portalRoute(..., { idempotency: false })`**: a route that must not be replayed runs every
  request and gets its `Idempotency-Key` header as sent. (`keepFor` per route was already there.)
- **A public vault for an app's own secrets**: `sealText`, `openText` and `vaultProblem` in
  `@swirls/spools/extensions`, sealed for an owner the app names and kept apart from the
  framework's; never in the clear.
- **`writeKeptFields`** in `@swirls/spools/extensions` writes server-owned (`readonly`) fields
  with no timeline line, hooks or automations, as the server, held, with an optional
  compare-and-set (`when`). Any other field is refused.
- **`hitLimit` and `consumeLimit`** in `@swirls/spools/extensions` count an app's own limits on
  the Spool's `RateLimiter`, apart from the framework's buckets, in a portal member's request or
  anywhere else.
- **`parentLock` on an object**: once the record a relation points at meets `when`, records
  pointing at it are not added, changed, moved or deleted, checked with the parent held.
  **`beforeDelete`** hook: throw to refuse a delete.
- **A portal roster's `login` and `active` are the server's to write.** The config must mark them
  `readonly` (gen and start-up refuse otherwise), and they are treated so whatever it says: no
  teammate, role, import or assistant tool writes them. **Breaking for configs with portals:** add
  `"readonly": true` to those fields. A member can also be confirmed by a provider claim
  (`members.claim`, from `AuthUser.claims`; Clerk's public metadata) naming their roster record,
  and by a `confirmPortalMember` hook; anything else is 403.
- **`spools gen` warns of untrusted fields beside an unmarked title.** A title made from them
  should be marked `untrusted` too, and then comes wrapped wherever the tool API shows it.
