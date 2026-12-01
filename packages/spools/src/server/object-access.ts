import { Context, Effect } from 'effect'

import { objectAccess, usesObjectAccess } from '../crm/roles'
import { rolesOf } from './roles'
import { Invalid, NotFound } from './runtime/errors'
import { crmConfig, getObject } from './spool'
import { isNull, not, oneOf, or, type Predicate } from './store/query'
import type { CrmUser } from './users'

/**
 * Role access (`access` on a role in crm.config.json, docs/roles.md#access):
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
 * call can't say which person it is for. Null (the default) keeps nothing:
 * the server's own work, a cron route, a script, an app's hook. It is
 * independent of record scopes (scopes.ts): both apply, so the stricter wins.
 */

/**
 * What a person may not do, object by object: the objects they never reach
 * (`hidden`: their records are "not found") and the ones they only read
 * (src/crm/roles.ts `objectAccess`). Null when nothing is kept from them.
 */
export type ObjectAccess = {
  readonly hidden: readonly string[]
  readonly readOnly: readonly string[]
}

/** What the program running may not reach, object by object. Null: nothing is kept from it. */
export const CurrentObjectAccess = Context.Reference<ObjectAccess | null>('spools/object-access', {
  defaultValue: () => null,
})

/** Runs a program with this access. */
export const withObjectAccess =
  (access: ObjectAccess | null) =>
  <A, E, R>(program: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(program, CurrentObjectAccess, access)

/** Runs a program with nothing kept from it: the server's own work done on someone's behalf (automations). */
export const unrestricted = withObjectAccess(null)

/** What a person may reach, from the roles they hold. Null when the config keeps nothing from anyone. */
export const accessOfPerson = Effect.fn('objectAccess.accessOfPerson')(function* (
  user: Pick<CrmUser, 'id' | 'email'>,
) {
  const cfg = crmConfig()

  if (!usesObjectAccess(cfg)) {
    return null
  }

  return objectAccess(cfg, yield* rolesOf(user), Object.keys(cfg.objects))
})

/**
 * Runs a program as a person, with what their roles let them reach. The
 * boundary does this for every signed-in request (`crmHandler`, `apiRoute`).
 * In a Spool whose config gives no role `access` (and no `access.default`)
 * nobody is asked anything.
 */
export const asPerson =
  (user: Pick<CrmUser, 'id' | 'email'>) =>
  <A, E, R>(program: Effect.Effect<A, E, R>) =>
    Effect.flatMap(accessOfPerson(user), (access) => withObjectAccess(access)(program))

/**
 * What the tool API may reach: everything but the objects `assistant.deny`
 * names. A call to it says which deployment it is from, not which person, so
 * no role can narrow it.
 */
export const toolAccess = (): ObjectAccess | null => {
  const deny = crmConfig().assistant?.deny ?? []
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
    return yield* new Invalid({
      message: `You can look at ${getObject(objectKey).labelPlural.toLowerCase()} but not change them.`,
    })
  }

  return undefined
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
