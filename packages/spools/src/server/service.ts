import { Clock, Effect } from 'effect'

import type { Actor, Hooks } from '../crm/extensions'
import { fieldLabel } from '../crm/naming'
import { portalColumns } from '../crm/portals'
import { deniedBeside } from '../crm/roles'
import { isUntrustedField } from '../crm/rules'
import { fireAutomations } from './actions'
import {
  memberReaches,
  mustPortalDelete,
  mustReachRelated,
  mustPortalWrite,
  ownRow,
  portalActor,
  projectRecord,
} from './portal-access'
import { auditTrail, clashOr, readonlyRefusal } from './record-rules'
import type { CrmRecord, CrmValue, RecordInput } from './records'
import * as records from './records'
import { CurrentPortal } from './runtime/access'
import { fromHook } from './runtime/errors'
import { automationsAsServer, mustBeScope, mustWrite, portalBookkeeping } from './scopes'
import { crmConfig, getObject, objectTable, spool } from './spool'
import { startsWith } from './store/query'
import { Store } from './store/store'
import { Activity } from './store/tables'

/**
 * Record changes with everything that goes with them: extension hooks, the
 * activity timeline and config automations. The CRM UI and the assistant's tool
 * API both write through here, so behaviour is identical whoever makes the
 * change. (`records.ts` is the raw data layer underneath.)
 *
 * A change happens in three steps:
 *
 * 1. The app's `before` hook, which may rewrite the change or refuse it.
 * 2. The change and its lines on the timeline, as one transaction: all of it is
 *    kept, or none. A change to a record holds that record meanwhile, so two
 *    changes to one record happen one after the other.
 * 3. The app's `after` hook and the config's automations, once the change is
 *    kept. They are not part of the transaction: a hook reaches the store on
 *    another connection, which would not see the change yet. If a hook fails
 *    here the change stays, and staff are told it was saved and what failed.
 *
 * For a portal member (docs/portals.md) the fields a change sets are checked
 * against their portal first, before any hook; the change is theirs on the
 * timeline, whatever actor the caller named; the record read back, the
 * timeline and the automations are the server's own bookkeeping
 * (`portalBookkeeping`), and what is handed back is cut to what they read.
 */

const hooks = (): Hooks => spool().extensions.hooks ?? {}

/** The name shown on the timeline for whoever made a change. */
export const actorLabel = (actor: Actor) => actor?.name ?? actor?.email ?? 'Website'

type Change = { field: string; summary: string }

/**
 * Whether a line on this object's timeline must not name a record of `to`. In
 * a Spool with record scopes a shared object's timeline is read by everyone,
 * and a scoped record's title only by those who hold its scope: so the line
 * says that the field changed, or how many records it gained and lost, and
 * not which.
 */
const namesOutOfScope = (objectKey: string, to: string): boolean =>
  crmConfig().scopes !== undefined &&
  objectTable(objectKey).scope === undefined &&
  objectTable(to).scope !== undefined

/**
 * Whether a line on this object's timeline must not name a record of `to`:
 * someone who reads the record may hold no scope of `to`'s record
 * (`namesOutOfScope`), or a role, the no-role default or the assistant may
 * be kept from `to` while reading this object (`deniedBeside`, docs/roles.md#access).
 * The line then says the field changed, or how many records it gained and
 * lost, and never which.
 */
const namesHidden = (objectKey: string, to: string): boolean =>
  namesOutOfScope(objectKey, to) || deniedBeside(crmConfig(), objectKey, to)

/** Whether an object's records are titled by words someone outside the team wrote. */
const titleUntrusted = (objectKey: string): boolean =>
  isUntrustedField(getObject(objectKey), getObject(objectKey).titleField)

/**
 * What an update changed, one sentence fragment per field ("changed Stage to Won").
 * Values of encrypted and long-text fields are left out: the timeline is not
 * encrypted, and long text is noise.
 */
function describeChanges(
  objectKey: string,
  previous: CrmRecord,
  next: CrmRecord,
  links: readonly records.LinksChanged[],
): Change[] {
  const obj = getObject(objectKey)
  const changes: Change[] = []

  for (const [key, field] of Object.entries(obj.fields)) {
    // What a relations field holds is not a value to compare: its changes are told apart below.
    if (field.type === 'relations') {
      continue
    }

    const column = field.type === 'relation' ? `${key}Id` : key
    const before = previous[column] ?? null
    const after = next[column] ?? null

    if (records.valueText(before) === records.valueText(after)) {
      continue
    }

    const label = fieldLabel(key, field)

    const show = (value: CrmValue): string => {
      if (field.type === 'select') {
        return field.options.find((o) => o.value === value)?.label ?? records.valueText(value)
      }

      if (field.type === 'relation') {
        // The related record's title, when the row brought the record back with it.
        const title = records.relatedField(next[key], getObject(field.to).titleField)
        return records.valueText(title ?? value)
      }

      if (field.type === 'boolean') {
        return value ? 'yes' : 'no'
      }

      if (value instanceof Date) {
        return value.toISOString().slice(0, 16).replace('T', ' ')
      }

      return records.valueText(value)
    }

    // Words someone outside the team wrote (`untrusted`) are not repeated where they would reach
    // the assistant unmarked: the line says the field changed. So is a related record's title
    // when that is such words.
    const hideValue =
      field.encrypted ||
      field.type === 'longtext' ||
      field.type === 'user' ||
      isUntrustedField(obj, key) ||
      (field.type === 'relation' && (namesHidden(objectKey, field.to) || titleUntrusted(field.to)))

    const cleared = after === null || after === ''

    changes.push({
      field: key,
      summary: cleared
        ? `cleared ${label}`
        : hideValue
          ? `updated ${label}`
          : `changed ${label} to ${show(after)}`,
    })
  }

  // A relations field: the records it gained, then the ones it lost ("added Tags: VIP, Partner").
  for (const { field, added, removed } of links) {
    const def = obj.fields[field]
    const label = fieldLabel(field, def)

    // On a timeline everyone reads, records only some may see are counted, not named.
    const counted =
      def?.type === 'relations' && (namesHidden(objectKey, def.to) || titleUntrusted(def.to))

    const said = (options: readonly records.TitleOption[]) =>
      counted ? String(options.length) : titleList(options)

    if (added.length > 0) {
      changes.push({ field, summary: `added ${label}: ${said(added)}` })
    }

    if (removed.length > 0) {
      changes.push({ field, summary: `removed ${label}: ${said(removed)}` })
    }
  }

  return changes
}

/**
 * Lines written before a relation's target was kept from someone who reads
 * the timeline (a role's `deny`, `access.default`, `assistant.deny`, or record
 * scopes) may name its records: "changed Client to Ada Ltd", "added Tags: VIP".
 * This rewrites each such line as it would be written now ("updated Client",
 * "added Tags"), across every record, and says how many lines it changed. Run
 * as the system (`spools timeline redact`), after changing who is denied what.
 *
 * A line is found by the field it is about: by its key, which change lines
 * carry from this version on, and for older lines by the field's label as it
 * is now. What it can't fix: an older line written under a label the field no
 * longer has, and words that aren't a change line's (a note, an email, a line
 * your own code or an automation wrote that names the record).
 */
export const redactHiddenTitles = Effect.fn('service.redactHiddenTitles')(function* () {
  const store = yield* Store
  let changed = 0

  for (const [objectKey, obj] of Object.entries(crmConfig().objects)) {
    for (const [key, field] of Object.entries(obj.fields)) {
      if (
        (field.type !== 'relation' && field.type !== 'relations') ||
        !namesHidden(objectKey, field.to)
      ) {
        continue
      }

      const label = fieldLabel(key, field)

      // What a line said, by its field key and by the label, and what it says now.
      const rewrites: readonly (readonly [string, string, string])[] =
        field.type === 'relation'
          ? [['changed ', `changed ${label} to `, `updated ${label}`]]
          : [
              ['added ', `added ${label}: `, `added ${label}`],
              ['removed ', `removed ${label}: `, `removed ${label}`],
            ]

      for (const [verb, said, now] of rewrites) {
        changed += yield* store.update(
          Activity,
          { where: { objectKey, kind: 'change', field: key }, filter: startsWith('summary', verb) },
          { summary: now },
        )

        changed += yield* store.update(
          Activity,
          {
            where: { objectKey, kind: 'change', field: null },
            filter: startsWith('summary', said),
          },
          { summary: now },
        )
      }
    }
  }

  return changed
})

/** How many titles a line on the timeline names before it counts the rest. */
const TITLES_NAMED = 5

const titleList = (options: readonly records.TitleOption[]): string => {
  const named = options.slice(0, TITLES_NAMED).map((o) => o.title || 'Untitled')
  const rest = options.length - named.length
  return rest > 0 ? `${named.join(', ')} and ${rest} more` : named.join(', ')
}

export const createRecord = Effect.fn('service.createRecord')(function* (
  objectKey: string,
  sent: RecordInput,
  named: Actor,
  options: { summary?: string; automations?: boolean } = {},
) {
  const member = yield* CurrentPortal
  // A portal member's change is theirs, whoever the caller named.
  const actor = member ? portalActor(member) : named

  // Before the app's hook: it runs only for a change that can go ahead. A member's record is made
  // in their reach (`rows`): the field that says it is theirs is set here, for the hook to see.
  yield* mustPortalWrite(objectKey, sent, 'create')
  const values = yield* ownRow(objectKey, sent)
  yield* mustWrite(objectKey, undefined, values)

  // A `readonly` field is the server's own (src/crm/rules.ts): whoever a change is put down to
  // can't set one. Code writing as nobody (`actor: null`) is the server, and so is the app's hook,
  // whose values are checked after this.
  const refused = actor === null ? null : readonlyRefusal(objectKey, values)

  if (refused) {
    return yield* refused
  }

  const next =
    (yield* fromHook('beforeCreate', () => hooks().beforeCreate?.({ objectKey, values, actor }))) ??
    values

  // After the hook, which may have said the scope itself.
  yield* portalBookkeeping(mustBeScope(objectKey, next))
  const store = yield* Store

  // The record and the line that says who made it: both, or neither.
  const record = yield* portalBookkeeping(
    store
      .transaction(
        Effect.gen(function* () {
          const made = yield* records.createRecord(objectKey, next, actor?.id ?? 'website')

          yield* records.addActivity({
            objectKey,
            recordId: made.id,
            kind: 'system',
            summary: options.summary ?? `created this ${getObject(objectKey).label.toLowerCase()}`,
            actor: actorLabel(actor),
            actorId: actor?.id ?? null,
          })

          return made
        }),
      )
      .pipe(
        // Two writes that raced past a uniqueness rule: the database kept one, and this one is told which rule.
        Effect.catchTag('DatabaseError', clashOr(objectKey, records.rowAfter(objectKey, next))),
      ),
  )

  yield* fromHook('afterCreate', () => hooks().afterCreate?.({ objectKey, record, actor }))

  // Bulk imports pass `automations: false` so one upload can't start hundreds of workflows.
  if (options.automations !== false) {
    yield* automationsAsServer(fireAutomations('created', { objectKey, record, actor }))
  }

  return member ? projectRecord(member, objectKey, record) : record
})

/** How many rows' problems an import reports. */
const IMPORT_ERRORS = 50

/**
 * Create records from parsed CSV rows. Each row is on its own: one the CRM
 * refuses (a value of the wrong kind, a relation to nothing) is reported with
 * its line in the file, and the rest are still created. Automations don't fire
 * for imports, so one upload can't start hundreds of workflows.
 */
export const importRecords = Effect.fn('service.importRecords')(function* (
  objectKey: string,
  rows: readonly Record<string, string>[],
  actor: Actor,
) {
  const errors: { row: number; message: string }[] = []
  let created = 0

  for (const [i, row] of rows.entries()) {
    const problem = yield* Effect.match(
      createRecord(objectKey, row, actor, {
        summary: 'imported this record from CSV',
        automations: false,
      }),
      { onFailure: (error) => error.message, onSuccess: () => null },
    )

    if (problem === null) {
      created++
    } else if (errors.length < IMPORT_ERRORS) {
      // Line 1 of the file is its header.
      errors.push({ row: i + 2, message: problem })
    }
  }

  return { created, failed: rows.length - created, errors }
})

export const updateRecord = Effect.fn('service.updateRecord')(function* (
  objectKey: string,
  id: string,
  values: RecordInput,
  named: Actor,
) {
  const member = yield* CurrentPortal
  const actor = member ? portalActor(member) : named

  // A portal member's fields are checked before the record is read for them, and a record out of
  // their reach (`rows`) is not there.
  yield* mustPortalWrite(objectKey, values, 'update')

  if (member && !(yield* memberReaches(member, objectKey, id, 'write'))) {
    return null
  }

  // And every relation they set leads to a record they reach.
  if (member) {
    yield* mustReachRelated(member, objectKey, values)
  }

  const before = yield* portalBookkeeping(records.getRecord(objectKey, id))

  if (!before) {
    return null
  }

  yield* mustWrite(objectKey, before, values)

  // As on create: a `readonly` field is the server's own. A value the record already holds is no
  // change, for someone who reads what it holds: a portal member is not let compare one they can't.
  const readable = member
    ? (portalColumns(crmConfig(), member.portal, objectKey)?.read ?? new Set<string>())
    : null

  const refused = actor === null ? null : readonlyRefusal(objectKey, values, before, readable)

  if (refused) {
    return yield* refused
  }

  const next =
    (yield* fromHook('beforeUpdate', () =>
      hooks().beforeUpdate?.({ objectKey, id, values, previous: before, actor }),
    )) ?? values

  yield* portalBookkeeping(mustBeScope(objectKey, next, before))
  const store = yield* Store

  const changed = yield* portalBookkeeping(
    store
      .transaction(
        Effect.gen(function* () {
          // Held until the change is kept. A value that depends on another field (a stage on its
          // pipeline) is then checked against what the record really holds, not what it held a moment ago.
          // The records its relations fields are about to link are held with it, all in one order.
          if (!(yield* records.holdRecord(objectKey, id, next))) {
            return null
          }

          // Held, and still the member's: it may have left their reach since it was read.
          if (member && !(yield* memberReaches(member, objectKey, id, 'write'))) {
            return null
          }

          const previous = yield* records.getRecord(objectKey, id)

          // A person's change to an audited field adds a line to its trail (src/crm/rules.ts), in the
          // same write. Checked values only: values that don't check are refused by the change itself.
          const checked = previous
            ? yield* Effect.option(records.parseInput(objectKey, next, true))
            : undefined

          const trail =
            previous && actor !== null && checked?._tag === 'Some'
              ? auditTrail(
                  objectKey,
                  previous,
                  checked.value,
                  actorLabel(actor),
                  new Date(yield* Clock.currentTimeMillis),
                )
              : {}

          const made =
            previous && (yield* records.changeRecord(objectKey, id, { ...next, ...trail }))

          if (!previous || !made) {
            return null
          }

          // Re-read so the result includes related records, like `previous` does.
          const record = yield* records.getRecord(objectKey, id)

          if (!record) {
            return null
          }

          for (const change of describeChanges(objectKey, previous, record, made.links)) {
            yield* records.addActivity({
              objectKey,
              recordId: id,
              kind: 'change',
              summary: change.summary,
              field: change.field,
              actor: actorLabel(actor),
              actorId: actor?.id ?? null,
            })
          }

          return { previous, record }
        }),
      )
      .pipe(
        Effect.catchTag(
          'DatabaseError',
          clashOr(objectKey, records.rowAfter(objectKey, next, id), id),
        ),
      ),
  )

  if (!changed) {
    return null
  }

  const { previous, record } = changed

  yield* fromHook('afterUpdate', () =>
    hooks().afterUpdate?.({ objectKey, record, previous, actor }),
  )

  yield* automationsAsServer(fireAutomations('updated', { objectKey, record, actor }, previous))
  return member ? projectRecord(member, objectKey, record) : record
})

export const deleteRecord = Effect.fn('service.deleteRecord')(function* (
  objectKey: string,
  id: string,
  named: Actor,
) {
  const member = yield* CurrentPortal
  // A portal member's delete is theirs, whoever the caller named.
  const actor = member ? portalActor(member) : named

  // A portal member deletes only what their portal says (`delete: true`), and only records in their
  // reach to write: one out of it is not there.
  if (member) {
    yield* mustPortalDelete(member, objectKey)

    if (!(yield* memberReaches(member, objectKey, id, 'write'))) {
      return false
    }
  }

  const record = yield* portalBookkeeping(records.getRecord(objectKey, id))

  if (!record) {
    return false
  }

  yield* mustWrite(objectKey, record)

  // The app's say, before anything is removed: a throw refuses the delete.
  yield* fromHook('beforeDelete', () => hooks().beforeDelete?.({ objectKey, record, actor }))
  const store = yield* Store

  // The record, its timeline and its folder's row go together. A member's is asked again once held.
  const deleted = yield* portalBookkeeping(
    store.transaction(records.deleteRecord(objectKey, id, member ? { member } : null)),
  )

  if (!deleted) {
    return false
  }

  yield* fromHook('afterDelete', () => hooks().afterDelete?.({ objectKey, record, actor }))
  yield* automationsAsServer(fireAutomations('deleted', { objectKey, record, actor }))
  return true
})
