import { Effect } from 'effect'

import * as roles from '../roles'
import { Users } from '../users'
import { nothing, staff } from './define'

/**
 * The Team page: who holds which role. Both operations are refused for anyone
 * `access.admins` doesn't name, here on the server, whatever a page shows.
 * Each is defined once here (operations/define.ts) and reached by the
 * interface's server functions (src/server/roles.functions.ts), the HTTP API
 * and the server's own code alike.
 */

/** Everyone who has signed in or been given a role, with their roles. */
export const team = staff('roles.list', {
  kind: 'read',
  summary: 'Everyone who has signed in or been given a role, with the roles they hold.',
  input: nothing,
  run: ({ user }) =>
    Effect.gen(function* () {
      return yield* roles.listTeam(user, yield* (yield* Users).team)
    }),
})

/** Give someone exactly these roles. */
export const setRoles = staff('roles.assign', {
  kind: 'write',
  summary: 'Give a teammate exactly these roles, replacing the ones they held.',
  input: roles.setInput,
  run: ({ data, user }) =>
    Effect.gen(function* () {
      return yield* roles.setRoles(user, data, yield* (yield* Users).team)
    }),
})
