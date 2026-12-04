---
'@swirls/spools': patch
---

A value changed in place shows at once and stays: it no longer goes back to the old value while
the page reads the record again.

- **A field edited in place** (a table cell, the record page's details, a layout's `Field` and
  `Fields`) shows what was typed or picked from the moment it is, instead of the old value dimmed
  until the page had read the record again. A save the server refuses puts the old value back and
  says why.
- **`Stages` on a laid-out record page** keeps the step that was chosen. It used to show the new
  step, then the old one again for as long as the record's read took, then the new one: the
  router says a reload is done before the record's route has its new data.
- **A layout's components draw the page's own record** when they are handed that record, so a
  `RecordHeader`, `Fields` or `Stages` follows a save as soon as the page has it, without waiting
  for the layout's other Queries.

**What existing apps do.** Nothing: no config, route or table changes.
