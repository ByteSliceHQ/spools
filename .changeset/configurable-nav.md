---
'@swirls/spools': minor
'@swirls/create-spools': minor
---

The sidebar's order and Home's links are yours to set in `crm.config.json`.

- **`ui.nav.order`**: the links above the records in the order you give, every other link after
  them in its usual place. A link is one of the CRM's own pages (`home`, `tasks`, `notes`,
  `files`, `reports`, `workflows`, `marketing`, `integrations`, `team`), `pages.<key>` for a page
  of your own, or `entry.<key>` for a link a module or the app adds
  (docs/layouts.md#the-sidebars-order).
- **`ui.nav.hide`**: links left out of the sidebar. Presentation only: the page still opens.
- **`home.links`**: up to eight links under Home's greeting, each `{ label, to, icon? }`, to a
  path in the CRM (docs/configuration.md#home).

A page that isn't in `ui.pages`, a name that is no link and a link named twice are refused when
the config is checked.

**What existing apps do.** Nothing: without these keys the sidebar and Home are as before.
`SidebarEntries` (internal, in `ui/slots`) is replaced by the `useSidebarEntries` hook; nothing
documented used it. No table changes.
