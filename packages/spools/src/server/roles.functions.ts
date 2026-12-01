import { createServerFn } from '@tanstack/react-start'
import { Effect } from 'effect'

import * as roles from './roles'
import { crmHandler } from './runtime/boundary'
import { Users } from './users'

/**
 * The Team page: who holds which role. Both functions are refused for anyone
 * `access.admins` doesn't name, here on the server, whatever a page shows.
 */

/** Everyone who has signed in or been given a role, with their roles. */
export const teamFn = createServerFn({ method: 'GET' }).handler(
  crmHandler('roles.team', ({ user }) =>
    Effect.gen(function* () {
      return yield* roles.listTeam(user, yield* (yield* Users).team)
    }),
  ),
)

/** Give someone exactly these roles. */
export const setRolesFn = createServerFn({ method: 'POST' })
  .validator(roles.setInput)
  .handler(
    crmHandler('roles.set', ({ data, user }) =>
      Effect.gen(function* () {
        return yield* roles.setRoles(user, data, yield* (yield* Users).team)
      }),
    ),
  )
