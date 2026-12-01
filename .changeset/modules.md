---
'@swirls/spools': minor
---

Modules: feature sets that plug into a Spool. A module is a package (or a folder) built with
the framework's public APIs that brings objects, fields on objects others own, roles, guides,
automations, hooks, handlers, run targets, integrations, private tables, its own settings in
`crm.config.json`, panels and sidebar links, and pages and endpoints. See docs/modules.md and
the worked example in `examples/modules/approvals`.

- **`modules` in `defineSpool`.** List them in order: their hooks run in that order, then the
  app's. `before*` hooks chain (each sees what the last returned; a throw refuses the change
  and stops the rest); every `after*` hook runs, and the first failure is reported as before.
- **Nothing is defined twice.** An object, a field or action of one object, a role, a guide,
  a handler, a run-target kind, an integration, a network, a table or a route that two of
  them define is refused when the Spool is defined and by `spools gen`, naming both. The app
  replaces a module's part only where `overrides` in `defineSpool` says so
  (`'objects.<key>'`, `'handlers.<name>'`, ...).
- **`@swirls/spools/module`**: `defineModule`, `defineModuleSettings` (`modules.<name>` in
  `crm.config.json`, checked by the module's Zod schema and written into
  `crm.config.schema.json`) and `moduleTable` (a private table named after its module).
  `moduleTables` in `@swirls/spools/extensions` reads and writes them through the store.
- **Slots** (`@swirls/spools/ui/slots`): panels on record pages and Home and links in the
  sidebar, filled from `src/spool.ui.ts` with `defineSpoolUi`, and shown by
  `SpoolUiProvider`. Roles that hide an object hide the entries that name it.
- **`spools gen`** now builds the schema from the config with the modules' parts in it, and
  warns about route files a module expects that are missing. **`spools modules`** lists
  what each module adds and the route files it needs, and exits 1 until they are there.

What an existing Spool changes: nothing, unless it uses a module. A Spool with no `modules`
behaves and generates exactly as before; a `modules` key in `crm.config.json` without the
module listed is now refused rather than ignored. To show modules' panels and links, add
`export const ui = defineSpoolUi({ modules: [...] })` to `src/spool.ui.ts` and wrap the
document in `src/routes/__root.tsx` with `<SpoolUiProvider ui={ui}>` (a new Spool has both).
A module's pages and endpoints each need a route file: `spools modules` prints them.
