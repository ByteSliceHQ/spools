# Search and filters

How records are found: what the server searches, the filters a list takes, and how a front
end keeps a list's filters in its address.

- [Search](#search)
- [Filters](#filters)
- [Sorting](#sorting)
- [A list's address](#a-lists-address)
- [In the config](#in-the-config)
- [How it works](#how-it-works)
- [Limits](#limits)

## Search

Search has two halves, each an operation a front end calls ([Front ends](front-ends.md)):

| Operation      | Answers                                                                                                                                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search.index` | The quick index: every record's id, title, a summary line and its short, unencrypted [`searchable`](configuration.md#fields) fields, and every note's title. A front end fetches it once and matches against it as each key is pressed |
| `search.deep`  | What the index doesn't hold: records by every searchable field, notes by title and body, emails, calls and meetings by subject or summary and body, tasks by title                                                                     |

Two more narrow one kind of thing: `records.searchTitles` answers one page of an object's
record titles for what was typed (what a relation picker offers), and `files.search` answers
files and folders by name when a [file store](files.md) is set up. A list is searched with
`q` in `records.list`, which looks at the title and every searchable field.

Every word typed must match somewhere. Text is matched whatever its case. In the text of
notes, emails, calls and tasks, word endings don't matter ("cabinets" finds "cabinet") and the
last word may be unfinished.

**The quick index.** `search.index` answers one JSON string:

```ts
{
  at: string // when the server read it; send it back as `since`
  objects: {
    [objectKey]: {
      fields: string[] // the fields the values after the summary belong to
      rows: [id, title, summary, ...values][] // most recently changed first
      total: number // how many records the object has
    }
  }
  notes: { rows: [id, title, objectKey, recordId][]; total: number }
  views: { id: string; label: string; objectKey: string }[] // views made with views.create
  scope?: string // which record scopes it was read for
}
```

`@swirls/spools/state` has the matching: `createIndexStore` keeps the index and brings it up
to date with `since`, `searchIndex(index, q)` answers the ranked hits as each key is pressed,
and `highlight` and `snippet` mark what matched. They are plain functions with no React.

The summary line is the record's first two short fields, which tells two records of the
same name apart. With `since`, the answer holds only what changed after that moment, and
every object's `total`, so a front end can tell from the counts when something was deleted
and fetch the whole index again. An object with more than 25,000
records has its 25,000 most recently changed in the index, and `search.deep` finds the rest.
Fields marked `encrypted` are never in the index, apart from the title, and nor are
`longtext` fields; the server searches those. An object a person's
[role](roles.md#access) denies is not in their index, and with
[record scopes](security.md#record-scopes) the index holds only the records they can reach.

**The deep search.** `search.deep` answers a few results of each kind, each saying what it
is (`kind`), its title, and the record it is or hangs on. A record matched outside its title
says which field matched, with a snippet of the text. Notes and activities come back newest
first, with matches in the title or subject ahead of matches in the body; they are not
ranked by relevance, because scoring every email that mentions a common word is slow.

## Filters

A filter is data: a list of conditions, each a field, an operator and (for most operators)
a value. `records.list` and `records.exportCsv` take them as `filters`, a view holds them
([Configuration](configuration.md#views)), and the assistant's search tool takes the same
conditions.

```json
[
  [
    { "field": "stage", "op": "in", "value": ["won"] },
    { "field": "value", "op": "gte", "value": 5000 }
  ]
]
```

`filters` in a request is a list of sets. The conditions of a set must all hold, and a
record matches when it meets every condition of any one set. The operators and what `value`
is for each are in [In the config](#in-the-config).

`search.suggest` answers values of an object's short text fields that contain what was
typed, with how many records hold each ("west" answers Town "Westport", 142), for a front
end that offers filters as someone types. Only values several records share are answered,
from unencrypted fields and ones marked `search`.

### Operators

| Field type                                                  | Operators                                                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `text`, `longtext`, `email`, `phone`, `url`                 | contains, does not contain, is, is not, starts with, ends with, is empty, is not empty                                    |
| `number`, `currency`                                        | =, ≠, >, ≥, <, ≤, is between, is empty, is not empty                                                                      |
| `date`, `datetime`, Created, Updated                        | is, is before, is after, is between, in the last N days, in the next N days, more than N days ago, is empty, is not empty |
| `datetime`, Created, Updated, Last activity, Last contacted | as well: in the last N minutes, more than N minutes ago                                                                   |
| `select`, `relation`, `user`, Created by                    | is any of, is none of, is empty, is not empty                                                                             |
| `relations`                                                 | has any of, has all of, has none of, is empty, is not empty                                                               |
| `boolean`                                                   | is yes, is no                                                                                                             |

"Is", "is before" and "is after" take a date or a period: today, yesterday,
tomorrow, or this, last or next week, month, quarter or year. A period is kept
as written and worked out each time the list is read, in the time zone set by
[`app.timezone`](configuration.md#top-level), so a view of "closing this month"
is always this month. Weeks start on Monday.

The filters counted in days work in whole days of that time zone: "in the last 1 day" is
today and yesterday. A field that holds a date and a time can also be asked to the minute,
from the moment the list is read: _Last activity in the last 30 minutes_, _Created more than
120 minutes ago_. Up to 525,600 minutes, which is a year. "In the last" has no upper end: a
time still to come matches it too. A `date` field holds no time, so it has only the filters in
days.

Text is matched whatever its case. "Is not", "does not contain" and "is none
of" include records where the field is empty. For a teammate field, `"@me"`
stands for whoever is asking, so one shared "My deals" view works for
everyone.

### Activity

Every object has three dates the Spool keeps for you. They filter and sort
like any date field, and come back with every record.

| Field          | What it is                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------- |
| Last activity  | The most recent call, meeting, email, note or task on the record                             |
| Last contacted | The most recent call, meeting or email. An email that was drafted but not sent doesn't count |
| Next task due  | The earliest due date among the record's open tasks                                          |

"Not contacted in 30 days" is _Last contacted more than 30 days ago_; "never
contacted" is _Last contacted is empty_; "no next step" is _Next task due is
empty_. Field edits and automations don't count as activity.

### Through relations

- **A field of a related record.** `field` is `relation.field`:
  `company.industry` _is any of_ finance picks deals whose company is in finance. A deal with no
  company is treated as a deal whose company has nothing in that field: it
  matches "is empty", "is not", "is none of" and "does not contain", and
  nothing else.
- **Records that point here.** `field` is `~object.field`, with `has` or
  `hasNone`: `~deals.company` _has_ picks companies with any deals, optionally
  only those where some condition holds (`where`: _has deals where Stage is Won_).

Both go one step: not the company's owner's team, and not a condition through
a relation inside "has deals where".

A [`relations`](configuration.md#many-related-records) field is filtered by the
records it holds: _Tags has any of VIP or Partner_, _has all of_ them, _has none
of_ them, or holds nothing at all. "Has all of" takes up to 10 records, the
others up to 100. It works through a relation too (`company.tags`: the contact's
company has the tag; a contact with no company has none) and inside "has … where"
(_has contacts where Tags has any of VIP_). It does not reach into the related
records' own fields: filter by the tags, not by a tag's colour. With
[record scopes](security.md#record-scopes), a filter never tells about a related record its
reader can't reach: _has any of_ such a record finds nothing, and _has none of_ it finds
every row.

A list takes up to 4 sets of filters, 10 filters in a set, 5 conditions inside
one "has … where", and 40 conditions in all. A request or a link that carries
more is cut back to that many.

### Combining

The conditions of a set must all hold. One condition can hold several values
(_Stage is Won or Lost_). A second set is an "or": a record matches when it meets
every condition of either set.

### Encrypted fields

A field marked [`encrypted`](configuration.md#encryption) can only be asked what
its mode will be able to answer once encryption is in force:

| Mode      | Filters                                            | Search |
| --------- | -------------------------------------------------- | ------ |
| `storage` | is empty, is not empty                             | no     |
| `eq`      | those, and is, is not                              | no     |
| `match`   | is empty, is not empty, contains, does not contain | yes    |
| `search`  | all                                                | yes    |

## Sorting

`sort` in `records.list`, or on a view, is up to three levels of `{ "field", "dir" }`. Any
field with a column sorts, including a relation (by the related record's title), the system
columns and the activity dates; a `relations` field doesn't. Empty values go last in either
direction.

## A list's address

Filters and sort a person changes are tried, not saved: a front end keeps them in the page
address, beside the view, the search text and the page. So a filtered list can be bookmarked
or sent to a colleague, Back undoes the last change, and nobody else's view changes under
them. `views.save` writes them to the view for everyone who uses it, and `views.create`
makes a new view, for everyone or for its maker alone.

The rules for that address are in `@swirls/spools/state`, with no React and no server, and
`useListState` from `@swirls/spools/react` holds them as state:

| Address key | Holds                                                                     |
| ----------- | ------------------------------------------------------------------------- |
| `view`      | The view's id. Left out, the object's first view                          |
| `q`         | What was typed in search                                                  |
| `page`      | The page, from 1. Left out for the first                                  |
| `f`         | Filters that differ from the view's own. An empty list shows every record |
| `s`         | Sort that differs from the view's own                                     |

```tsx
import { useListState } from '@swirls/spools/react'

const list = useListState({
  objectKey: 'deals',
  address: Route.useSearch(), // the router's search params
  onAddressChange: (search) => void navigate({ search }),
  objects: session.config.objects, // from session.get
})

const deals = useQuery(queries.query('records.list', list.input)) // createQueries

list.addCondition({ field: 'stage', op: 'in', value: ['won'] })
list.toggleSort('value')
list.reset() // back to the view as saved
```

`list.input` is what to ask `records.list` for. Given `address` and `onAddressChange` the
address is the state; without them the hook keeps the state itself. Given `objects`, filters
and sort read from an address are cut back to what the config allows, as the server will
cut them, so a link written by hand can't show a filter the list doesn't apply. Every change
but turning the page goes back to the first page, and `list.changed` says whether the
address differs from the view, so there is something to save or clear.

On another framework, the same rules are plain functions: `listAddress` (a schema for the
address), `readListState`, `writeListState`, `listInput`, and one for each change
(`searchFor`, `toPage`, `showView`, `filterBy`, `addCondition`, `removeCondition`, `sortBy`,
`toggleSort`, `asSaved`). See [Front ends](front-ends.md#a-list).

`records.exportCsv` and the `calculations` of `records.list` follow the filters a request
carries.

## In the config

Mark the fields people will look things up by as `searchable`: phone numbers,
addresses, reference numbers.

Set the business's time zone once:

```json
"app": { "name": "Acme", "timezone": "America/New_York" }
```

A view's `filters` are the records it picks out. The short form pins fields to one
value; the long form is a list of conditions, all of which must hold; a list of
lists matches when any one list does.

```json
"filters": { "pipeline": "sales" }

"filters": [
  { "field": "stage", "op": "notIn", "value": ["won", "lost"] },
  { "field": "value", "op": "gte", "value": 5000 },
  { "field": "lastContactedAt", "op": "olderThan", "value": 30 },
  { "field": "company.industry", "op": "in", "value": ["finance"] },
  { "field": "owner", "op": "in", "value": ["@me"] }
]
```

| `op`                                                               | Field types                      | `value`                                                                                                                                       |
| ------------------------------------------------------------------ | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `contains`, `notContains`, `is`, `isNot`, `startsWith`, `endsWith` | text-like                        | a string                                                                                                                                      |
| `eq`, `neq`, `gt`, `gte`, `lt`, `lte`                              | number, currency                 | a number                                                                                                                                      |
| `between`                                                          | number, currency, date, datetime | `[low, high]`                                                                                                                                 |
| `on`, `before`, `after`                                            | date, datetime                   | `"YYYY-MM-DD"` or a period: `today`, `yesterday`, `tomorrow`, `thisWeek`, `lastWeek`, `nextWeek`, and the same for `Month`, `Quarter`, `Year` |
| `inLast`, `inNext`, `olderThan`                                    | date, datetime                   | a number of days                                                                                                                              |
| `newerThanMinutes`, `olderThanMinutes`                             | datetime                         | a number of minutes, up to 525600: in the last N minutes, more than N minutes ago                                                             |
| `anyOf`, `allOf`, `noneOf`                                         | relations                        | a list of record ids (`allOf`: up to 10)                                                                                                      |
| `in`, `notIn`                                                      | select, relation, user           | a list of option values, record ids or user ids (`"@me"` for the viewer)                                                                      |
| `yes`, `no`                                                        | boolean                          | none                                                                                                                                          |
| `empty`, `notEmpty`                                                | any                              | none                                                                                                                                          |
| `has`, `hasNone`                                                   | `~object.field`                  | none; optional `where`: conditions on those records                                                                                           |

A boolean is asked `yes` or `no` and carries no value: `{ "field": "reviewed", "op": "no" }`,
not `is` with `false`.

A list never refuses its filters: a condition it can't use is left out, so a link someone
edited by hand still shows a list. The answer of `records.list` says which were left out, and
why, under `dropped`:

```json
"dropped": [{ "field": "reviewed", "op": "is", "reason": "a boolean field takes \"yes\", \"no\"" }]
```

It is empty when every condition was applied. Check it when a list holds more than its
filters should have left.

`field` is a field key, a system column (`createdAt`, `updatedAt`, `createdBy`,
`lastActivityAt`, `lastContactedAt`, `nextTaskDue`), `relation.field` for a
field of a related record, or `~object.field` for the records of `object` whose
relation `field` points here. `gen` rejects a condition a list would not
apply.

`sort` takes one `{ "field", "dir" }` or a list of up to three.

The [assistant's](swirls.md) `spool_search` tool takes the same conditions as
`filters`.

## How it works

| Piece                                                                   | Where                                                                                                                              |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| What a condition is, operators per field type, relative dates, cleaning | `packages/spools/src/core/filters.ts` (pure, shared)                                                                               |
| Conditions to a database query                                          | `packages/spools/src/server/filter-query.ts`, used by `listRecords` and `countMatching` in `packages/spools/src/server/records.ts` |
| The shape of the quick index                                            | `packages/spools/src/core/search.ts` (pure)                                                                                        |
| Building the index, searching text on the server, value suggestions     | `packages/spools/src/server/search.ts`                                                                                             |
| A list's address                                                        | `packages/spools/src/core/list-state.ts` (pure), `useListState` in `packages/spools/src/react.ts`                                  |
| The operations                                                          | `packages/spools/src/server/operations/core.ts` and `workspace.ts`                                                                 |
| Views as stored                                                         | `packages/spools/src/server/views.ts`                                                                                              |
| The activity dates                                                      | `refreshStats` in `packages/spools/src/server/records.ts`                                                                          |

**The server searches text.** `search.deep` searches records by every searchable field
(which also covers what the index leaves out), notes and activities through two Postgres
full-text indexes (`notes_search`, `activities_search`, declared in
`packages/spools/src/server/store/tables.ts`), and tasks by title.

**Filters are data, checked in one place.** Whatever arrives from a request, a page
address, a saved view, the config or the assistant goes through `cleanFilters`,
which keeps only conditions that name something the config has, with an
operator the field's type and encryption mode allow and a value of the right
shape. The rest is dropped (the assistant's tool reports it instead), and a filter larger
than the [limits](#through-relations) is cut back to them. An operation checks a filter's
shape only and never refuses one for its size or contents, so an address someone edited by
hand answers a list instead of an error. The query builder then only ever sees conditions
it can express.

**The activity dates are columns** (`last_activity_at`, `last_contacted_at`,
`next_task_due`) on every object's table. `refreshStats` recomputes a record's
three from its activities and tasks whenever one is written; it does not touch
`updated_at`. To fill them for records that existed before, run `bun run db:stats`.

## Limits

- `records.list` answers 50 records a page unless `pageSize` says, and 500 at most.
- Relations are followed one step, in either direction.
- A filter is limited in size (see [Through relations](#through-relations)),
  because every condition is a test on every record and a filter fits in a
  link. The limits are in `packages/spools/src/core/filters.ts`. They bound what one request can
  ask; they are not a substitute for a statement timeout on the database role.
- No roll-up filters ("more than three deals") and no saved lists of records
  apart from views.
- File search covers names, not contents.
- Without database indexes on text columns, "contains" reads every row of the
  object. That takes a few milliseconds for thousands of records. Past a few
  hundred thousand, add trigram indexes (`pg_trgm`) on the searchable columns.

## Strict reads and conditional writes

Use options on the typed client when a dropped condition could change a business decision.

```ts
const people = client.records('contacts')
const { record } = await people.get(id)
await people.list({ strict: true, filters: [[{ field: 'name', op: 'contains', value: 'Lee' }]] })
if (record) {
  await people.update(id, { name: 'Lee' }, { expected: { updatedAt: record.updatedAt } })
}
```

Run `bun run gen` after upgrading. Strict reads require explicit, canonical filters (numbers as numbers, ascending ranges, unique option lists, no empty groups). A condition that would be shortened, removed or hidden by role access fails the request. Use UUIDs for record relations. Search requires a searchable field and accepts up to 200 characters and eight words. Use `records.get` for ids. Interactive reads still report dropped conditions.

Pass expected alongside values on records.update or any update in writeTogether. Supply a nonempty map of stored columns, including relation ids, explicit nulls, decimal money or ISO timestamps. Omit unrelated fields. The locked comparison fails with Conflict (rule expected, HTTP 409). Refresh before editing again. Earlier writes and timeline entries roll back. Keep before hooks free of side effects because they run before the locked comparison.
