import { createContext, useContext } from 'react'
import { z } from 'zod'

import type { ObjectAccess } from '../roles'
import { fieldEditable, type RuledObject } from '../rules'
import { scopeColumnOf, type ScopedObjects, type ScopeSession, writeReach } from '../scopes'
import type { RecordData } from './fields'

/**
 * What the signed-in person may change, for showing and hiding the controls
 * that change things. The rules are `writeReach` in src/crm/scopes.ts; this
 * reads them for what a page holds. It is a convenience: the server refuses
 * what can't be done, whatever is shown.
 */
export type PageReach = {
  /** Whether anything at all can be changed: adding a record, a task or note on no record, a shared folder. */
  readonly any: boolean
  /**
   * Whether this record can be changed or deleted, and things hung on it
   * (tasks, notes, logged calls, emails, sequences). A shared object's record
   * is anyone's who changes anything; so is one the page doesn't hold yet.
   */
  readonly record: (objectKey: string, record: RecordData | null | undefined) => boolean
  /** Whether a task or note can be changed, by the scope it carries. */
  readonly hanging: (scope: string | null | undefined) => boolean
  /**
   * Whether a field of this record is offered for editing at all: not one a
   * record rule keeps from people (readonly, immutable once made, a lock, an
   * append-only object: src/crm/rules.ts). Undefined `record` is one being made.
   */
  readonly field: (objectKey: string, fieldKey: string, record: RecordData | undefined) => boolean
}

/** A record's scope as the page holds it: text, or nothing. Anything else is a scope the page wasn't given. */
const heldScope = z.string().nullable()

/**
 * What this person may change, from the session's scopes, the config's scoped
 * objects and what their roles keep from them (`access`, docs/roles.md#access):
 * an object they may only read, or not see, has no record they can change.
 */
export function pageReach(
  session: Pick<ScopeSession, 'canWrite' | 'writes'> | null | undefined,
  config: ScopedObjects,
  access: ObjectAccess | null = null,
  /** The config's objects, for their record rules. Without them no field is kept from anyone. */
  objects: Readonly<Record<string, RuledObject>> = {},
): PageReach {
  const reach = writeReach(session)
  const keys = Object.keys(objects)

  // A role that may change no object's records (`readOnly: true`) changes nothing of the
  // business's either: no task or note on no record, no shared folder, no Marketing.
  const editsNothing =
    access !== null &&
    keys.length > 0 &&
    keys.every((key) => access.hidden.includes(key) || access.readOnly.includes(key))

  return {
    field: (objectKey, fieldKey, record) => {
      const obj = Object.hasOwn(objects, objectKey) ? objects[objectKey] : undefined
      return obj === undefined || fieldEditable(obj, fieldKey, record)
    },
    any: reach.any && !editsNothing,
    record: (objectKey, record) => {
      if (access && (access.hidden.includes(objectKey) || access.readOnly.includes(objectKey))) {
        return false
      }

      const column = scopeColumnOf(config, objectKey)

      if (column === undefined || !record) {
        return reach.any
      }

      return reach.scoped(heldScope.safeParse(record[column]).data)
    },
    hanging: (scope) => !editsNothing && reach.hanging(scope),
  }
}

/** The layout provides it from the session. Without it, and in a Spool without record scopes, every control is shown. */
export const WriteReachContext = createContext<PageReach>(pageReach(null, { objects: {} }))

export const useWriteReach = (): PageReach => useContext(WriteReachContext)
