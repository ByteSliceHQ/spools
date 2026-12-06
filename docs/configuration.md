# Configuration reference

The Spool is defined by `spool.config.json` at the top of your app's folder. The full contract is
[`packages/spools/src/core/config-schema.ts`](../packages/spools/src/core/config-schema.ts); `spool.config.schema.json`
is generated from it so your editor can autocomplete and validate the file.

After any change:

```sh
bun run gen   # validate the config, regenerate the Prisma schema and JSON Schema
bun run db:push   # with DATABASE_URL set: apply the schema to that database
```

`gen` stops with a precise error (path and message) when the config is invalid.

## Top level

| Key                | Required | Description                                                                                                                                                                                                         |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`          | yes      | Config format version. Currently `1`.                                                                                                                                                                               |
| `app.name`         | yes      | Your business name. The `brand.get` operation answers it to a front end before anyone has signed in.                                                                                                                |
| `app.timezone`     | no       | Where the business keeps its calendar, as an IANA name such as `"America/New_York"` (default `"UTC"`). Decides when "today" and "this month" begin in [filters](search-and-filters.md#operators).                   |
| `app.sendingHours` | no       | The hours a sequence's later emails may go out in, on the clock of `app.timezone`: `{ "from": "08:00", "to": "18:00" }`, weekdays only unless `"weekdaysOnly": false`. See [Campaigns](campaigns.md#sending-hours). |
| `access`           | yes      | Who may use the Spool. See [Access](#access).                                                                                                                                                                       |
| `objects`          | yes      | The record types. See [Objects](#objects).                                                                                                                                                                          |
| `scopes`           | no       | Keep groups of the business (branches, regions, teams) to their own records. See [Scopes](#scopes).                                                                                                                 |
| `files`            | no       | The shared library in the file store: `{ "label": "Company files", "folders": ["Templates"] }`. The library exists without it. See [Files](files.md#the-library).                                                   |
| `home`             | no       | `home.pipeline` names the object people sell from, so the server can answer each person's own pipeline. See [Home](#home).                                                                                          |
| `roles`            | no       | What people do in the business: which part of the pipeline is theirs and, with `access`, which objects they may reach. Given to people by `access.admins`. See [Roles](roles.md).                                   |
| `automations`      | no       | Run something when records change. See [Automations](#automations).                                                                                                                                                 |
| `campaigns`        | no       | Durable email sequences. See [Campaigns](#campaigns).                                                                                                                                                               |
| `conversions`      | no       | Turn a record of one object into a record of another: a lead into a deal, a deal into a job. See [Conversions](#conversions).                                                                                       |
| `marketing`        | no       | The business's website, its tracking tags, the social accounts posts go to and the ad accounts whose results are read. See [Marketing](#marketing).                                                                 |
| `modules`          | no       | Settings of the Spool's [modules](modules.md), by module name. See [Module settings](#module-settings).                                                                                                             |
| `assistant`        | no       | What the assistant is called (`name`), and the objects the tool API never reaches (`deny`). See [The assistant](#the-assistant).                                                                                    |
| `live`             | no       | How often a front end should ask whether what it shows has changed: `{ "seconds": 20 }`. See [Live updates](#live-updates).                                                                                         |

## Access

The Spool is deny-by-default. A user must be signed in **and** have a
verified primary email that matches the allowlist.

```json
"access": {
  "allowedDomains": ["acme.com"],
  "allowedEmails": ["contractor@gmail.com"]
}
```

At least one entry is required. With Clerk, restrict sign-ups there too (Clerk dashboard →
Restrictions) so strangers can't create accounts at all.

`"admins": ["pat@acme.com"]` names the people who give everyone their [role](roles.md)
(the `roles.assign` operation is refused for anyone else). Each must be let in by the lists
above.

`"default": { "deny": [...], "readOnly": [...] }` is what someone who holds no role may
reach, when roles say what people may reach ([Roles: access](roles.md#access)). Without it,
someone with no role reaches everything, as before roles.

## Scopes

Without this key, and without [role access](roles.md#access), every allowed user reads and
writes every record. With it, each record of
the objects you name belongs to one scope, and a person only sees and changes the scopes
they hold.

```json
"scopes": {
  "label": "Branch",
  "labelPlural": "Branches",
  "objects": { "companies": "branch", "contacts": "branch", "deals": "branch" },
  "roles": {
    "member": { "write": true },
    "viewer": {},
    "headOffice": { "write": true, "all": true }
  }
}
```

| Key                    | Description                                                                                                                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `label`, `labelPlural` | What a scope is called. Default "Scope", "Scopes".                                                                                                                                                       |
| `objects`              | For each scoped object, the field that says which scope a record is in: a `select`, a `text` or a `relation` field, not encrypted. An object left out is shared by everyone.                             |
| `roles`                | What a scope can be held with. `write` lets the role create, change and delete (without it the role only reads). `all` makes the role reach every scope, whichever one it was granted in (head office).  |
| `grantMinutes`         | How many minutes the signed grant a workflow is handed lasts ([Swirls](swirls.md#record-scopes)). Default 15, at most 10080 (a week). Set it longer only for workflows that wait before they write back. |

- **Who holds what** is not in the config: it comes from your sign-in provider
  ([Clerk organizations](auth.md#record-scopes), or `devAuth({ scopes })` in development) or
  from a resolver of your own ([Extending](extending.md#scopes-who-holds-what)). Someone on
  the access list who holds nothing sees no scoped record.
- **Which scopes there are** is the config's to say where it can: a scope a person holds
  counts only when it is an option of a scope field that is a `select`. For a scope field
  kept as `text` or as a `relation` the config names none, so they are the ones the resolver
  lists (`scopesFrom` for Clerk, `list` for the development sign-in and for a resolver of
  your own). A scope that is neither gives its holder nothing.
- **The scope's value** is what the field holds: a select option's `value`, the text, or the
  related record's id. With Clerk organizations it is the organization's id (`org_...`). It
  is never `*`, and for a select field it is one of the options. When the field is a
  relation, the record it points at can't be deleted while any record takes its scope from
  it.
- **Working in a scope.** Someone who holds several works in one at a time, or in all of
  theirs at once. A new record takes the scope being worked in; working in all of them, it
  has to say.
- **A relation between two scoped objects stays inside one scope.** A record can't move to
  another scope while scoped records point at it. A shared record can't be deleted while
  records of a scope its deleter can't change point at it.
- **A [`relations`](#many-related-records) field keeps to the same rule.** Two scoped records
  are linked only inside one scope. A link between a scoped record and a shared one (a
  contact's tags) belongs to the scoped record: a tag shows each person only the contacts
  they can reach. A record can't move scope while it is linked to scoped records that would
  stay behind, or be deleted while it is linked to a record its deleter can't change.
- **Turning it on for a database that has records:** give every record of a scoped object
  its scope, run `bun run gen` and `bun run db:push`, then `bun run db:scopes` so the
  timeline, tasks, notes, favourites, folders and sequence runs take their record's scope.
- **Changing `objects` later** is the same step again: run `bun run db:scopes` after adding
  an object to it or taking one out. Until then the rows on a newly scoped object's records
  are only there for a role with `all`, and the rows on a newly shared object's records stay
  with the scope they had. A server that stays up says at start-up when rows are waiting.
  Changing which field holds an object's scope is not followed: see
  [Security](security.md#record-scopes).

What it does and doesn't keep apart is in [Security](security.md#record-scopes).

## Objects

Each key under `objects` is an object key (camelCase, used in URLs and the
database). `companies` becomes the `Company` model and the `companies` table.

```json
"contacts": {
  "label": "Contact",
  "labelPlural": "Contacts",
  "titleField": "name",
  "fields": { "name": { "type": "text", "required": true } },
  "views": [{ "id": "all", "label": "All contacts", "sort": { "field": "name", "dir": "asc" } }],
  "actions": []
}
```

| Key                    | Required | Description                                                                                                                                                                                                                                                                            |
| ---------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `label`, `labelPlural` | yes      | Display names.                                                                                                                                                                                                                                                                         |
| `titleField`           | yes      | Field used as the record's name everywhere.                                                                                                                                                                                                                                            |
| `model`                | no       | Override the Prisma model name (default: PascalCase singular of the key).                                                                                                                                                                                                              |
| `fields`               | yes      | See [Fields](#fields).                                                                                                                                                                                                                                                                 |
| `views`                | no       | Named sets of its records, each a filter and a sort. Without any, a list is every record, newest first. See [Views](#views).                                                                                                                                                           |
| `actions`              | no       | Things to run for one record, by id. See [Actions](#actions).                                                                                                                                                                                                                          |
| `unique`               | no       | Sets of fields no two records may share, optionally among the records a condition picks out. See [Record rules](#record-rules).                                                                                                                                                        |
| `lock`                 | no       | `{ "when": <condition>, "except": [fields] }`: once a record meets the condition, nothing but the excepted fields changes. See [Record rules](#record-rules).                                                                                                                          |
| `parentLock`           | no       | `{ "on": <relation field>, "when": <condition> }`: once the record the relation points at meets the condition, records pointing at it are not added, changed or deleted. See [Record rules](#record-rules).                                                                            |
| `appendOnly`           | no       | `true`: records are added and deleted, never changed. See [Record rules](#record-rules).                                                                                                                                                                                               |
| `signals`              | no       | `{ "also": [relation fields] }`: a change to a record also marks the records these relations point at as changed. See [Live updates](#live-updates).                                                                                                                                   |
| `files`                | no       | Give each of this object's records a folder in the file store. `{ "folders": ["Drawings", "Proposal"] }` names folders made inside each record's folder; `"under": "<relation field>"` nests a record's folder inside the related record's. See [Files](files.md#a-folder-per-record). |

An object key is camelCase. One whose table or model would have the name of one of the Spool's
own tables (`tasks`, `notes`, `files`, `integrations` and the rest, listed in
[`tables.ts`](../packages/spools/src/server/store/tables.ts)) is refused, with a message that
names the table. Every object also gets the system fields `id`, `createdAt`, `updatedAt`,
`createdBy`, `lastActivityAt`, `lastContactedAt` and `nextTaskDue`, which you can sort and
filter by but not redefine.

## Fields

Common options for every field:

| Key           | Description                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`        | One of the types below.                                                                                                                                       |
| `label`       | Display label (default: the key in Title Case).                                                                                                               |
| `description` | Help text for whoever fills the field in.                                                                                                                     |
| `required`    | A not-null column, and a write without a value is refused.                                                                                                    |
| `searchable`  | Found by [search](search-and-filters.md#search): the quick index, a list's `q` and title searches. Text-like fields only. The title field is always searched. |
| `encrypted`   | Field-level encryption intent. See [Encryption](#encryption).                                                                                                 |
| `immutable`   | Set when the record is made, refused afterwards, whoever asks. See [Record rules](#record-rules).                                                             |
| `readonly`    | Written only by the server's own code: refused from a person, an import and the assistant. See [Record rules](#record-rules).                                 |
| `audit`       | `{ "note": "<text field>" }`: each change a person makes adds who, when, before and after to that field. See [Record rules](#record-rules).                   |
| `untrusted`   | Text people outside the team write. The assistant is handed it marked as data, not instructions. See [Record rules](#record-rules).                           |

| Type                                        | Stored as              | Extra options                                                                                                                          |
| ------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `text`, `longtext`, `email`, `phone`, `url` | `text`                 | `default` (string)                                                                                                                     |
| `number`                                    | `double precision`     | `default` (number)                                                                                                                     |
| `currency`                                  | `numeric(14,2)`        | `currency` (ISO code, default `USD`), `default`                                                                                        |
| `boolean`                                   | `boolean`              | `default`                                                                                                                              |
| `date`                                      | `date`                 |                                                                                                                                        |
| `datetime`                                  | `timestamptz`          |                                                                                                                                        |
| `select`                                    | `text`                 | `options: [{ value, label?, color?, probability?, when? }]`, `default`, `dependsOn`. See [Pipelines and stages](#pipelines-and-stages) |
| `relation`                                  | `<key>_id` foreign key | `to`: target object key                                                                                                                |
| `relations`                                 | a links table          | `to`: target object key; `inverse`: a `relations` field on that object. See [Many related records](#many-related-records)              |
| `user`                                      | `text`                 | A person on your team (owner, assignee). Stores the auth provider's id for them; `session.get` answers the team to choose from         |

Need a type that isn't here? [Add one](extending.md#add-a-field-type).

An option's `color` is a hint for a front end, one of: `gray`, `red`, `orange`, `amber`, `green`, `teal`, `blue`, `indigo`, `purple`, `pink`.

A `relation` is many-to-one: a deal has one company. Optional relations are
cleared when the target is deleted; required relations block the delete. When
writing a relation through the API or the assistant, pass `<field>Id` (for
example `companyId`). For many on both sides (a contact has several tags, a tag
is on several contacts) use [`relations`](#many-related-records).

A front end offers the records a relation could point at by searching for them
with the `records.searchTitles` operation. It looks at the related object's title
and its `searchable` fields, so a contact can be found by email as well as by
name. Every word typed must be found in one of them. It works the same for ten
records or ten thousand.

Select values are stored as plain text, so adding options never needs a
migration. Removing an option leaves existing records with that value.

### Many related records

A `relations` field holds any number of records of another object, or of its
own:

```json
"contacts": {
  "fields": {
    "tags": { "type": "relations", "to": "tags" },
    "teams": { "type": "relations", "to": "teams" }
  }
},
"tags": {
  "fields": {
    "name": { "type": "text", "required": true },
    "contacts": { "type": "relations", "to": "contacts", "inverse": "tags" }
  }
}
```

`inverse` names a `relations` field on the target object that this field is
the other side of. Both then show and change the same links: add a tag to a
contact and the contact appears under that tag. Set `inverse` on one side
only. The side without it owns the links, so adding an inverse later moves
nothing.

The field can be [filtered](search-and-filters.md#operators), and not sorted by.

A record brings its related records back under three keys:

| Key            | Holds                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------- |
| `<field>`      | The related records, each as `{ "id", "<its title field>" }`, in title order.             |
| `<field>Ids`   | Their ids, in the same order.                                                             |
| `<field>Count` | How many there are. A record brings back at most 100; the count says when there are more. |

Write the field as `<field>Ids`, through the API, the assistant, a hook or a
form:

| Value                                        | Does                                                     |
| -------------------------------------------- | -------------------------------------------------------- |
| `["<id>", "<id>"]`, or the ids in one string | Replaces the set. `[]` or `""` empties it.               |
| `{ "add": ["<id>"], "remove": ["<id>"] }`    | Links and lets go of those records, and leaves the rest. |

One write names at most 1,000 ids in a list, and as many in each of `add` and
`remove`: as many as an export writes in one cell, so a file the Spool exported
imports again. A longer one is refused with a message that names the field and
the limit; send the rest in further writes with `add`. An id that is not a
record of the target object is refused, and so is a record's own id in a field
that holds records of its own object (a person is not their own mentor). Nothing
of a refused change is kept. A list is refused when the record holds more than
the 100 a read brings back, because whoever sent it cannot have seen what it
would remove: use `add` and `remove` there. `linksChange` in
`@swirls/spools/state` makes the `add` and `remove` a form should send.

A read brings back the first 100 of a record's links. The `records.heldLinks`
operation says which of some records a record holds, so a picker can tick one
that isn't among those 100, and let it go.

Two people can link the same pair at the same moment, one from each side: the
link is made once, and neither of them is refused.

A change to a record's links is a change to that record: it goes through its
hooks and automations, moves its `updatedAt`, and adds a line to its timeline
("added Tags: VIP, Partner"). The records at the other end are not changed: no
hook runs for them and their timelines say nothing.

With [record scopes](#scopes), a record brings back only the related records its reader can
reach, and `<field>Count` counts only those. See
[Security](security.md#record-scopes) for what a link between scopes means.

Each field that owns its links has a table, `<object>_<field>` (`contacts_tags`),
with one row per pair, made by `bun run gen` and `bun run db:push` like any
other. Deleting a record deletes its links, never the records at the other end.
`gen` refuses a target or an inverse that doesn't fit, `required`, a field
named `<field>Ids`, `<field>Count` or `<field>Links` beside it, a links table
whose name another table has, and a view sorted by the field. The config itself
is refused, by the server as well as by `gen`, when a links table or an
object's table would be one of the Spool's own (an object `file` with a field
`uploads` would keep its links in `file_uploads`). Renaming the
field or its object names a new, empty table: the links stay in the old one
until you move them.

### Pipelines and stages

A stage is a `select` field. Two option keys turn it into a sales pipeline:

- `probability` (0 to 100) is the chance of winning a record at that stage. When
  any option has one, `home.dashboard` and `reports.overview` answer a total
  weighted by it beside the plain one.
- `when` limits an option to some values of another select, named by the field's
  `dependsOn`. That gives one object several pipelines, each with its own stages.
  Options without `when` belong to every pipeline.

```json
"pipeline": {
  "type": "select",
  "default": "sales",
  "options": [{ "value": "sales", "label": "Sales" }, { "value": "bids", "label": "Bids" }]
},
"stage": {
  "type": "select",
  "dependsOn": "pipeline",
  "default": "proposal",
  "options": [
    { "value": "proposal", "label": "Proposal sent", "when": ["sales"], "probability": 40 },
    { "value": "bidOut", "label": "Bid out", "when": ["bids"], "probability": 50 },
    { "value": "won", "label": "Won", "probability": 100 },
    { "value": "lost", "label": "Lost", "probability": 0 }
  ]
}
```

The server rejects a stage that doesn't apply, whoever sends it (a front end, a
CSV import, the assistant). Moving a
record to another pipeline moves it to that pipeline's first stage, unless its
stage belongs to both. A new record takes the stage's `default` if it applies to
the chosen pipeline, and the pipeline's first stage if not. `dependsOn` must name
a select on the same object that doesn't depend on a field itself.

Give each pipeline a view of its own with a [view filter](#views):

```json
{ "id": "sales", "label": "Sales pipeline", "filters": { "pipeline": "sales" } }
```

### Encryption

`"encrypted": "storage" | "eq" | "match" | "search"` marks a field for
[CipherStash](https://cipherstash.com) searchable encryption:

| Mode      | Queries on ciphertext            |
| --------- | -------------------------------- |
| `storage` | none (encrypted at rest only)    |
| `eq`      | exact match                      |
| `match`   | free-text search                 |
| `search`  | exact match, range and free-text |

The mode also decides what the server will ask of the field today: which
[filter operators](search-and-filters.md#encrypted-fields) it has, and
whether search reads it. An encrypted field's values are never part of the
quick index a front end searches, apart from a record's title.

> **Status:** `@cipherstash/stack-prisma` doesn't support Prisma 8 yet, so marked
> fields are currently stored as **plaintext**. `gen` prints a warning for each
> one. Keep the markers: once support lands, the generator will emit encrypted
> column types and no config change will be needed.

## Record rules

Guarantees about an object's records that hold however a record is written: the HTTP API,
the assistant and workflows (the tool API), CSV imports, and your own code
(`@swirls/spools/extensions`, or `records.ts` directly). The data layer enforces them
(`packages/spools/src/server/records.ts`, `record-rules.ts`), and the database keeps
uniqueness. A front end can leave out the inputs a rule refuses: `pageReach` in
`@swirls/spools/state` says which fields of a record are open to change.

```json
"visits": {
  "fields": {
    "member": { "type": "text", "required": true, "immutable": true },
    "job": { "type": "relation", "to": "jobs", "immutable": true },
    "checkedOutAt": { "type": "datetime" },
    "hours": { "type": "number", "audit": { "note": "timeNote" } },
    "timeNote": { "type": "longtext", "readonly": true },
    "crewNote": { "type": "longtext", "untrusted": true }
  },
  "unique": [
    {
      "name": "oneOpenVisit",
      "fields": ["member", "job"],
      "where": { "field": "checkedOutAt", "empty": true },
      "message": "This person already has an open visit on this job."
    }
  ]
},
"closeouts": {
  "lock": { "when": { "field": "status", "equals": "submitted" }, "except": ["reviewed"] }
},
"messages": { "appendOnly": true }
```

**Conditions** (`where`, `lock.when`, `parentLock.when`) are a small, closed language: one
condition or a list of up to five that must all hold. `{ "field": "status", "equals":
"submitted" }` compares a text, select, number, yes/no, relation (by the related record's id) or
teammate field with a value. `{ "field": "stage", "in": ["won", "lost"] }` holds when the field
is one of up to twenty values, and `{ "field": "stage", "notIn": ["won", "lost"] }` when it is
none of them (an empty field is none of them). `{ "field": "checkedOutAt", "empty": true }` (or
`false`) asks whether any field is empty. `{ "anyOf": [ <group>, <group>, ... ] }` holds when at
least one of two to five groups does, each one condition or a list that must all hold; it takes
its place in a list like a condition, and holds no other `anyOf`. Every store says the same
thing: the data layer, PGlite's and Prisma's partial unique indexes (`in` is `IN (...)`, `notIn`
is `IS NULL OR NOT IN (...)`, `anyOf` is `OR`). An encrypted field can't
be named.

```jsonc
"where": [
  { "field": "stage", "notIn": ["complete", "cancelled"] },
  { "anyOf": [{ "field": "fieldStatus", "empty": true }, { "field": "fieldStatus", "notIn": ["closed"] }] }
]
```

| Key          | On     | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `unique`     | object | Up to ten rules, each `{ "fields": [...], "where"?, "name"?, "message"? }`. No two records that meet `where` share the values of `fields`. An empty value never clashes. A write that would break one fails with a `Conflict` naming the rule (`name`, or the fields joined by `+`) and saying `message`, or a sentence made from the rule.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `lock`       | object | `{ "when", "except"?, "message"? }`. Once a record meets `when`, a change to any field but those in `except` is refused, whoever asks. The change that makes the record meet it is allowed. A locked record is deleted only by the server's own work (`asSystem`), never by a person or the assistant: gate such an action yourself (an admin-only endpoint or handler), so a wrong submission or an erasure request can still be honoured. The records it pointed at say on their timeline who removed it, and that it was a system removal.                                                                                                                                                                                                                      |
| `parentLock` | object | `{ "on", "when", "message"? }`. `on` is a relation field; `when` is conditions on the record it points at (the parent). Once the parent meets `when`, no record of this object pointing at it is added, changed (nor moved onto or off it) or deleted, whoever asks: `"inspectionAnswers": { "parentLock": { "on": "closeout", "when": { "field": "status", "equals": "submitted" } } }`. Checked with the parent held, so a change to the parent and one to a record of it happen one after the other. Deleting is the exception, for the server's own work only (`asSystem`): it may delete such a record, or the parent itself, which then takes the records it locks with it in the same hold; a person may delete neither. Changes stay refused for everyone. |
| `appendOnly` | object | Records are created and deleted, never changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `immutable`  | field  | The value the record was made with stays. Sending the value it already holds is no change, so a form that sends every field back is not refused. On a `relations` field, its links stay as made.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `readonly`   | field  | Only the server's own code writes it (below). Refused from a person, not matched by CSV import, marked `readonly` for the assistant.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `audit.note` | field  | Each change a person (or the assistant) makes to the field adds a line to the named `text` or `longtext` field of the same record, in the same write: `2026-12-01 09:30 Pat Office changed Hours: 4 → 5.5`. The trail keeps its newest 20,000 characters. The note field must be `readonly`, so nobody edits the trail by hand.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `untrusted`  | field  | The tool API hands its values to the assistant wrapped, `{ "untrusted": true, "text": "..." }`, so the model reads them as data. The timeline says "updated <field>" for a change to it, not the value. Search and everything else are unchanged. Mark the object's title field `untrusted` too when it is ever made from such text (a hook copying one in): its title then comes wrapped wherever the tool API shows it. `spools gen` warns of an object with untrusted fields whose title isn't marked. Nothing follows text through your own code for you.                                                                                                                                                                                                      |

**Who the server is.** A `readonly` field is refused when whoever a write is put down to is a
person: a teammate, the assistant (`Assistant`), a CSV import. The server's own code may set
it in three ways:

- a `beforeCreate` or `beforeUpdate` hook returns it (a hook's values are the app's own, and
  are not checked for it);
- your code writes as nobody: `createRecord(objectKey, values, null)` or
  `updateRecord(objectKey, id, values, null)` from `@swirls/spools/extensions` (the timeline
  shows "Website"; inside `asSystem(...)` when the Spool has record scopes);
- your code calls the data layer, `records.createRecord` or `records.updateRecord`, which runs
  no hooks and writes no timeline.

`immutable`, `lock`, `appendOnly` and `unique` hold for the server's own writes too. An
`audit` trail is written only for a person's change.

**Uniqueness and the database.** Each rule is a unique index (partial, when it has `where`) in
every database: PGlite makes it from the config as it starts, and Prisma's schema has it as
``@@index([...], unique: true, where: sql`...`)``, which `db:push` and `db:plan` apply to
Postgres. The data layer looks for a clash first and says it as a `Conflict`; two writes that
race past that are told apart by the index, and the one it refuses is said the same way, never
as the database's own error. A clash is looked for as the server: a record out of the writer's
[record scope](security.md#record-scopes) clashes too, and is never named. Before adding a rule
to an object that has records, see [Database: uniqueness rules](database.md#uniqueness-rules).

## Live updates

```json
"live": { "seconds": 20 }
```

`seconds` (5 to 3600) is how often a front end should ask whether what it shows has
changed. The server keeps a mark for each object and each record, moved by every change, and
the `changes.since` operation says which of up to ten keys moved since the token a previous
answer gave: one small request, after which a page reloads only what changed. A key is an
object key, or `<object>:<record id>`, and a key the person can't read says nothing.
`session.get` answers the config, so a front end reads `live.seconds` from there. Leave
`live` out and the marks are still kept; how often to ask is then the front end's own choice.

An object's mark moves when any record of it changes; a record's when the record, its
timeline, tasks or notes change. `signals.also` on an object names relation fields whose
records hear of its changes too: with `"signals": { "also": ["job"] }` on visits, a job's
mark moves when one of its visits changes. The marks are kept in the `change_signals` table
([Database](database.md#change-signals)). With `createQueries` from `@swirls/spools/query`,
`changed()` marks everything read from the Spool stale, so it is read again
([Front ends](front-ends.md)). Code of your own on the server reads the marks with `changedSince(keys, token)` from
`@swirls/spools/extensions`, which answers for whoever the code runs for, or
`changedSinceAs(keys, token, mayRead)` with a check of your own for a caller who is not a
teammate.

## Views

A view is a name for some of an object's records: the filters that pick them and the order
they come in. How a view is drawn (as a table, a board, which fields it shows) is the front
end's.

```json
{ "id": "all", "label": "All deals", "sort": { "field": "createdAt", "dir": "desc" } }
{ "id": "big", "label": "Big deals", "filters": [{ "field": "value", "op": "gte", "value": 5000 }] }
```

| Key       | Required | Description                                                                                                                                                                                                                                                |
| --------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`      | yes      | What a request names the view by (`viewId`). camelCase.                                                                                                                                                                                                    |
| `label`   | yes      | Its name.                                                                                                                                                                                                                                                  |
| `sort`    | no       | One `{ "field", "dir" }`, or a list of up to three: records equal on the first are ordered by the next. `dir` is `asc` (the default) or `desc`. A relation sorts by the related record's title.                                                            |
| `filters` | no       | The records the view picks out. The short form pins fields to a value: `{ "pipeline": "sales" }` or `{ "active": true }`. The long form is a list of conditions with operators, all of which must hold; a list of lists matches when any one of them does. |

Sort and filters name field keys or system columns (`createdAt`, `updatedAt`, `createdBy`,
and the activity dates `lastActivityAt`, `lastContactedAt` and `nextTaskDue`). A `relations`
field can't be sorted by. Every field type has its own filter operators, and conditions can
reach through relations: see [Search and filters](search-and-filters.md#in-the-config).
`gen` refuses a view that sorts by an unknown field or by the same column twice, and a
filter the list itself would drop.

The `records.list` operation reads a page of an object's records through the view a request
names (`viewId`). A request that names no view is read through none: every record, newest
first, unless it carries `filters` or a `sort` of its own. No view is ever chosen for a
request, so a list page that should open on a view names it (the first of `views` in the
answer, say), and the answer's `view` says which one the page was read through, or `null`. A
`viewId` that is no view of the object's is refused with `not_found`. What a list looks like is asked for in the request: `pageSize` (50 unless it says,
500 at most), `fields` (the fields each record comes back with) and `calculations` (totals
over every record that matches, by field: `sum`, `avg`, `min`, `max`, `filled` or `empty`).
`filters`, `sort` and `q` in the request stand in for the view's own.

### Saved views

The views in the config are the starting point. Anyone can change a view's name, sort and
filters with `views.save`, or make a new one with `views.create`, for everyone or
(`"private": true`) for themselves alone. Those changes are stored in the `saved_views` table,
so they need no deploy.

- Changing a config view stores an override. `views.delete` on it removes the override, and
  the view goes back to what the config says.
- A view made with `views.create` is renamed with `views.save` and deleted with
  `views.delete`.
- If you later remove a field from the config, saved views drop it. A config change
  can't break a saved view.

## What every Spool has

These need no configuration. Each is a set of operations a front end calls
([Front ends](front-ends.md)):

| Part       | Operations                                                    | What it does                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dashboard  | `home.dashboard`                                              | Record counts, the asker's open tasks and recent activity. With [`home.pipeline`](#home) in the config, their own pipeline                                                        |
| Tasks      | `tasks.list`, `tasks.create`, `tasks.update`, `tasks.delete`  | To-dos with a due date and assignee, optionally linked to a record                                                                                                                |
| Notes      | `notes.list`, `notes.save`, `notes.delete`                    | Titled notes, optionally linked to a record                                                                                                                                       |
| Favourites | `favorites.toggle`                                            | Each person's own starred records                                                                                                                                                 |
| Files      | `files.*`                                                     | A folder per record, a shared library, and any folders the team adds. Needs a file store: see [Files](files.md)                                                                   |
| Activity   | `activities.log`, `email.send`                                | Calls and meetings logged on a record with an outcome, when they took place and notes; a one-off email to an address on a record, kept on its timeline                            |
| Reports    | `reports.overview`, `reports.activity`, `reports.activityCsv` | Records created per week and a breakdown of every `select` field, and what each teammate did in a period. With [`home.pipeline`](#home): each person's open pipeline and win rate |
| Workflows  | `workflows.overview`                                          | Your automations, record actions and campaigns, with recent runs                                                                                                                  |
| CSV        | `records.exportCsv`, `records.matchTitles`, `records.import`  | Export and import of an object's records                                                                                                                                          |
| Assistant  | `assistant.*`                                                 | The assistant's chats. Needs Swirls: see [The assistant](swirls.md#the-assistant)                                                                                                 |

`email.send` sends from the teammate's [own mailbox](mailbox.md) when their sign-in allows
it, and otherwise through your email provider.

### Reports

`reports.overview` answers records created per week and a breakdown of every `select` field.
If the object has a `currency` field, each breakdown also totals it, weighted by win
probability when the options have one.

`reports.activity` answers what each teammate did in a range of up to two years:

| Figure          | Counts                                                                                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Calls           | Calls logged on a record, with how many connected                                                                                                                                 |
| Emails          | Emails sent with `email.send`, and emails teammates sent to contacts from [their own mailbox](mailbox.md). Emails sent by sequences are listed under the sequence, not a teammate |
| Meetings        | Meetings logged on a record, and finished calendar events with contacts from a teammate's calendar                                                                                |
| Tasks completed | Tasks completed in the period, credited to whoever completed them                                                                                                                 |
| Notes           | Notes written in the period                                                                                                                                                       |

Everyone on the access allowlist is listed, including people with nothing logged.
A call or meeting counts on the day it took place, not the day it was entered.
`reports.activityCsv` answers the same figures as CSV. Email and meetings are
picked up automatically for teammates who have connected their account; calls
made on a phone are only counted once someone logs them.

### CSV export and import

`records.exportCsv` answers an object's records through a view, with the search, filters
and sort given, as CSV. `records.import` creates up to 1,000 records from rows of text
values: columns are matched to fields by key or label, `select` values by option label, and
relations by the related record's title (`records.matchTitles` says which records some
titles name, so a front end can show what will match before it imports). A `relations`
field is one cell with its titles separated by `;` (`VIP; Partner`), up to 1,000 of them on
export, which is as many as an import takes for one record; on import each title is matched
the same way, and one that matches nothing is left out. A title that itself contains `;`
can't be matched: use the record's id in its place. An import doesn't fire automations.

## Actions

Things to run for one record, which a front end usually offers as buttons. The
`records.runAction` operation runs one by its `id`:

```json
{ "id": "enrich", "label": "Enrich with AI", "run": "swirls:enrich_contact" },
{ "id": "onboard", "label": "Start onboarding", "run": "campaign:onboarding", "confirm": "Send the onboarding sequence?" }
```

`run` targets (shared with automations):

| Target              | What runs                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflow:<name>`   | A workflow of the Spool's agent engine, by name. Input: `{ objectKey, record, actor, trigger }`. See [Swirls](swirls.md) and [eve](eve.md). |
| `swirls:<workflow>` | The same, as a Spool on Swirls writes it.                                                                                                   |
| `campaign:<key>`    | Enrolls the record in a campaign (once per record).                                                                                         |
| `local:<handler>`   | A handler in [`src/app/extensions.ts`](../apps/starter/src/app/extensions.ts).                                                              |
| `convert:<key>`     | Makes another record from this one, as [`conversions`](#conversions) says.                                                                  |
| `<kind>:<name>`     | Any kind your extensions register. See [Extending](extending.md#run-targets-add-a-new-kind).                                                |

`gen` and server start-up check that every target resolves, so a misspelt
campaign, handler or kind fails early instead of when someone runs the action.
`confirm` is a question for a front end to ask before it runs one; the server
doesn't ask.

## Home

`home.pipeline` names the object people sell from. The `home.dashboard` operation then
answers each person their own pipeline beside the record counts, their open tasks and recent
activity.

```json
"home": {
  "pipeline": {
    "object": "deals",
    "stage": "stage",
    "owner": "owner",
    "won": ["won"],
    "lost": ["lost"],
    "value": "value",
    "closed": "closeDate"
  }
}
```

| Key               | Required | Description                                                                                                                                                                                                  |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pipeline.object` | yes      | The object people sell from.                                                                                                                                                                                 |
| `pipeline.stage`  | yes      | The `select` field that is a record's stage. See [Pipelines and stages](#pipelines-and-stages).                                                                                                              |
| `pipeline.owner`  | yes      | A `user` field saying whose each record is. Its label is what you call that person: "Owner", "Rep", "Designer". A list of up to three when a record has more than one person on it: `["owner", "designer"]`. |
| `pipeline.won`    | yes      | The stage values that mean a record was won.                                                                                                                                                                 |
| `pipeline.lost`   | no       | The stage values that mean it was lost. Every stage that is neither won nor lost is open.                                                                                                                    |
| `pipeline.value`  | no       | A `currency` field, totalled for the open records and for each stage. Without it, records are only counted.                                                                                                  |
| `pipeline.closed` | no       | A `date` field holding the day a record was won or lost. With it, the win rate covers the last 90 days; without it, every closed record.                                                                     |

With `pipeline`, `home.dashboard` answers the person who asks:

- **Open records**: how many of the records that name them are at an open stage, and
  what they add up to. When the stages have a `probability`, the total weighted by it
  comes too.
- **Won and lost**: how many of their records were won and how many lost, from which a
  front end makes the win rate.
- **Each open stage** that holds a record, in the config's order, with its count and
  total.

With several owner fields a record is someone's when any of them names them, and is
counted once however many do. `reports.overview` answers one table for each field: the
same records by who sold them, and by who designs them.

Someone no record names (an owner of the business, a bookkeeper) is answered the whole
team's figures instead, and the answer says so (`whose`). A [role](roles.md) can name which
owner fields make a record its holder's, show its holders the team's, or give them no
pipeline. [Scopes](#scopes) apply as they do everywhere: the figures only cover records the
person may read. The server reads up to 2,000 open records, and the answer says when there
are more (`truncated`).

`reports.overview` answers the same figures for everyone: each person's open records
and total, what they won and lost, and a line for the team.

`gen` checks that each field exists and has the type above, that `won` and
`lost` are options of the stage, and that at least one stage is left open.

## Automations

```json
"automations": [
  { "on": "contacts.created", "run": "swirls:new_contact" },
  { "on": "deals.updated", "run": "local:notifySlack" }
]
```

Events: `<objectKey>.created`, `.updated`, `.deleted`. They fire for changes made
by people (through the HTTP API) and by the assistant. Failures are logged and
never block the change that triggered them.

`when` keeps an automation to some records: `select` fields, each with the values
it may hold. All of them must match.

```json
{ "on": "deals.updated", "when": { "stage": ["lost"] }, "run": "campaign:winBack" }
```

On `.created` and `.deleted` it runs for a record that matches. On `.updated` it
runs when a record comes to match, not each time one that already does is
changed: a deal that is moved to Lost starts the sequence, and a note added to a
lost deal does not. To change or reject a write, or to
compare against the previous value, use [hooks](extending.md#hooks-react-to-record-changes).

## Conversions

Turning one record into another is an ordinary thing to do: a lead
becomes a deal, a won deal becomes a job, a quote becomes an order. A conversion
says how, so nobody types it again:

```json
"conversions": {
  "dealFromContact": {
    "from": "contacts",
    "to": "deals",
    "fields": {
      "title": "name",
      "company": "company",
      "contact": { "value": "@record" },
      "owner": ["owner", { "value": "@me" }]
    },
    "set": { "status": "qualified" }
  }
}
```

Run it from an action, or by itself when a record changes:

```json
{ "id": "makeDeal", "label": "Make a deal", "run": "convert:dealFromContact" }
```

```json
{ "on": "deals.updated", "when": { "stage": ["won"] }, "run": "convert:jobFromDeal" }
```

| Key      | What it says                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `from`   | The object whose record is converted. An action or automation that runs the conversion must be on this object.                                               |
| `to`     | The object of the record that is made.                                                                                                                       |
| `fields` | The new record's fields, by key. Each takes its value from one source, or from the first of a list that gives one.                                           |
| `link`   | A relation on `from` to `to`. It is set to the new record, and a record that already holds one is not converted again: the action answers the record it has. |
| `set`    | Values set on the `from` record once the new one exists, such as the stage it moves to.                                                                      |

A source is one of:

| Source                                          | Gives                                                                                                                            |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `"name"`                                        | That field of the `from` record. A relation copies to a relation to the same object.                                             |
| `{ "value": "new" }`                            | A fixed value. `"@today"` is today's date, `"@me"` whoever ran it, and `"@record"` the `from` record, for a relation back to it. |
| `{ "from": "type", "map": { "kitchen": "k" } }` | What that field's value becomes. A value the map doesn't list gives nothing.                                                     |
| `["quoted", "estimate", { "value": "@today" }]` | The first of these that gives a value.                                                                                           |

A field none of whose sources gives a value is left out, so the new record takes
its default. The new record is made as any other is, by whoever ran the
conversion: role access, record scopes, required fields, hooks and automations
all apply, and a conversion that can't make its record says why and changes
nothing. The `from` record's timeline says what was made from it. A field that
holds many records (`relations`) can't be copied.

For anything a conversion can't say, write a
[handler](extending.md#handlers-run-your-own-code-from-an-action-or-automation) and run it with
`local:<handler>`.

## Campaigns

```json
"campaigns": {
  "onboarding": {
    "label": "Onboarding",
    "object": "contacts",
    "emailField": "email",
    "stopWhen": { "status": ["customer", "churned"] },
    "steps": [
      { "id": "welcome", "wait": "0m", "subject": "Welcome, {{name}}", "body": "Hi {{name}}, ..." },
      { "id": "tips", "wait": "3d", "subject": "Three tips", "body": "..." }
    ]
  }
}
```

- `wait` is relative to the previous step: `"0m"`, `"90m"`, `"12h"`, `"3d"`.
- `{{field}}` placeholders are filled from the record when each step sends, so edits
  made mid-campaign are picked up. `{{unsubscribeUrl}}` is also available.
- `emailField` is an `email` field of the campaign's object, or one of a record it is
  related to: `"contact.email"` writes to the contact a deal names. Placeholders
  reach the same way: `{{contact.name}}`. The sequence still belongs to the deal: it
  is on the deal's timeline, and the deal's `stopWhen` stops it.
- Before every step the record is re-read. If it was deleted or a `stopWhen` field
  matches, the sequence stops for that record. If the address is missing or on the
  suppression list, that one email is skipped and the next is tried when it is due.

See [Campaigns](campaigns.md) for delivery, unsubscribes and operations.

## Marketing

```json
"marketing": {
  "website": "https://acme.com",
  "tags": { "ga4": "G-ABCDE12345", "metaPixel": "1234567890123456" },
  "channels": {
    "company": { "label": "LinkedIn page", "network": "linkedin", "account": "urn:li:organization:12345" }
  },
  "ads": {
    "meta": { "label": "Meta Ads", "network": "meta", "account": "1234567890" }
  }
}
```

- `website` is the business's site, as an `https://` address. It is the only required part.
- `tags` are the tracking tags the business uses, by id: `gtm`, `ga4`, `googleAds`,
  `metaPixel`, `linkedinInsight`. Each id must be in its vendor's form.
- `channels` are where posts can go. `network` is `linkedin`, `facebook`, `x`, or one your
  app adds.
- `ads` are the ad accounts whose results are read. `network` is `meta`, `google`, or one
  your app adds.
- `via` on a channel or an ad account says who calls the network: `"direct"` (the server,
  the default where it can) or `"swirls"` (a workflow).

A front end reads all of it with the `marketing.get` operation. See
[Marketing](marketing.md).

## The assistant

`assistant` says what the assistant is called and which objects it never reaches. What the
assistant can do is not set here: that is its tools, in `swirls/assistant.swirls` (see
[Swirls](swirls.md#the-assistant)).

```json
"assistant": {
  "name": "Assistant",
  "deny": ["ledger"]
}
```

| Key    | Description                                                                                                                                                                                                                                                                       |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name` | What the assistant is called, for a front end to show. Up to 40 characters; "Assistant" when unset.                                                                                                                                                                               |
| `deny` | Objects the tool API (the assistant, and workflows calling back) never reads or writes: their records are "not found" to it, and a relation to one carries no title. A tool call can't say which person it acts for, so [role access](roles.md#access) can't narrow it; this can. |

## Module settings

A [module](modules.md) listed in `src/spool.server.ts` may take settings, under its name:

```json
"modules": {
  "approvals": { "object": "deals" }
}
```

Each module checks its own with its schema when the server starts and when `bun run gen`
runs, and `spool.config.schema.json` describes them for your editor. Settings for a module
the Spool doesn't list are refused. A module's objects, fields and roles are not
written here: they come with the module, and become part of the config this page describes.
To change one, define it here too and name it in `overrides` in `src/spool.server.ts`
([How the parts are put together](modules.md#how-the-parts-are-put-together)).
