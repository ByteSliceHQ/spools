# Portals

A portal lets people who are not teammates (installation crews, clients, vendors) reach a
narrow part of the CRM's records through a front end of your own. Each person signs in with
the same sign-in provider as your team, and the front end forwards their own token to
endpoints you write. The server checks who they are before your code runs, and while it runs
your code can read and write only the fields the portal names. Everything else is refused,
whichever way the code asks.

A portal member is never a teammate. They are not on the access list, they open no CRM page,
and they are not on the Team page. Who they are is one record of an object you choose (the
portal's roster), and that is the name the timeline gives them.

A portal can be written into your own config, as below, or come with a
[module](modules.md#a-module-that-ships-a-portal) that ships the roster, the portal and its
endpoints together.

## Set one up

### 1. Say what the portal reaches

In `crm.config.json`:

```json
"portals": {
  "crew": {
    "label": "Field crew",
    "members": { "object": "crews", "login": "login", "active": "active", "name": "name" },
    "role": "crew",
    "objects": {
      "jobs": {
        "rows": { "member": "crew" },
        "read": ["title", "stage", "siteNotes", "client"],
        "update": ["stage"],
        "files": { "folders": ["Photos"] }
      },
      "clients": { "rows": "all", "read": ["name", "phone", "address"] },
      "logs": {
        "rows": { "member": "crew" },
        "read": ["note", "job", "createdAt"],
        "create": ["note", "job"]
      },
      "timeEntries": {
        "rows": { "through": "visit", "member": "crew" },
        "read": ["hours", "visit"],
        "create": ["hours", "visit"]
      }
    },
    "limits": { "perMinute": 120, "syncPerMinute": 300, "failuresPerMinute": 30, "uploadsPerDay": 200 }
  }
}
```

| Key                            | Required | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `label`                        | yes      | What the portal is called in the server's log                                                                                                                                                                                                                                                                                                                                                                                                         |
| `members.object`               | yes      | The roster: the object whose records are the portal's members                                                                                                                                                                                                                                                                                                                                                                                         |
| `members.login`                | yes      | A `text` field of the roster, not encrypted, holding the sign-in provider's user id of the person a record is                                                                                                                                                                                                                                                                                                                                         |
| `members.active`               | no       | A `boolean` field of the roster. A member whose record has it false is refused                                                                                                                                                                                                                                                                                                                                                                        |
| `members.name`                 | no       | A text field of the roster: what the timeline calls the member. Without it, the portal's `label`                                                                                                                                                                                                                                                                                                                                                      |
| `role`                         | no       | A role the person must hold, as your [roles](roles.md) source says (`clerk({ roles: 'metadata' })` reads it from Clerk's public metadata). Need not be one of `roles`' own                                                                                                                                                                                                                                                                            |
| `objects.<key>.rows`           | yes      | Which records of the object members reach: `"all"`, or tied to the member (below)                                                                                                                                                                                                                                                                                                                                                                     |
| `objects.<key>.read`           | no       | Fields a member reads. `id`, `createdAt` and `updatedAt` always come with a record. An object whose `read` is empty is not read at all                                                                                                                                                                                                                                                                                                                |
| `objects.<key>.create`         | no       | Fields a new record may set. Without it, members add no record of the object                                                                                                                                                                                                                                                                                                                                                                          |
| `objects.<key>.update`         | no       | Fields a change may set. Without it, members change no record of the object                                                                                                                                                                                                                                                                                                                                                                           |
| `objects.<key>.delete`         | no       | `true`: members delete records of the object, only ones in their `rows` to write and never one a `lock` holds. Off without it                                                                                                                                                                                                                                                                                                                         |
| `objects.<key>.allowEncrypted` | no       | Encrypted fields named in `read` on purpose. An encrypted field in `read` is refused without it                                                                                                                                                                                                                                                                                                                                                       |
| `objects.<key>.files`          | no       | `{ "folders": ["Photos"] }`: folders of a record's own folder (the object's `files.folders`) that members may upload into and be handed a link to a file in                                                                                                                                                                                                                                                                                           |
| `limits`                       | no       | Requests a minute for one member (120), on routes marked `sync` (300), failed sign-in checks a minute from one address (30), failed token checks a minute, all together, for callers whose address can't be told, past which a bad token is 429 (`verificationsPerMinute`, 6000; never counts or refuses a valid token), uploads one member starts in a day (`uploadsPerDay`, 200) and megabytes they upload in a day (`uploadMegabytesPerDay`, 2000) |

`bun run crm:gen` and start-up refuse a portal object without `rows`, a portal that names an
object or a field the config doesn't have, an encrypted field in `read` that `allowEncrypted` doesn't name, a `relations`
field (a portal can't reach many-to-many links yet), a folder that is not one of the record's,
a `login` that is not a plain text field, and any portal that lets members write a roster's
`login` or `active`.

### Which records: `rows`

The fields say what a member reads of a record; `rows` says which records. Every portal object
must say, even when the answer is all of them:

| `rows`                                                                     | A member reaches                                                                             |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `"all"`                                                                    | Every record of the object                                                                   |
| `{ "member": "crew" }`                                                     | Records whose `crew` (a relation to the roster) is their own roster record                   |
| `{ "through": "visit", "member": "crew" }`                                 | Records whose `visit` leads to a record whose `crew` is theirs (a time entry of their visit) |
| `{ "member": "crew", "unless": { "field": "stage", "equals": "closed" } }` | As `member`, and only while the record is not closed                                         |
| `{ "where": { "field": "published", "equals": true } }`                    | Records that meet every condition, for every member alike                                    |
| `{ "through": "job" }`                                                     | Records whose `job` leads to a job the member reads, whatever the jobs' own `rows` say       |
| `{ "read": { "through": "job" }, "write": { "member": "crew" } }`          | Reads every record of a job in reach; changes, deletes and makes only their own              |

`where` (the conditions hold) and `unless` (they don't) take the conditions of
[record rules](configuration.md#record-rules): a field equals a value, is one of several (`in`)
or none of them (`notIn`), or is (or isn't) empty, and `anyOf` groups. "Stage not complete or
cancelled, and field status not closed" is
`"unless": { "anyOf": [{ "field": "stage", "in": ["complete", "cancelled"] }, { "field": "fieldStatus", "equals": "closed" }] }`.

`through` without `member` follows one relation to an object the portal reads, and reaches the
records whose relation leads to a record the member reads there, whatever that object's own rule
is (a member tie, conditions, or `"all"`). One hop: `spools gen` refuses a `through` to an object
whose own rule goes `through` again without a `member`, or to an object the portal doesn't read.
A new record must point at a record the member reads (`not_found` otherwise).

One rule reaches records to read and to write alike. `{ "read": <rule>, "write": <rule> }` says
each, in the same forms. A member changes, deletes or makes only records **both** rules reach,
so the write rule narrows what is read and can never widen it: a record out of the read rule is
`not_found` to a write whatever the write rule says. A new record is checked against both rules
(and its member field set to them by either rule's `member`).

A record out of reach is not there: a list leaves it out, a count doesn't count it, `getRecord`
gives `null`, a change, an upload or a link is `not_found`, a related record comes back as its
id alone, a condition through a relation is about the records in reach at its other end, and a
change signal of it says nothing. A record a member makes is in their reach: the member field is
set to them when they leave it out, and naming anyone else is refused (`forbidden`); a record
made `through` a relation must point at a record of theirs (`not_found` otherwise), and the
conditions must hold of it. No portal's members write what any portal's `rows` hangs on, and
`spools gen` and start-up refuse a config that lets them:

- the field a rule ties records to the member by (`member`, or `through`): no portal changes it,
  and only a portal whose own rule on the object is the same tie sets it on a new record (to its
  member);
- the `member` field of the object a `through` leads to: no portal changes it, and only a portal
  whose own rule there is that same field sets it on a new record. Otherwise re-pointing a job's
  crew would hand its notices to another crew;
- a field a rule's `where` or `unless` reads: no other portal sets or changes it, since that
  would put records into this portal's reach. The rule's own portal may when the rule also ties
  records to the member (`member`): a new record is checked against the conditions, and a change
  only reaches the member's own records, so at most it takes one of theirs out. When the rule
  has conditions and no tie (one pool every member shares), its own portal may not write them
  either: one member could take records out of every other member's reach.

Every relation a member sets, on a new record or a change, must lead to a record in their reach:
of an object their portal names (`forbidden` otherwise), in its `rows`, or their own roster
record. A record that isn't there and one that isn't theirs are the same `not_found`, so a write
never says which ids exist.

### 2. Link each person to a roster record

Put the person's user id at the provider (Clerk's `user_...`) in the roster record's `login`
field. A sign-in is let in only when exactly one roster record holds it, and that record is
active. Fields have no uniqueness rule, so two records with the same login can be saved: the
server then refuses that person, and says so in the log, until one of them is changed.

The roster's `login` field (and `active`, when the portal names one) says who a sign-in is, so it
is the server's own code's to write: mark both `"readonly": true` (`spools gen` and start-up refuse
a portal whose roster fields aren't), and the server treats them as readonly whatever the config
says. No teammate's form, role, CSV import or the assistant's tools set them; your own code does,
with `writeKeptFields` or an action that writes as the server. A link made in the provider is
then the business's word, not a typed field anyone with edit access could change.

Two checks run once the roster record is found, before anything of the request runs:

- **`members.claim`**: the name of a claim the sign-in provider holds about the login, set by the
  business and never by the person (Clerk: a text value of the user's public metadata, such as
  `"crewId"`). It must be the roster record's id, or the request is 403 and the log says why. The
  provider then says which record a login is, as well as the roster saying which login a record
  is. A provider whose adapter says no claims (`AuthUser.claims`) refuses every member while it is
  set.
- **`confirmPortalMember`**, a hook of your app's or a module's: handed `{ portal, member,
  claims }`, it lets the member in only by returning `true`. Anything else, or a throw, is 403.
  Every module's and the app's must say `true`.

### 3. Name the front end's origin

Set `PORTAL_<KEY>_ORIGINS` to the origins of the portal's front end, comma-separated:
`PORTAL_CREW_ORIGINS=https://crew.example.com`. A token is taken only when it was issued to one
of them (its `azp`), so a teammate's token from the CRM itself, or one from any other front end
of your sign-in provider, proves nothing. It must be set: without it every request is refused,
and the log says so once. Only a server that says it is a developer's or a test's
(`NODE_ENV=development` or `test`, and no `VERCEL_ENV` but `development`) takes any front end
while it is unset, so forgetting `NODE_ENV=production` doesn't open it. Set `TRUST_PROXY` too
([Deployment](deployment.md#portals)).

### 4. Write the endpoints

```ts
// src/routes/api/crew/jobs.ts
import { createFileRoute } from '@tanstack/react-router'

import { listRecords } from '@swirls/spools/extensions'
import { portalRoute } from '@swirls/spools/handlers'

export const Route = createFileRoute('/api/crew/jobs')({
  server: {
    handlers: {
      GET: portalRoute('crew', 'crew.jobs', async ({ member }) =>
        Response.json(await listRecords({ objectKey: 'jobs', where: { crew: member.id } })),
      ),
    },
  },
})
```

`portalRoute(portal, name, answer, options)` hands your code `{ request, params, member, body }`:
`member` is `{ portal, objectKey, id, userId, name }`, the roster record and the sign-in, and
`body` is the request's body as text (already read: the request your code is handed carries it
again). The options are `bucket: 'sync'` for routes an offline queue floods when it catches up
(counted apart), `bodyLimit` (1 MB unless it says; larger is 413 `too_large`), `keepFor` (how
long this route's idempotent answers are given again; a week) and `idempotency: false` (the
route is not idempotent: an `Idempotency-Key` header is not read, checked or kept, every request
runs, and the header reaches your code as it was sent; for a route such as an upload start that
must hand out a fresh upload on a resend). Its Effect form is `portalRoute` in
`@swirls/spools/server/runtime/boundary`.

### 5. Your sign-in adapter must check tokens

`clerk()` and `devAuth()` do. A Spool with `portals` whose auth adapter can't refuses to start.
In development, `devAuth({ portalPeople: [{ id, name, email, token }] })` gives people the
directory knows (who are never on the team list) a token their front end sends. See
[Signing in](auth.md#portals).

## What happens to a request

In order, each before the next, and all before your code:

1. **Origins.** Unset `PORTAL_<KEY>_ORIGINS` refuses (401), but in development and tests.
2. **The address.** One that has failed `failuresPerMinute` checks in the last minute is refused
   without looking at its token (429). Which address a request is from comes from
   `X-Forwarded-For`, trusting as many proxies as `TRUST_PROXY` says. Without it there is no
   address to go by, and so no caller to hold back: every token is checked, a valid one always
   goes on, and a bad one is 401. A circuit breaker counts only failed checks, all together:
   past `limits.verificationsPerMinute` in a minute a bad token is 429 instead, and the log says
   the portal is being flooded. So nobody sending bad tokens gets a member a 429. A server with
   portals refuses to start outside development and tests without `TRUST_PROXY`, unless
   `PORTALS_WITHOUT_CALLER_ADDRESS=platform-limits-callers` says the platform in front limits
   callers ([Deployment](deployment.md#portals)).
3. **The token.** `Authorization: Bearer <token>`, checked by the auth adapter for the portal's
   origins (401, counted against the address). A session cookie sent alongside counts for
   nothing: the adapter is never asked for one.
4. **The member's limit.** `perMinute` requests (or `syncPerMinute` on `sync` routes) in any
   minute (429).
5. **The account and role.** The provider still knows them (401), and they hold `role` (403).
   Kept about a minute per person, a failure five seconds, at most 500 people; two requests
   for the same person at once share one lookup.
6. **The roster record.** Exactly one, active, with this login (403).

A refusal is JSON `{ "error": "<code>" }` (`unauthorized`, `forbidden`, `rate_limited`) with 401,
403 or 429 (and `Retry-After`), `Cache-Control: no-store`, and nothing else. What your code
fails with is a code too: `invalid` (400, with its `message`: the words of an `Invalid`, such as a
field that failed validation), `not_found` (404), `forbidden` (403: past the portal's fields),
`unavailable` (503) and `server_error` (500). The database's words, and a refusal's, go to the
log, never to the member. Every answer is `Cache-Control: no-store` unless your code says
otherwise.

## What your code reaches

While a member's request runs, in your route, in the hooks a change sets off, and in anything
those call through `@swirls/spools/extensions` or the store itself:

- **Reads** bring back the portal's `read` fields of the objects it names, of the records its
  `rows` reaches, and `id`, `createdAt`, `updatedAt`. A relation is its id, and the related record comes with it only when
  its object is readable too, cut the same way. Asking for more fields, by `fields` or anything
  else, brings back no more.
- **Conditions, sorts, searches and counts** may only be about readable fields: otherwise
  "every job whose amount is over 10,000" would say something about amounts. Asking is refused
  (`forbidden`).
- **Writes** may set only `create`'s fields on a new record and `update`'s on a change, checked
  before any of your hooks runs.
- **Deletes** only of an object whose portal entry says `"delete": true`, of records in the
  member's `rows` to write (one out of them is `false`, as one that isn't there), asked again once
  the record is held so nothing moves it meanwhile. A record its `lock` holds is refused
  (`invalid`). Your `afterDelete` hook and the `deleted` automations are told the member is the
  actor, and since the record's own timeline goes with it, each record it pointed at gets a line
  naming the member ("deleted a log: ..."). The app's code removing rows from the store itself is
  held to the same reach.
- **Everything else** is refused: other objects, the timeline, tasks, notes, the team, connected
  accounts, folders, actions. Of `@swirls/spools/extensions`, `getRecord`, `listRecords`,
  `countMatching`, `createRecord`, `updateRecord`, `deleteRecord` and the file functions below work for a
  member, and so does `moduleTables`; the rest are refused.
- **A module's private tables** (`moduleTables`, [Modules](modules.md#private-tables)) are open
  to a member's program, unnarrowed: they are a module's own bookkeeping (the visits a crew
  logged, the decisions taken), never CRM records, and hold no CRM field unless the module put
  one there. What a module hands a member from them is the module's to decide, as what your
  route sends is yours. Only the tables of modules the Spool uses are reachable this way.
- **Hooks of every contributor** (your app's and each module's, composed) keep the member's
  reach in the same way.
- **The timeline** names the member. A change they make is theirs, whatever actor your code
  passes: `createdBy` and the timeline's `actorId` are `portal:<portal>:<member id>`, and its
  name the roster record's.
- **Your hooks** keep the member's reach: a hook that lists records lists what the member could.
  They are handed the whole record (they are your code), and the record your route gets back
  from a write is cut to what the member reads.

> **A `before` hook's values are written as the server's.** What a member sends is checked
> against the portal's `create` or `update` before your `beforeCreate` or `beforeUpdate` runs.
> What the hook returns is written as it is: a field the member may not set, set by your hook,
> is set, and so is a `readonly` one. The framework can't tell a value your hook chose from one
> it copied out of what the member sent, so it doesn't try. A hook that runs for portal objects
> must never move a member's value into a field they may not write (`values.note` into
> `officeNotes`, a member's `stage` into a `status` they can't set), nor return a field because
> the member asked for it. Check `actor.id` (it starts with `portal:`) where a hook should treat
> a member's change differently.

- **Automations** run as the server's own work after a member's change, as they do after a
  teammate's, inside the member's request (`automationsAsServer` in `server/scopes.ts`, the one
  place the framework runs your code with a member's portal lifted). An automation's `local:`
  handler reaches past the member's fields and rows (their record scope still holds), so it
  must not decide anything from what the member wrote that it wouldn't from a teammate's
  change. Nothing it returns reaches the member's answer.

To reach further, say so: `asSystem(() => ...)` from `@swirls/spools/extensions` lifts the
portal's fields (and, in a Spool with record scopes, reaches every scope). It is the one escape,
so searching your routes for `asSystem` finds every place a portal reaches past what its members
may. Never hand what it reads to the member as it is. The framework's own bookkeeping (the
timeline line, reading the record back for your hooks, a record's folder for an upload) uses
`portalBookkeeping`, which lifts the fields and keeps the member's scope.

Your code never runs inside that bookkeeping. One check stands before every piece of your code
the framework runs in a member's request (a route's work, a hook, a handler, a callback such as
a record folder's location): the member must still be the current one, unless the code is inside
a lift asked for by name, your `asSystem` or the config's automations. If not, the request fails
as a server error and your code does not run (`appCodeMayRun` in `server/runtime/access.ts`).
The framework's own portal tests check it never trips, with and without an `Idempotency-Key`.

### Record rules, role access and live updates

- **A member is a person.** An object's [record rules](configuration.md#record-rules) hold for
  their writes as for a teammate's: an `immutable` field keeps what it was made with, a
  `readonly` field is refused from them even when the portal names it in `create` or `update`
  (your hook's values and `asSystem` may still set it), a `lock` and `appendOnly` refuse their
  changes, and an `audit` trail names them. A refusal is `invalid` with its words, which never
  name a field or a value the member can't read: a lock whose condition is about such a field
  says only that the record is locked, and a choice a field they can't read rules out says only
  that it can't be set. A value they send for an `immutable` or `readonly` field they can't read
  is refused even when it is what the record holds, so nobody learns a value by guessing it.
- **A uniqueness rule's refusal is 409.** `{ "error": "conflict", "rule": "oneOpenVisit",
  "message": "You are already checked in on this job." }`: the rule's name and the config's
  message (or one made from field labels), never a table's, a column's or the database's words,
  also when your promise code let the refusal through. It is the answer kept for an
  `Idempotency-Key`, so a repeat is given the same 409. A uniqueness rule is about every record
  of the object, whoever's: a 409 tells the member that a record with those values exists,
  also one out of their reach (another member's, another scope's) or with fields they can't
  read. Make a rule portals meet one whose fields the member owns (their own crew and job), or
  leave it out of what they create.
- **Role access is for teammates.** A member holds no [role](roles.md#access): their reach is
  the portal's allowlist, and `access.default` ("no role") is never taken to be theirs. A
  portal reading an object `assistant.deny` keeps from the assistant still reads it, and the
  other way round.
- **Live updates.** `changedSince(keys, token)` from `@swirls/spools/extensions` works in a
  portal route: up to ten keys, `"jobs"` or `"jobs:<id>"`, and the token the last answer gave.
  A key of an object the portal reads nothing of, or of a record the member can't read, says
  nothing (its stamp is `-`, and it never changes), so a front end can poll its member's jobs
  and refresh when one moves. A stamp says when, not what: a record's key moves for a change to
  a field the member can't read too, and an object's key (`"jobs"`) for a change to any of its
  records, the ones out of their reach included. Give a front end record keys where the timing
  of others' changes matters.

```ts
export const crewPulse = portalRoute('crew', 'crew.pulse', async ({ request }) => {
  const { keys, token } = await request.json()
  return Response.json(await changedSince(keys, token))
})
```

### With record scopes

A member holds the scope of their own roster record, to read and write within the portal's
fields, when the roster object is scoped (`scopes.objects`): a crew of the North branch sees
North's jobs, and a job of another branch is not there (404). A new record is made in their
scope. When the roster object is shared, a member holds no scope: they read shared objects'
records, see no scoped record, and change nothing (a change is `invalid`). A grant the server
makes while a member's request runs (a workflow an automation starts) is the server's, for one
record, and names no person.

## Idempotent requests

A write (anything but `GET` and `HEAD`) sent with an `Idempotency-Key` header (8 to 128 letters,
digits, `-` or `_`) runs once per member, endpoint and key. The member is the roster record and
the sign-in together, and the endpoint is the method, path and query (`?draft=1` and `?draft=0`
are two requests):

- A key changes nothing about what your code reaches: it runs as the member, held to the
  portal's fields and rows, exactly as it would without one. Only the server's own bookkeeping
  of the key is outside the portal's guard.
- The first answer below 500 is kept and given again to every repeat, with
  `Idempotent-Replayed: true`: same status, and, when the Spool has a [vault](adapters.md), the
  same body and type.
- With a vault, every answer that isn't a stream is kept, however busy the server is: one built
  in memory (`Response.json`, a string, bytes, a blob) or one that declares its
  `Content-Length`, read whole up to 256 KB with no clock to lose to. Not kept: a body larger
  than 256 KB, an event stream (`text/event-stream`), one sent `Transfer-Encoding: chunked`, and
  a body your code makes as it goes (a `ReadableStream`) that declares no length. Give such a
  body a `Content-Length` to have it kept.
- Without a vault no answer's body is kept, nor one of those: a repeat is the first answer's
  status with
  `Idempotent-Body: withheld`, `Content-Type: application/json` and the body
  `{ "replayed": true, "body": "withheld" }` (none for 204, 205 and 304), and
  `Idempotent-Body-SHA256` (the hex SHA-256 of the body it had) when it was read whole. An
  answer is never kept in the clear. **What a front end does with one:** take the status as the
  outcome of its write (it was made, once), and read what it needs back from its own route; never
  parse the withheld body as the first answer.
- Once your code has answered, nothing fails the request: keeping the answer is tried again
  if the database stumbles, and an answer that can't be kept is logged and still sent. Only
  if the database refuses every try is the key left to go stale, when a repeat would run again.
- The same key with another body is 409 `key_reused`.
- A copy that arrives while the first is still running is 409 `in_progress` with
  `Retry-After: 2`, on this server or any other.
- A request that fails (500 or worse, an error, the caller going away) lets its key go, so a
  retry runs. A running request renews its claim every ten seconds, however long it takes; a
  claim left by a server that stopped counts as gone a minute after it was last renewed. Only the
  request holding a claim renews it, answers it or lets it go: one whose claim was taken over
  touches nothing.
- Answers are kept a week (`keepFor`), sealed by the vault for their own row and caller, so one
  moved to another row opens for nobody. A vault that fails to seal keeps the status and not the
  body. Expired answers are swept as the caller sends more.

The claim is an insert into `idempotent_requests`, whose unique index lets one copy in, and
taking over a stale claim is one conditional update. So it holds across servers on Postgres and
on PGlite, and nothing is read and then written. `apiRoute` takes the same for teammates:
`apiRoute(name, answer, { idempotency: {} })`.

## Files

A member uploads into a folder of a record's own folder that their portal names, through the
file store and the CRM's upload bookkeeping, as themself:

```ts
import { finishPortalUpload, startPortalUpload } from '@swirls/spools/extensions'

// POST /api/crew/jobs/$id/photos
const ticket = await startPortalUpload(
  {
    objectKey: 'jobs',
    recordId: params.id,
    folder: 'Photos',
    name,
    sizeBytes,
    sha256,
    contentType,
  },
  { accept: ['image/jpeg'], maxBytes: 5_000_000 },
)
// The device PUTs the bytes to ticket.url with ticket.headers, then:
const file = await finishPortalUpload(ticket.id) // null while the store is still working
```

It is refused before the file store is asked anything for a folder the portal doesn't name, a
record the member doesn't read, a type the route doesn't `accept`, a file over `maxBytes`, or an
upload past the member's day (`limits.uploadsPerDay`, and `limits.uploadMegabytesPerDay` counted in
kilobytes; a day is a UTC day). An upload counts when it is started, finished or not, and one
refused for its size has spent one of the day's uploads and none of its kilobytes. A file the
store kept that is larger than its upload declared is removed when it is finished, and the
member is told it was not kept: the drive adapters compare what they stored with what was
declared, and FlashDrive is asked the size of what it kept. A store asked that can't say how
large a file is has it removed too, for a member (a teammate's is kept, as before). A size that
isn't a whole number of bytes above 0 is refused before anything else is asked or counted.

An upload started and sent but never finished leaves: its row in `file_uploads`, removed when
the same person starts another upload a day or more later; with the drive adapters (S3, a local
disk) a pending file and its bytes, removed by the adapter's sweep about an hour after they are
a day old; with FlashDrive, the store's own reservation and bytes, which FlashDrive expires by
its own rules. Nothing of it is shown in the CRM, and none of it counts as a file.
Only the member who started an upload can finish it, and the file goes on the record's timeline
as theirs. A file store that wants uploads passed through this server (the drive on a local
disk) can't take a member's (`unavailable`). What each store does with the declared type is in
[Files](files.md#uploads-by-portal-members).

An upload is a write: the record must be in the member's `rows` to write as well as to read.

A member is never handed a link to the store unless your route asks for one, for a file in a
folder the portal names, on a record they read: `portalFileLink({ objectKey, recordId, folder,
fileId })`. The file is asked where it is (the folder's listing, then the file itself), with or
without record scopes: a file in another folder is `not_found`.

Your route can also list and read those files for the member, under the same reach and folders:

```ts
import { listPortalFiles, readPortalFile } from '@swirls/spools/extensions'

// Every folder the portal names of the record (or `folder: 'Photos'` for one):
const folders = await listPortalFiles({ objectKey: 'jobs', recordId })
// [{ folder: 'Photos', truncated: false, files: [{ id, name, sizeBytes, contentType, addedAt }] }]

// One file's bytes, to check a photo or show a document:
const file = await readPortalFile(
  { objectKey: 'jobs', recordId, folder: 'Photos', fileId },
  { maxBytes: 5_000_000 },
)
// { id, name, sizeBytes, contentType, addedAt, bytes: Uint8Array }
```

A listing says only a file's id, name, size, type (by its extension, as the CRM serves it) and
when it was added: never who added it or where it is in the store, and only files directly in
the folder. A read is refused (`invalid`) past `maxBytes` (at most `PORTAL_READ_MAX_BYTES`, 25
MB), by the size the store says first and by what it sends; a store that hands out links is read
through the server's HTTP client, so the link never reaches the member.

## Rate limits

Counted by the `RateLimiter` port. Without an adapter a Spool counts in memory, per server
instance: on a host that runs several (a serverless one, several containers) N warm instances
allow up to N times each limit, and a restart forgets. `storeRateLimits()` counts in the
Spool's database, the same on every instance:

```ts
import { storeRateLimits } from '@swirls/spools/rate-limits/store'

export default defineSpool({ ..., rateLimits: storeRateLimits() })
```

It adds the `rate_limit_slots` table (run `bun run crm:gen` and `bun run db:push`). A key has as
many slots as its limit, each taken by a change that checks and changes in one step, so no more
than the limit go through in any window however many instances race; it relies on the
instances' clocks agreeing to within a second or so. See [Adapters](adapters.md#rate-limits).

### Your own limits

Your code counts its own limits on the same limiter, in a member's route or anywhere else:

```ts
import { consumeLimit, hitLimit } from '@swirls/spools/extensions'

// Ten questions a minute for each member:
const hit = await hitLimit('ask', member.id, { max: 10, windowMs: 60_000 })
if (!hit.allowed)
  return Response.json(
    { error: 'slow_down' },
    { status: 429, headers: { 'retry-after': String(hit.retryAfter) } },
  )

// A daily quota counted in amounts, taken whole or not at all:
await consumeLimit('aiTokens', member.id, used, { max: 200_000, windowMs: 86_400_000 })
```

Your buckets are counted apart from the framework's (as `app:<bucket>`), so none of them adds to or
empties a portal's own limits, whatever it is called. A bucket or key is 1 to 200 characters, and
an amount, `max` or `windowMs` that isn't a whole number above 0 is refused.

## Tests

`@swirls/spools/testing` has stand-ins, so your tests need no sign-in provider:

```ts
import { installStandIns, RateLimiter, Tokens } from '@swirls/spools/testing'

await installStandIns({
  tokens: Tokens.layerTest({ 'tok-cara': 'user_cara' }),
  rateLimits: RateLimiter.layerTest,
})

const response = await myRoute({
  request: new Request('https://crm.test/api/crew/jobs', {
    headers: { authorization: 'Bearer tok-cara' },
  }),
  params: {},
})
```

`Tokens.layerTest` also takes `{ userId, parties }`, a token good only for those front ends.
The auth adapter's directory must know the user (`Auth.layerTest`), and roles come from your
roles source (`installStandIns({ roles })`). The framework's own tests are
`packages/spools/tests/integration/portal-*.test.ts`.

## Adding portals to a Spool made before them

1. Upgrade, then run `bun run crm:gen` and `bun run db:push` (or plan a migration): every Spool
   now has the `idempotent_requests` table, portals or not.
2. Add a roster object with a `login` field, the `portals` key, and `PORTAL_<KEY>_ORIGINS`.
3. Write your routes with `portalRoute`.
