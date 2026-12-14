---
'@swirls/spools': patch
---

`bun run check` refuses an endpoint of your own that nothing checks, in a headless Spool.

A handler under `routes` in `headlessServer` that no route adapter made was refused only when the server started, so `bun run check` passed and a coding agent could report the work done. The `spools/route-adapters` lint rule now reads those routes, and a new Spool's `.oxlintrc.json` turns it on.

- The rule checks the handlers written out in `routes`, a `const` of them in the same file, and any object whose names are all HTTP methods (`export const stock = { GET: ... }`), which is how a route's handlers are written in a module of the app's own. Handlers a function builds are past what lint can follow, and are still caught when the server starts.
- `handlers` counts as a route's only under `server` (`createFileRoute(...)({ server: { handlers } })`). The action handlers in `defineExtensions` and in a module are no longer mistaken for a route's, so the rule can be on for a whole app.
- The first `spools init` puts the business's name where the starter's own emails said the starter's ("Thanks for your interest in Acme"). A later run that renames the Spool leaves the emails as they are.
- A new Spool's `AGENTS.md` says who may give roles (`access.admins`) and that nothing is kept from code behind `publicRoute`.

What existing apps do. To have the check, add `"spools/route-adapters": "error"` to `rules` in `.oxlintrc.json`. An app that already had the rule on may see one new report: an object whose names are all HTTP methods, with a handler no adapter made.
