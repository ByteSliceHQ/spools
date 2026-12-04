---
'@swirls/spools': minor
---

Layouts can count and add up every record, not a page of them, and draw the result
(docs/layouts.md#tools).

- **`summary`**, a tool for `Query`: every record of an object that `where` keeps, counted, and a
  number or currency field added up, grouped `by` a select, user, relation, boolean or text
  field. A select's groups are its options in order, with each option's `weighted` sum when
  options have a `probability`; a teammate's group is named, a related record's titled. `top`
  brings each group's largest few records. `{owner: "@me"}` keeps it to whoever is signed in. It
  reads through the same list as `records`, so role access and record scopes apply; it counts up
  to 10,000 records and says `capped` past that.
- **`where` asks more than equality**, in `records` and `summary`: a field takes `{op, value}`,
  one of the list filters' questions. `{closeDate: {op: "inNext", value: 30}}`,
  `{status: {op: "notIn", value: ["received"]}}`, `{dueDate: {op: "before", value: $today}}`. A
  question a field can't be asked is refused, as a field the object hasn't is.
- **`Funnel(groups, object, format?, fields?, hideEmpty?, empty?)`**: a summary as bars, one for
  each group, with its sum and count. A group that came with records opens to list them.
- **`Stats(groups, show?, format?)`**: a tile for each group of a summary.
- **`Stat`** takes `to`, a page of the CRM the tile links to.
- **`Steps(steps, records, stops?)`**: one line of steps that a record and the records it leads
  to move along (a deal, then the job it became), with values that end the line early.

**What existing apps do.** Nothing: no config, route or table changes. `spools ui prompt` now
describes the new tool and components. An app component of your own named `Stats`, `Funnel` or
`Steps` is now shadowed by the kit's: rename it.
