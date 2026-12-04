import { createServerFn } from '@tanstack/react-start'

import * as roles from './operations/roles'
import { crmHandler } from './runtime/boundary'

/**
 * The interface's way in to the Team page: who holds which role. What each
 * does is an operation (src/server/operations/roles.ts), shared with the HTTP
 * API; here it is only bound to TanStack Start.
 */

/** Everyone who has signed in or been given a role, with their roles. */
export const teamFn = createServerFn({ method: 'GET' }).handler(
  crmHandler(roles.team.name, roles.team.run),
)

/** Give someone exactly these roles. */
export const setRolesFn = createServerFn({ method: 'POST' })
  .validator(roles.setRoles.input)
  .handler(crmHandler(roles.setRoles.name, roles.setRoles.run))
