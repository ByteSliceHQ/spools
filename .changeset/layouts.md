---
'@swirls/spools': minor
'@swirls/create-spools': minor
---

Layouts: pages and record pages a Spool lays out itself, written in `crm.config.json` and drawn
with a kit of Spools' own (docs/layouts.md). The classic pages stay, and are the default.

- **`ui.pages.<key>`**: a page of your own at `/pages/<key>`, in the sidebar, with `label`,
  `icon`, `nav` and the `roles` whose sidebar lists it.
- **`ui.records.<object>`**: that object's record page laid out as you say, for everyone or for
  some `roles`. A "Classic view" link (`?view=classic`) opens the page as it always was.
- **Written in OpenUI Lang**, the open-source language for describing an interface, which people
  and coding agents both write well. Nothing is generated while someone uses the CRM: a layout is
  text in the config.
- **The Spools kit**: 32 components (Page, Columns, Card, Tabs, Stat, RecordHeader, Stages,
  Fields, Records, Timeline, Tasks, Notes, Files, Panels, Button, Input and more) that use the
  CRM's own controls, so a field is edited in place as on the classic page.
- **Tools** a layout reads and changes the CRM with: `record`, `records`, `me`, `update_record`,
  `create_record`, `run_action`, `create_task`, `add_note`. Each is one of the CRM's own server
  functions, so role access, record scopes, record rules and hooks apply as everywhere. A layout
  is presentation only.
- **Your own components**: `defineLayoutComponent` in `@swirls/spools/ui/slots`, listed under
  `components` in `defineSpoolUi`.
- **`spools ui check`** says what is wrong with each layout, and **`spools ui prompt`** prints
  what a coding agent needs to write one for this Spool. `spools gen` warns about both a layout
  that will not draw and a missing route file.

**What existing apps do.** Nothing, until you want a layout. For pages of your own, add
`src/routes/_crm/pages.$page.tsx` (docs/upgrading.md#layouts-09); new Spools have it. An object
may not have the key `pages` in a Spool with `ui.pages`. No table changes.
