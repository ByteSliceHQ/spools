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
- **`storeRateLimits({ rowsPerBucket })`**: the database limiter holds at most 200,000 rows per
  bucket in a window, even when new keys race, and sweeps rows past the window at most once a
  second per bucket.
- **`RateLimiter.consume`**: a quota counted in amounts in a fixed window, taken whole or not at
  all (one counter per key and window). Both built-in limiters have it; the database one adds a
  `used` column to `rate_limit_slots`.
- **Change lines say which field they are about** (a `field` column on `activities`), so
  `spools timeline redact` finds them whatever the field's label becomes.
- **The Effect `asSystem` lifts role access**, as the promise one does.

**What existing apps must do.**

- Run `bun run crm:gen`, then `bun run db:push` or plan a migration: `activities` gains a `field`
  column, and with `storeRateLimits()` `rate_limit_slots` gains `used`.
- Make every `audit.note` field `readonly` if it isn't.
- After denying an object to a role, to everyone without one or to the assistant, run
  `bunx spools timeline redact` once.
- **Hooks now run with the role access of the teammate whose change set them off.** A hook
  that reads or writes an object that teammate's roles deny, or keep read-only, is refused
  where it used to go through: wrap that part in `asSystem(() => ...)`. The same holds for an
  `apiRoute`'s or a handler's own code.
- A rate limiter of your own must implement `consume`.
- **A Spool with portals refuses to start outside development and tests without `TRUST_PROXY`.**
  Set it (1 on Vercel or behind one reverse proxy), or, when the platform in front limits portal
  callers itself, set `PORTALS_WITHOUT_CALLER_ADDRESS=platform-limits-callers`. With `clerk()`,
  setting `CLERK_JWT_KEY` checks portal tokens offline.
