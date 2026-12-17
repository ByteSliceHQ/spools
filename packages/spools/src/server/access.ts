import { Effect } from 'effect'

import {
  accessOfPerson,
  CurrentObjectAccess,
  CurrentStaff,
  mustEdit,
  withObjectAccess,
} from './object-access'
import { getRecord } from './records'
import { rolesOf } from './roles'
import { ReadOnlyCaller, SystemWork } from './runtime/access'
import { NotFound, Unauthorized } from './runtime/errors'
import { mustWrite } from './scopes'
import { spoolConfig } from './spool'

export const actor = Effect.gen(function* () {
  const user = yield* CurrentStaff

  if (!user || (yield* SystemWork)) {
    return yield* new Unauthorized({ reason: 'signed-out' })
  }

  return user
})

export const requireAnyRole = Effect.fn('access.requireAnyRole')(function* (
  allowed: readonly string[],
) {
  const user = yield* actor
  const roles = yield* rolesOf(user, { fresh: true })

  if (!allowed.some((role) => roles.includes(role))) {
    return yield* new Unauthorized({ reason: 'not-allowed' })
  }

  return { user, roles }
})

type Parent = { objectKey: string; id: string; action: 'read' | 'edit' }

export const requireAccessible = Effect.fn('access.requireAccessible')(function* ({
  objectKey,
  id,
  action,
}: Parent) {
  const user = yield* actor

  if (!Object.hasOwn(spoolConfig().objects, objectKey)) {
    return yield* new NotFound({ what: 'Record' })
  }

  // A provider role may have been revoked since the boundary cached it.
  // Retain the request's restrictions too, including on related records.
  const current = yield* CurrentObjectAccess
  const fresh = yield* accessOfPerson(user, { fresh: true })

  const restricted = withObjectAccess({
    hidden: [...(current?.hidden ?? []), ...(fresh?.hidden ?? [])],
    readOnly: [...(current?.readOnly ?? []), ...(fresh?.readOnly ?? [])],
  })

  const record = yield* restricted(getRecord(objectKey, id))

  if (!record) {
    return yield* new NotFound({ what: 'Record' })
  }

  if (action !== 'read') {
    if (action !== 'edit' || (yield* ReadOnlyCaller)) {
      return yield* new Unauthorized({ reason: 'not-allowed' })
    }

    yield* restricted(mustEdit(objectKey))
    yield* mustWrite(objectKey, record)
  }

  return record
})

/** Look up a module row only after authorizing its parent. Verify the stored foreign key too. */
export const requireChild = Effect.fn('access.requireChild')(function* <A, E, R>(
  parent: Parent,
  find: (parentId: string) => Effect.Effect<A | null, E, R>,
  parentOf: (child: A) => string,
) {
  const record = yield* requireAccessible(parent)
  const child = yield* find(record.id)

  if (!child || parentOf(child) !== record.id) {
    return yield* new NotFound({ what: 'Record' })
  }

  return child
})
