# Roles

A role is what someone does in the business: sells, designs, runs the office. In Spools a
role says two things. Its [`access`](#access) says which objects its holders may open and
change, which the server enforces on every read and write. Its `home.pipeline` says which
part of the [pipeline](configuration.md#home) is theirs.

Roles keep **kinds of record** apart; to keep **groups of people** (branches, regions) to
their own records, use [record scopes](security.md#record-scopes). Both can be on, and the
stricter wins.

## Defining roles

Roles are in `spool.config.json`. Without the `roles` key there are none.

```json
"roles": {
  "sales": {
    "label": "Salesperson",
    "access": { "deny": ["purchaseOrders", "payments"] },
    "home": { "pipeline": { "owner": "owner" } }
  },
  "designer": {
    "label": "Designer",
    "home": { "pipeline": { "owner": "designer" } }
  },
  "office": {
    "label": "Office",
    "home": { "pipeline": false }
  },
  "management": {
    "label": "Management",
    "home": { "pipeline": { "team": true } }
  }
}
```

| Key                   | Required | Description                                                                                                              |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `label`               | yes      | What the role is called. Up to 40 characters.                                                                            |
| `home.pipeline`       | no       | This role's part of [`home.pipeline`](configuration.md#home), or `false` to give its holders no pipeline.                |
| `home.pipeline.owner` | no       | Which of the pipeline's owner fields make a record this role's: one field or a list. Without it, every one of them does. |
| `home.pipeline.team`  | no       | `true` answers this role everyone's records in place of their own.                                                       |
| `access`              | no       | What the role may reach: `{ "deny": [objects], "readOnly": true or [objects] }`. See [Access](#access).                  |

With a pipeline whose `owner` is `["owner", "designer"]`, a salesperson's pipeline is the
deals they own, a designer's is the deals they design, and management is answered the
team's. A role's `home.pipeline` is refused when the config has no `home.pipeline`, or when
it names an owner field the pipeline doesn't have.

The `session.get` operation answers each person the roles they hold (`roles.held`), whether
they give roles to others (`roles.admin`) and what their roles keep from them (`access`), so
a front end can leave out what the server would refuse. `pageReach` in
`@swirls/spools/state` reads those ([Front ends](front-ends.md)).

## Several roles, or none

Someone can hold more than one role, and gets what any of them is given:

- Their pipeline is the records any of their roles makes theirs. A salesperson who also
  designs is answered the deals they own and the deals they design, each counted once.
- If any of their roles is answered the team's, they are.
- They have no pipeline only when every role they hold says `"pipeline": false`.

Someone with no role is answered the pipeline as the config has it.

## Access

What a role is denied holds for every way in: the [HTTP API](front-ends.md), an API key made
as someone with that role, and your own code run for them.

```json
"roles": {
  "office": { "label": "Office" },
  "designer": {
    "label": "Designer",
    "access": { "deny": ["ledger"], "readOnly": ["jobs", "visits"] }
  },
  "viewer": { "label": "Look only", "access": { "deny": ["ledger"], "readOnly": true } }
},
"access": {
  "allowedDomains": ["example.com"],
  "default": { "readOnly": true }
}
```

- `deny`: objects whose records the role's holders never read or change. To them the records
  are not found, everywhere: lists, single records, search, title searches and titles, saved
  views, the timeline, tasks and notes, reports, exports, imports, files and actions. A
  relation to one shows no title, and the timeline of a record the role reads never names one:
  a change to a relation that leads to an object any role, `access.default` or
  `assistant.deny` keeps from someone is written "updated Client" (or "added Tags: 2"), for
  everyone, because a timeline line is kept as it was written.
- `readOnly`: `true` for every object, or a list. Its holders read the records and change
  nothing of them: not the record, and not what hangs off it. No note, task or logged call is
  added to one, changed or deleted (a task assigned to them included), no email is sent to it,
  no action, workflow or sequence is started for it, and no file or folder in its folder, or
  in the folders inside it, is added, renamed, moved or deleted. Nor is a view everyone shares
  of that object; they make, change and delete views only they see. They still open, list,
  search and download it all, and star a favourite, which is their own. The server refuses in
  words ("You can look at jobs but not change them.") before the app's hooks run or anything
  is sent.
- `"readOnly": true` (or every object read-only or denied) is someone who may change no
  record, and so changes nothing that is the whole business's either, as with
  [record scopes](security.md#record-scopes): no task or note on no record, nothing in the
  shared file library or any folder ("You can look at these files, but not change them."), no
  view everyone shares, nothing of Marketing, and no connection the team or a group
  shares. Their own things (their mailbox, their favourites, the views only they see) stay
  theirs.
- A role without `access` allows everything.

Someone with several roles gets what **any** of them allows: an object is kept from them
only when every role they hold denies it, and read-only only when none of their roles may
change it. A designer who is also in the office edits everything.

**Someone who holds no role** reaches everything, as before roles, unless `access.default`
says otherwise. With `"default": { "readOnly": true }` a new teammate looks until an admin gives
them a role. A config with no `roles` at all and an `access.default` applies it to everyone.

Timeline lines written before an object was denied may still name its records. After adding a
`deny`, an `access.default` or an `assistant.deny` to a Spool with history, run
`bunx spools timeline redact`: it rewrites those lines as a line written today would say them.
It finds a change line by the field it is about, which every change line records from this
version on, and an older line by the field's label as it is now. It can't fix an older line
written under a label the field no longer has, nor a title in words that aren't a change line
(a note, an email, a line your own code or an automation wrote): look for those yourself.

The [security page](security.md#role-access) says exactly what role access keeps apart and
what it doesn't. Notably, the assistant's tool calls can't say which person they are for, so
roles don't narrow the assistant: `assistant.deny`
([configuration](configuration.md#the-assistant)) keeps objects from it.

## Where roles come from

What a role means is always in the config. **Who holds it** comes from one of three
places, and a Spool uses one:

| Source                | Chosen by                                             | Roles are set                                                                                      |
| --------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| The Spool itself      | Nothing: it is the default                            | With the `roles.assign` operation, by the people `access.admins` names                             |
| Your sign-in provider | The auth adapter, e.g. `clerk({ roles: 'metadata' })` | At the provider, and with `roles.assign` when the provider takes changes (Clerk's public metadata) |
| Your own code         | `roles` in `src/app/extensions.ts`                    | Wherever your code reads them from                                                                 |

Your own code wins over the provider, and the provider over the Spool. Whichever answers,
a role counts only when `roles` in the config has it, and an answer from outside the Spool
is kept for a minute per person.

### The Spool itself

Two operations are what a front end builds its team page on. `roles.list` answers everyone
who has signed in or been given a role, with the roles they hold, where roles are kept
(`managedIn`) and whether they can be set from here (`writable`). `roles.assign` gives one
person exactly the roles it names, by email, replacing the ones they held; naming none takes
them all away.

Both are refused for anyone `access.admins` doesn't name:

```json
"access": {
  "allowedDomains": ["example.com"],
  "admins": ["pat@example.com"]
}
```

An admin must also be let in by the access list. The server checks the list on every
call, whatever a front end shows.

Roles are kept by email, in the `team_roles` table, so someone can be given theirs **before
they first sign in**: `roles.assign` takes any address the access list lets in.

### Clerk

```ts
// src/spool.server.ts
auth: clerk({ roles: 'metadata' }),
```

- **`roles: 'metadata'`** reads the user's **public metadata**: a list,
  `{ "roles": ["designer", "management"] }`, or one, `{ "role": "designer" }`. Set it on
  the user in Clerk's dashboard, or with the Backend API. Public metadata is written only
  with your secret key, never by the person themselves. An invitation can carry it, so
  someone has their role before they first sign in.
- **`roles: { organization: 'org_...' }`** reads their role in that Clerk organization,
  without the `org:` prefix: `org:designer` is the role `designer`. Clerk gives a person
  one role in an organization, so nobody holds two this way. A role in any other
  organization counts for nothing: unless you have turned it off, anyone can create an
  organization and be its admin.

With `roles: 'metadata'`, `roles.assign` **sets roles too**. The server writes the list to
that person's public metadata through Clerk's Backend API, with the secret key the Spool
already has. Whatever else their metadata holds is kept, including roles that are not this
Spool's. Someone has to have signed in once: the roles go on an account, and until there is
one the operation says so. (An invitation can carry the metadata before that.)

With a role in an organization, `roles.list` answers everyone and what they hold, and
`roles.assign` is refused: a membership is changed in Clerk, with its members.

### Your own code

```ts
// src/app/extensions.ts
roles: {
  held: async (user) => rolesFromPayroll(user.email), // ["designer"]
},
```

`held` is given the person's id and email and returns the keys of the roles they hold.
Use it when roles are kept in a directory, a payroll system, or a table of your own.

## A source of your own, in an adapter

`Roles` (`@swirls/spools/server/roles`) is the service all three sources are. An auth
adapter supplies one as `roles` on what it returns: `held(user)` says what a person
holds, `managedIn` names where roles are kept, and an optional `set(user, roles, by)`
lets `roles.assign` write to it. Leave `set` out and roles are only read.

## Adding roles to a Spool made before them

1. Add `roles` and `access.admins` to `spool.config.json`.
2. Run `bun run gen`, then `bun run db:push` or plan a migration: the roles the Spool
   keeps itself are in the `team_roles` table.

## Assignment pickers

Import `* as team` from `@swirls/spools/server/team`. Run these Effects inside an authenticated `staffHandler` from `@swirls/spools/server/runtime/boundary`.

```ts
const candidates = team.list({ roles: ['sales', 'support'] })

const checkOwner = (previous: string, next: string) =>
  Effect.gen(function* () {
    if (next !== previous && !(yield* team.isEligible({ userId: next, role: 'sales' }))) {
      return yield* new Invalid({ message: 'Choose a current sales representative.' })
    }
  })
```

The list filters the provider's staff directory (up to 200 people) by any matching role and returns id, name and configured roles. Optionally restrict work with userIds. Project only what the picker needs before returning it. Directory and scope grants keep their existing one-minute cache. Provider role writes invalidate the local role cache. rolesFor(id) and isEligible read the proposed account and roles directly. An unavailable provider fails the check. Keep old owner ids on unrelated edits. Apply combinations and exclusions in app code. Only roles.list and roles.assign manage assignments as an administrator.

## Authorize a module through a record

Use @swirls/spools/server/access inside the Effect a staffHandler runs. actor reads the staff identity established at the boundary. An administrator needs the same business role as anyone else.

```ts
const revision = Effect.gen(function* () {
  yield* access.requireAnyRole(['reviewer'])
  const db = yield* Store
  return yield* access.requireChild(
    { objectKey: 'deals', id: data.dealId, action: 'edit' },
    (dealId) => db.first(Revisions, { where: { dealId, id: data.id } }),
    (row) => row.dealId,
  )
})
```

Use requireAccessible(parent) for the parent alone. Read checks visibility. Edit also checks object and scope writes. Both retain the request's restrictions and check fresh object roles. Scope grants follow the configured resolver's cache. Keep the parent predicate on subsequent writes. When a concurrent scope transfer matters, hold the parent and repeat the check inside the short database transaction. Never carry a successful check into another request. These helpers do not grant permission for a module action with additional business rules.
