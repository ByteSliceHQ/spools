---
'@swirls/spools': minor
'@swirls/create-spools': minor
---

Turn a record of one object into a record of another, from `crm.config.json`.

- **`conversions`**: by key, how a record of `from` becomes a record of `to`: each of the new
  record's `fields` from a field of the old one, a fixed value (`"@today"`, `"@me"` and
  `"@record"` among them), a value looked up in a `map`, or the first of a list that gives one.
  `link` names the relation on the old record that is set to the new one, and keeps a record
  from being converted twice. `set` puts values on the old record afterwards
  (docs/configuration.md#conversions).
- **`"run": "convert:<key>"`**: a new built-in run target, for an action's button or an
  automation. The new record is made as any other is, by whoever ran it.
- **`open` on a run target's result**: a handler may now return `{ message, open: "/deals/<id>" }`
  and the record page goes there once it has run. A conversion opens the record it made.

The config's check refuses a conversion whose fields, objects or relations don't fit, and a
`convert:` target on the wrong object. The starter has `dealFromContact`, behind "Make a deal" on
a contact.

**What existing apps do.** Nothing: `conversions` is optional and no table changes.
