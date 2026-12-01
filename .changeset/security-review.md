---
'@swirls/spools': patch
---

Fixes from a security review of record rules, role access, the tool API and rate limits:

- **Timeline lines never name a record someone who reads them is kept from.** A change to a
  relation whose object any role, `access.default` or `assistant.deny` denies is written
  "updated Client" (or "added Tags: 2"). `spools timeline redact` rewrites lines written before.
- **Role access reaches the app's own code.** An `apiRoute`, a server function, a handler or a
  hook called for a teammate keeps their role access in what it does through
  `@swirls/spools/extensions`, as scopes are kept; `asSystem` lifts it.
- **The tool API wraps every timeline line** (summary, body, actor) as `{ untrusted, text }`,
  and a line about a change to an `untrusted` field no longer repeats the value.
- **An `audit.note` field must be `readonly`**: the config check refuses one that isn't.
- **`storeRateLimits({ rowsPerBucket })`**: the database limiter sweeps a bucket's rows past
  the window before making a new one, and holds at most 200,000 rows per bucket in a window.

**What existing apps must do.** Make every `audit.note` field `readonly` if it isn't. After
denying an object to a role, to everyone without one or to the assistant, run
`bunx spools timeline redact` once.
