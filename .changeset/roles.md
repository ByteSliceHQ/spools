---
'@swirls/spools': minor
---

Roles: what someone does in the business decides what Home and the sidebar show them.

- **`roles` in `crm.config.json`.** Each role has a `label`, the objects its sidebar
  leaves out (`hide`), and its Home: whether the New button is there (`home.create`), and
  its part of the pipeline (`home.pipeline`): which owner fields make a record theirs, the
  whole team's (`team`), or none (`false`). A role changes what is shown, never what can
  be reached: for that, use record scopes.
- **Several roles.** Someone can hold more than one and gets what any of them is given:
  the records of each, and a sidebar that leaves out only what all of them hide. Someone
  with no role sees what everyone saw before.
- **The Team page** (`/team`), for the people `access.admins` names: everyone who has
  signed in, with a box for each role. Roles are kept by email, so someone can be given
  theirs before they first sign in. The server refuses both of the page's calls for
  anyone who is not an admin.
- **Where roles come from is yours to choose.** The CRM keeps them itself by default (the
  Team page). An auth adapter can say instead: `clerk({ roles: 'metadata' })` reads a
  user's public metadata (`roles`, or `role`), and `clerk({ roles: { organization:
  'org_...' } })` their role in one named organization. Or your own code can, with `roles`
  in `src/app/extensions.ts`. Your code wins over the adapter, and the adapter over the
  CRM. With roles kept elsewhere the Team page shows them and changes nothing.
- **To add roles to a Spool made before this:** add `roles` and `access.admins` to the
  config, and the route file `src/routes/_crm/team.tsx`:

  ```ts
  import { createFileRoute } from '@tanstack/react-router'

  import { teamPage } from '@swirls/spools/pages/team'

  export const Route = createFileRoute('/_crm/team')(teamPage)
  ```

- **The tables change.** One new table, `team_roles` (email, role, who set it). Run
  `bun run crm:gen`, then `bun run db:push` or plan a migration. Every Spool gets the
  table, with or without roles.
- "team" can no longer be an object's key: it is the page's address.

See docs/roles.md.
