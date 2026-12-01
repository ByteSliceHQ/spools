---
'@swirls/spools': minor
---

The Team page can set roles that are kept at the sign-in provider.

- **Clerk public metadata.** With `clerk({ roles: 'metadata' })` an admin ticks a role
  on the Team page and the CRM writes it to that person's public metadata through
  Clerk's Backend API. What else their metadata holds is kept, roles that are not this
  CRM's included, and a lone `role` is folded into the `roles` list. The change shows on
  their next page. The person must have signed in once: until then the page says there
  is no account to write to.
- **A source says whether it can be written.** `Roles` gains an optional
  `set(user, roles, by)`. The CRM's own table has it, and so does Clerk's metadata.
  A role in a Clerk organization and an app's own resolver do not, and the Team page
  only shows those, as before.
- Still only for the people `access.admins` names, and only roles the config has: the
  server checks both before anything is written.
