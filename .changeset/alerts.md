---
'@swirls/spools': minor
---

Alerts: one place the CRM tells whoever is using it what is happening.

The CRM's shell now draws alerts over the bottom of the page. The CRM raises them itself when a field changed in place or a `Stages` step is refused by the server, and when a record action runs for a while, ends, or fails.

Yours to use:

- `@Alert(text, tone?)` in a layout's `Action`: `Button("Mark won", Action([@Run(win), @Refresh(), @Alert("Marked won", "success")]))`.
- `useAlerts()` from `@swirls/spools/ui/alerts` in a layout component, a module's panel or a page of your own: `show`, `change`, `dismiss`, and `during(promise, { doing, done, failed })`, which says work is going on if it takes a while and how it ended.
- `onAlert` in `defineSpoolUi`, called with every alert as it is raised, the CRM's own included.

See docs/alerts.md.

What existing apps do. Nothing, unless a test of yours reads a record action's result or a refused `Stages` step where it used to be drawn: the action's message was a line under the buttons (a strip under the top bar on the classic record page) and the refusal a line under the steps. Both are alerts now, inside `[data-alerts]`.
