---
'@swirls/spools': minor
'@swirls/create-spools': minor
---

Record page sections: an object's fields in named groups on its record page and new-record form,
most of them collapsed, each role seeing what it cares about open (docs/configuration.md#record-page-sections).

- **`objects.<key>.sections`**: an ordered list of `{ key, label, fields, collapsed? }`. Fields no
  section names go in a last, collapsed "More details" section (key `more`). The title field heads
  the page above every section. A field in two sections, an unknown field, the title field and two
  sections with one key are refused.
- **`roles.<role>.record.<object>`**: `{ open?, hide? }`. Someone holding several roles has open
  every section any of them opens, and a section is left off only when every role they hold hides
  it. With no role, each section starts as the config says. `hide` is presentation only: role
  `access` is what keeps an object from a role (docs/roles.md#record-page-sections).
- **Each person's toggles** are remembered in their browser per object and section, and never bring
  back a section their roles leave off.
- **The new-record form** uses the same sections, with the title field and every required field
  first and open, whatever a role hides or collapses.
- **Modules** add sections to an object they don't own with `extend.<object>.sections`, over any
  contributor's fields, checked on the composed config; a section key two contributors use is
  refused unless the app names `objects.<object>.sections.<key>` in `overrides`.
- Section headers are buttons with `aria-expanded`, reachable from the keyboard.

**What existing apps do.** Nothing: without `sections` an object's record page and form are as
before. Run `bun run crm:gen` after adding them, so the editor knows the new keys. No table changes.
