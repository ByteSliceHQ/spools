import { Context, Effect } from 'effect'

import { objectAccess, usesObjectAccess } from '../core/roles'
import { rolesOf } from './roles'
import { CurrentObjectAccess, type ObjectAccess } from './runtime/access'
import { Invalid, NotFound } from './runtime/errors'
import { spoolConfig, getObject } from './spool'
import { isNull, not, oneOf, or, type Predicate } from './store/query'
import type { StaffUser } from './users'

/**
 * Role access (`access` on a role in spool.config.json, docs/roles.md#access):
 * which objects the program running may reach, enforced where records are
 * read and written (src/server/records.ts and the modules that read records
 * some other way: search, views, workspace, files, actions).
 *
 * - An object someone may not see is not there for them: its records are "not
 *   found" (never "forbidden"), a relation to one carries no title, and lists,
 *   search, reports and the timeline leave its records out.
 * - An object someone may only read refuses their changes, in words.
 *
 * It is set at the boundary for a signed-in person (`asPerson`), from the
 * roles they hold, and for the tool API from `assistant.deny`, since a tool
 * call can't say which person it is for. It is carried into the app's own
 * code (a route, a handler, a hook) as scopes are (runtime/access.ts), so what
 * that code reads through `@swirls/spools/extensions` keeps to it. Null (the
 * default) keeps nothing: the server's own work, a cron route, a script, and
 * code inside `asSystem`. It is
 * independent of record scopes (scopes.ts): both apply, so the stricter wins.
 */

// What a person may not do, and the reference that carries it, live with the rest of what a
// program runs for (runtime/access.ts), so the app's own code is handed it too.
export { CurrentObjectAccess }
export type { ObjectAccess }

/** Runs a program with this access. */
export const withObjectAccess =
  (access: ObjectAccess | null) =>
  <A, E, R>(program: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(program, CurrentObjectAccess, access)

/** Runs a program with nothing kept from it: the server's own work done on someone's behalf (automations). */
export const unrestricted = withObjectAccess(null)

/** What a person may reach, from the roles they hold. Null when the config keeps nothing from anyone. */
export const accessOfPerson = Effect.fn('objectAccess.accessOfPerson')(function* (
  user: Pick<StaffUser, 'id' | 'email'>,
  options: { fresh?: boolean } = {},
) {
  const cfg = spoolConfig()

  if (!usesObjectAccess(cfg)) {
    return null
  }

  return objectAccess(cfg, yield* rolesOf(user, options), Object.keys(cfg.objects))
})

export const CurrentStaff = Context.Reference<Pick<StaffUser, 'id' | 'email'> | null>(
  'spools/staff',
  { defaultValue: () => null },
)

/**
 * Runs a program as a person, with what their roles let them reach. The
 * boundary does this for every signed-in request (`staffHandler`, `apiRoute`).
 * In a Spool whose config gives no role `access` (and no `access.default`)
 * nobody is asked anything.
 */
export const asPerson =
  (user: Pick<StaffUser, 'id' | 'email'>) =>
  <A, E, R>(program: Effect.Effect<A, E, R>) =>
    Effect.flatMap(accessOfPerson(user), (access) =>
      withObjectAccess(access)(Effect.provideService(program, CurrentStaff, user)),
    )

/**
 * What the tool API may reach: everything but the objects `assistant.deny`
 * names. A call to it says which deployment it is from, not which person, so
 * no role can narrow it.
 */
export const toolAccess = (): ObjectAccess | null => {
  const deny = spoolConfig().assistant?.deny ?? []
  return deny.length === 0 ? null : { hidden: deny, readOnly: [] }
}

/** Whether the program running may see this object's records. */
export const canSee = (objectKey: string) =>
  Effect.map(CurrentObjectAccess, (access) => !access?.hidden.includes(objectKey))

/** The objects the program running may see, of these: for lists that span every object. */
export const seen = Effect.map(
  CurrentObjectAccess,
  (access) => (objectKey: string | null | undefined) =>
    objectKey === null || objectKey === undefined || !access?.hidden.includes(objectKey),
)

/** The objects kept from the program running: for conditions that leave their rows out. */
export const hiddenObjects = Effect.map(CurrentObjectAccess, (access) => access?.hidden ?? [])

/** Fails with `NotFound` when this object's records are kept from the program running. */
export const mustSee = Effect.fn('objectAccess.mustSee')(function* (objectKey: string) {
  const access = yield* CurrentObjectAccess

  if (access?.hidden.includes(objectKey)) {
    return yield* new NotFound({ what: 'Record' })
  }

  return undefined
})

/** What staff are told when they change something of an object they may only read. */
export const readOnlyMessage = (objectKey: string): string =>
  `You can look at ${getObject(objectKey).labelPlural.toLowerCase()} but not change them.`

/** Whether the program running may change this object's records (and what hangs off them). */
export const canEdit = (objectKey: string) =>
  Effect.map(
    CurrentObjectAccess,
    (access) => !access?.hidden.includes(objectKey) && !access?.readOnly.includes(objectKey),
  )

/**
 * Fails when the program running may not change this object's records:
 * `NotFound` when they are kept from it, `Invalid` saying so when it may only
 * read them.
 */
export const mustEdit = Effect.fn('objectAccess.mustEdit')(function* (objectKey: string) {
  const access = yield* CurrentObjectAccess

  if (access?.hidden.includes(objectKey)) {
    return yield* new NotFound({ what: 'Record' })
  }

  if (access?.readOnly.includes(objectKey)) {
    return yield* new Invalid({ message: readOnlyMessage(objectKey) })
  }

  return undefined
})

/**
 * Whether the program running may change no object's records at all: every
 * object is read-only to it or kept from it (a role with `readOnly: true`).
 * Someone who may change no record changes nothing that is the whole
 * business's either (the shared file library, views everyone shares,
 * Marketing, the team's connections), as record scopes treat a read-only
 * person (`changesNothing` in scopes.ts asks this too). False when nothing is
 * kept.
 */
export const editsNothing = Effect.map(CurrentObjectAccess, (access) => {
  if (!access) {
    return false
  }

  const objects = Object.keys(spoolConfig().objects)

  return (
    objects.length > 0 &&
    objects.every((key) => access.hidden.includes(key) || access.readOnly.includes(key))
  )
})

/**
 * A condition that leaves out the rows of a system table (notes, tasks, the
 * timeline) that hang off a record kept from the program running, by the
 * column that names the record's object. Undefined when nothing is kept.
 */
export const outsideHidden = (column = 'objectKey') =>
  Effect.map(hiddenObjects, (hidden): Predicate | undefined =>
    hidden.length === 0 ? undefined : or(isNull(column), not(oneOf(column, hidden))),
  )
