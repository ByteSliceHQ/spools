---
'@swirls/spools': minor
'@swirls/create-spools': minor
---

Record rules, role access and change signals work with portals and modules.

- **Portals.** A portal member's writes obey `immutable`, `readonly`, `lock`, `appendOnly`,
  `unique` and `audit` as a person's. A uniqueness rule's refusal is 409
  `{ "error": "conflict", "rule", "message" }`, kept for an `Idempotency-Key`; staff routes answer
  a `Conflict` with 409 too. Role access, `access.default` included, is never a member's.
  `changedSince(keys, token)` in `@swirls/spools/extensions` works in a portal route and says
  nothing of what the member can't read.
- **Modules.** A module's config carries every new key; `extend.<object>.unique` adds a
  uniqueness rule to another owner's object (clash-checked by name), and `assistant.deny` adds
  objects kept from the tool API. `spools rules` reads the composed config. A module's private
  tables are untouched by rules, role access and signals.
- **Role access** no longer leaks through a filter or sort that reaches into a denied object, the
  team activity report, or file search.
- **Fix:** the record page's timeline and notes draw times the same on the server and the first
  render (a fixed UTC time, relative once mounted), so the page no longer hydrates with a mismatch.
