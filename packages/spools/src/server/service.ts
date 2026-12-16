import { randomUUID } from 'node:crypto'

import { Clock, Effect, Exit, Predicate as Is } from 'effect'
import { z } from 'zod'

import type { Actor, Hooks } from '../core/extensions'
import { fieldLabel } from '../core/naming'
import { deniedBeside } from '../core/roles'
import { isUntrustedField } from '../core/rules'
import { fireAutomations } from './actions'
import { mustEdit } from './object-access'
import { auditTrail, clashOr, readonlyRefusal } from './record-rules'
import type { SpoolRecord, SpoolValue, RecordInput } from './records'
import * as records from './records'
import { Conflict, type DatabaseError, fromHook, Invalid } from './runtime/errors'
import { mustBeScope, mustWrite } from './scopes'
import { spoolConfig, getObject, objectTable, spool } from './spool'
import { startsWith } from './store/query'
import { Store } from './store/store'
import { Activity } from './store/tables'

/**
 * Record changes with everything that goes with them: extension hooks, the
 * activity timeline and config automations. The Spool UI and the assistant's tool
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
  spoolConfig().scopes !== undefined &&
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
  namesOutOfScope(objectKey, to) || deniedBeside(spoolConfig(), objectKey, to)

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
  previous: SpoolRecord,
  next: SpoolRecord,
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

    const show = (value: SpoolValue): string => {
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

  for (const [objectKey, obj] of Object.entries(spoolConfig().objects)) {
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

/**
 * A change that has passed its checks and the app's `before` hook, with what is
 * left of it: the rows it will hold, the write (for a transaction), how to say
 * a uniqueness rule the database kept, and what follows once it is kept. One
 * change runs these in turn (`createRecord`, `updateRecord`, `deleteRecord`);
 * several made together run every write in one transaction, then everything
 * that follows (`writeTogether`).
 */

/** Runs the checks and the `before` hook of a new record. */
const readyCreate = Effect.fn('service.readyCreate')(function* (
  objectKey: string,
  sent: RecordInput,
  actor: Actor,
  options: { summary?: string; automations?: boolean } = {},
  /** The id it is made with, when others written with it point at it (`writeTogether`). */
  id?: string,
) {
  // Before the app's hook: it runs only for a change that can go ahead, by role access
  // (records.ts asks again, for its direct callers) and by record scopes.
  const values = sent
  yield* mustEdit(objectKey)
  yield* mustWrite(objectKey, undefined, values)

  // A `readonly` field is the server's own (src/core/rules.ts): whoever a change is put down to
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
  yield* mustBeScope(objectKey, next)

  const after = (record: SpoolRecord) =>
    Effect.gen(function* () {
      yield* fromHook('afterCreate', () => hooks().afterCreate?.({ objectKey, record, actor }))

      // Bulk imports pass `automations: false` so one upload can't start hundreds of workflows.
      if (options.automations !== false) {
        yield* fireAutomations('created', { objectKey, record, actor })
      }
    })

  return {
    holds: records.heldBy({ create: objectKey, values: next }),
    // The record and the line that says who made it: both, or neither.
    write: Effect.gen(function* () {
      const made = yield* records.createRecord(objectKey, next, actor?.id ?? 'website', id)

      yield* records.addActivity({
        objectKey,
        recordId: made.id,
        kind: 'system',
        summary: options.summary ?? `created this ${getObject(objectKey).label.toLowerCase()}`,
        actor: actorLabel(actor),
        actorId: actor?.id ?? null,
      })

      return { result: made, after: after(made) }
    }),
    // Two writes that raced past a uniqueness rule: the database kept one, and this one is told which rule.
    clash: clashOr(objectKey, records.rowAfter(objectKey, next)),
  }
})

export const createRecord = Effect.fn('service.createRecord')(function* (
  objectKey: string,
  sent: RecordInput,
  actor: Actor,
  options: { summary?: string; automations?: boolean } = {},
) {
  const ready = yield* readyCreate(objectKey, sent, actor, options)
  const store = yield* Store

  const done = yield* store
    .transaction(ready.write)
    .pipe(Effect.catchTag('DatabaseError', ready.clash))

  yield* done.after
  return done.result
})

/** How many rows' problems an import reports. */
const IMPORT_ERRORS = 50

/**
 * Create records from parsed CSV rows. Each row is on its own: one the Spool
 * refuses (a value of the wrong kind, a relation to nothing) is reported with
 * its line in the file, and the rest are still created. Automations don't fire
 * for imports, so one upload can't start hundreds of workflows.
 */
export const importRecords = Effect.fn('service.importRecords')(function* (
  objectKey: string,
  rows: readonly Record<string, string>[],
  actor: Actor,
) {
  // Refused once, in words, rather than once for every row.
  yield* mustEdit(objectKey)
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

/** Stored scalar values that must still match when the update holds the record. */
export type Expected = Readonly<Record<string, string | number | boolean | null | Date>>
const instant = z.iso.datetime({ offset: true })

const comparable = (value: SpoolValue, kind: string) => {
  if (kind === 'timestamp') {
    if (value instanceof Date) {
      return value.getTime()
    }

    const parsed = instant.safeParse(value)

    if (parsed.success) {
      return Date.parse(parsed.data)
    }
  }

  if (kind === 'decimal' && Is.isString(value) && /^-?\d+(\.\d{1,2})?$/.test(value)) {
    return Number(value)
  }

  return value
}

const checkExpected = Effect.fn('service.checkExpected')(function* (
  objectKey: string,
  record: SpoolRecord,
  expected: Expected,
) {
  const columns = objectTable(objectKey).columns

  if (!expected || Array.isArray(expected) || !Object.keys(expected).length) {
    return yield* new Invalid({ message: 'Supply at least one expected field.' })
  }

  for (const [key, value] of Object.entries(expected)) {
    const column = Object.hasOwn(columns, key) ? columns[key] : undefined

    if (
      !column ||
      value === undefined ||
      (value !== null && Is.isObject(value) && !(value instanceof Date))
    ) {
      return yield* new Invalid({ message: 'Expected a stored scalar field and value for ' + key })
    }

    if (comparable(record[key], column.kind) !== comparable(value, column.kind)) {
      return yield* new Conflict({
        objectKey,
        rule: 'expected',
        message: 'This record changed. Refresh and check your edits.',
      })
    }
  }

  return undefined
})

/** Runs the checks and the `before` hook of a change. Null when there is no such record. */
const readyUpdate = Effect.fn('service.readyUpdate')(function* (
  objectKey: string,
  id: string,
  values: RecordInput,
  actor: Actor,
  expected?: Expected,
) {
  const before = yield* records.getRecord(objectKey, id)

  if (!before) {
    return null
  }

  // As on create: before the app's hook.
  yield* mustEdit(objectKey)
  yield* mustWrite(objectKey, before, values)

  // As on create: a `readonly` field is the server's own. A value the record already holds is no change.
  const refused = actor === null ? null : readonlyRefusal(objectKey, values, before)

  if (refused) {
    return yield* refused
  }

  const next =
    (yield* fromHook('beforeUpdate', () =>
      hooks().beforeUpdate?.({ objectKey, id, values, previous: before, actor }),
    )) ?? values

  yield* mustBeScope(objectKey, next, before)

  const after = (previous: SpoolRecord, record: SpoolRecord) =>
    Effect.gen(function* () {
      yield* fromHook('afterUpdate', () =>
        hooks().afterUpdate?.({ objectKey, record, previous, actor }),
      )

      yield* fireAutomations('updated', { objectKey, record, actor }, previous)
    })

  return {
    holds: records.heldBy({ change: objectKey, id, values: next }),
    /** Null when the record went meanwhile. */
    write: Effect.gen(function* () {
      // Held until the change is kept. A value that depends on another field (a stage on its
      // pipeline) is then checked against what the record really holds, not what it held a moment ago.
      // The records its relations fields are about to link are held with it, all in one order.
      if (!(yield* records.holdRecord(objectKey, id, next))) {
        return null
      }

      const previous = yield* records.getRecord(objectKey, id)

      if (previous && expected !== undefined) {
        yield* checkExpected(objectKey, previous, expected)
      }

      // A person's change to an audited field adds a line to its trail (src/core/rules.ts), in the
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
        previous &&
        (yield* records.changeRecord(objectKey, id, { ...next, ...trail }, previous.updatedAt))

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

      return { result: record, after: after(previous, record) }
    }),
    clash: clashOr(objectKey, records.rowAfter(objectKey, next, id), id),
  }
})

export const updateRecord = Effect.fn('service.updateRecord')(function* (
  objectKey: string,
  id: string,
  values: RecordInput,
  actor: Actor,
  expected?: Expected,
) {
  const ready = yield* readyUpdate(objectKey, id, values, actor, expected)

  if (!ready) {
    return null
  }

  const store = yield* Store

  const done = yield* store
    .transaction(ready.write)
    .pipe(Effect.catchTag('DatabaseError', ready.clash))

  if (!done) {
    return null
  }

  yield* done.after
  return done.result
})

/** Runs the checks and the `before` hook of a delete. Null when there is no such record. */
const readyDelete = Effect.fn('service.readyDelete')(function* (
  objectKey: string,
  id: string,
  actor: Actor,
) {
  const record = yield* records.getRecord(objectKey, id)

  if (!record) {
    return null
  }

  // As on create: before the app's hook.
  yield* mustEdit(objectKey)
  yield* mustWrite(objectKey, record)

  // The app's say, before anything is removed: a throw refuses the delete.
  yield* fromHook('beforeDelete', () => hooks().beforeDelete?.({ objectKey, record, actor }))

  const after = Effect.gen(function* () {
    yield* fromHook('afterDelete', () => hooks().afterDelete?.({ objectKey, record, actor }))
    yield* fireAutomations('deleted', { objectKey, record, actor })
  })

  return {
    holds: records.heldBy({ delete: objectKey, id }),
    /** The record, its timeline and its folder's row go together. Null when it was gone already. */
    write: records
      .deleteRecord(objectKey, id, actor ? { id: actor.id, name: actorLabel(actor) } : null)
      .pipe(Effect.map((deleted) => (deleted ? { result: null, after } : null))),
    clash: (error: DatabaseError) => Effect.fail(error),
  }
})

export const deleteRecord = Effect.fn('service.deleteRecord')(function* (
  objectKey: string,
  id: string,
  actor: Actor,
) {
  const ready = yield* readyDelete(objectKey, id, actor)

  if (!ready) {
    return false
  }

  const store = yield* Store
  const done = yield* store.transaction(ready.write)

  if (!done) {
    return false
  }

  yield* done.after
  return true
})

// ── A record by its key, and several writes as one ──────────────────────────

/**
 * The record that holds these values of the fields `by`, or null. The fields
 * must be those of one of the object's `unique` rules (src/core/rules.ts) that
 * holds for every record (no `where`): that rule is what says there is one
 * such record at most, and what keeps two callers who both found none from
 * each making one. Looked for as whoever asks: a record out of their reach is
 * not found, and the write that follows is refused by the rule, in its words.
 */
const keyed = Effect.fn('service.keyed')(function* (
  objectKey: string,
  by: readonly string[],
  values: RecordInput,
) {
  const obj = getObject(objectKey)
  const wanted = [...by].toSorted().join('+')

  const rule = (obj.unique ?? []).find(
    (each) => each.where === undefined && [...each.fields].toSorted().join('+') === wanted,
  )

  if (by.length === 0 || !rule) {
    return yield* new Invalid({
      message: `${objectKey} has no "unique" rule on ${by.join(' and ') || 'any field'} alone (one with no "where"), so nothing says only one record holds those values. Add the rule to spool.config.json, or find the record and change it by its id.`,
    })
  }

  const where: Record<string, string | number | boolean> = {}

  for (const field of by) {
    const key = obj.fields[field]?.type === 'relation' ? `${field}Id` : field
    const value = values[key]

    if ((!Is.isString(value) || value === '') && !Is.isNumber(value) && !Is.isBoolean(value)) {
      return yield* new Invalid({
        message: `${key}: the record is found by this, so it needs a value`,
      })
    }

    where[field] = value
  }

  const [found] = yield* records.listRecords({ objectKey, where, limit: 1, relations: 'none' })
  return found ?? null
})

/**
 * Change the record that holds these values of the fields `by`, or make it
 * when there is none: "the client with this account number is now this". See
 * `keyed` for what `by` may be. Says the record and whether it was made.
 *
 * Two callers who both find none both try to make it; the rule keeps the
 * first, and the second finds that one and changes it instead.
 */
export const upsertRecord = Effect.fn('service.upsertRecord')(function* (
  objectKey: string,
  by: readonly string[],
  values: RecordInput,
  actor: Actor,
) {
  const once = Effect.gen(function* () {
    const found = yield* keyed(objectKey, by, values)
    // Gone between finding it and changing it: made again.
    const changed = found ? yield* updateRecord(objectKey, found.id, values, actor) : null

    return changed
      ? { record: changed, created: false }
      : { record: yield* createRecord(objectKey, values, actor), created: true }
  })

  return yield* once.pipe(Effect.catchTag('Conflict', () => once))
})

/** One of several writes made together (`writeTogether`). */
export type Write =
  /** A new record. `as` names it, so a later write can point at it: `{ jobId: { ref: 'job' } }`. */
  | { readonly create: string; readonly values: RecordInput; readonly as?: string }
  | {
      readonly update: string
      readonly expected?: Expected
      readonly id: string
      readonly values: RecordInput
    }
  /** The record that holds these values of `by` (a `unique` rule's fields), changed or made. */
  | {
      readonly upsert: string
      readonly by: readonly string[]
      readonly values: RecordInput
      readonly as?: string
    }
  | { readonly delete: string; readonly id: string }

type Ready = NonNullable<
  | Effect.Success<ReturnType<typeof readyCreate>>
  | Effect.Success<ReturnType<typeof readyUpdate>>
  | Effect.Success<ReturnType<typeof readyDelete>>
>

/** A write of several that has passed its checks, whichever kind it is. */
type Step = {
  readonly objectKey: string
  readonly holds: Ready['holds']
  readonly write: Effect.Effect<
    Effect.Success<Ready['write']>,
    Effect.Error<Ready['write']>,
    Effect.Services<Ready['write']>
  >
  readonly clash: (error: DatabaseError) => ReturnType<Ready['clash']>
}

/** How many writes are made together at most. */
export const WRITES_TOGETHER = 500

/** A value as it is sent for a field, not yet checked. */
type Sent = RecordInput[string]

/** A value that points at the record an earlier write named: `{ ref: "job" }`. */
const refSchema = z.strictObject({ ref: z.string() })
const listSchema = z.array(z.unknown())
const partsSchema = z.record(z.string(), z.unknown())

/**
 * Values with each `{ ref: name }` replaced by the id of the record an earlier
 * write named (`as`). Looked for only where a record is pointed at: a relation
 * (`<field>Id`) and a relations field (`<field>Ids`: its list, or what it adds
 * and removes). Fails with the name no earlier write has.
 */
function withRefs(
  values: RecordInput,
  ids: ReadonlyMap<string, string>,
): Effect.Effect<RecordInput, Invalid> {
  const missing: string[] = []

  const one = (value: Sent): Sent => {
    const name = refSchema.safeParse(value).data?.ref

    if (name === undefined) {
      return value
    }

    const id = ids.get(name)

    if (id === undefined) {
      missing.push(name)
    }

    return id ?? value
  }

  const many = (value: Sent): Sent => {
    const list = listSchema.safeParse(value).data

    if (list) {
      return list.map(one)
    }

    // What a relations field adds and removes: `{ add: [...], remove: [...] }`.
    const parts = partsSchema.safeParse(value).data

    return parts
      ? Object.fromEntries(Object.entries(parts).map(([key, part]) => [key, many(part)]))
      : value
  }

  const resolved = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      key.endsWith('Ids') ? many(value) : key.endsWith('Id') ? one(value) : value,
    ]),
  )

  const [first] = missing

  return first === undefined
    ? Effect.succeed(resolved)
    : Effect.fail(
        new Invalid({
          message: `it points at "${first}", and no earlier write is named that (\`as: "${first}"\`)`,
        }),
      )
}

/** The Spool's own words for a write of several that it refused, with which write it was. */
const said = (i: number, objectKey: string) => (error: Invalid) =>
  Effect.fail(new Invalid({ message: `Write ${i + 1} (${objectKey}): ${error.message}` }))

/**
 * Several record writes as one: every one of them is kept, or none is. "Make
 * the records match this job" is a job, its client and its lines, and a save
 * that got half way would leave lines of a job that isn't there.
 *
 * Each write is what `createRecord`, `updateRecord` and `deleteRecord` do, with
 * everything that goes with them, in three passes over the whole list:
 *
 * 1. Every write's checks and the app's `before` hook, in order. Nothing is
 *    written yet, so a hook does not see what an earlier write of the list
 *    will make: it is given the values, with the ids they will have.
 * 2. Every write and its lines on the timeline, in order, in one transaction.
 *    A write the Spool refuses (a rule, a value, a record that went meanwhile)
 *    ends it with nothing kept, and says which write it was.
 * 3. Once all of it is kept, every write's `after` hook and automations, in
 *    order. A failure here leaves the writes kept, as it does for one write;
 *    the rest still run, and the first failure is the one said.
 *
 * A new record can be named (`as`) and pointed at by later writes with
 * `{ ref: name }` in a relation. A change or a delete names a record that was
 * there before the list began. `upsert` finds its record by a `unique` rule's
 * fields (`upsertRecord`) before anything is written: if another caller makes
 * that record meanwhile, the rule refuses the whole list with a `Conflict`,
 * and sending it again finds the record.
 *
 * Says the record each write left, in order, and null for a delete.
 */
export const writeTogether = Effect.fn('service.writeTogether')(function* (
  writes: readonly Write[],
  actor: Actor,
) {
  if (writes.length > WRITES_TOGETHER) {
    return yield* new Invalid({
      message: `${writes.length} writes are more than are made together (${WRITES_TOGETHER}). Send them as several lists.`,
    })
  }

  const gone = (i: number, objectKey: string) =>
    new Invalid({
      message: `Write ${i + 1} (${objectKey}): no such record${writes.length > 1 ? ', so none of the writes was kept' : ''}.`,
    })

  const ids = new Map<string, string>()

  const named = (i: number, name: string | undefined, id: string) => {
    if (name === undefined) {
      return Effect.void
    }

    if (ids.has(name)) {
      return Effect.fail(
        new Invalid({ message: `Write ${i + 1}: an earlier write is named "${name}" already.` }),
      )
    }

    ids.set(name, id)
    return Effect.void
  }

  const steps: Step[] = []

  for (const [i, write] of writes.entries()) {
    if ('delete' in write) {
      const ready = yield* readyDelete(write.delete, write.id, actor).pipe(
        Effect.catchTag('Invalid', said(i, write.delete)),
      )

      if (!ready) {
        return yield* gone(i, write.delete)
      }

      steps.push({ ...ready, objectKey: write.delete })
      continue
    }

    const objectKey =
      'create' in write ? write.create : 'update' in write ? write.update : write.upsert

    const values = yield* withRefs(write.values, ids).pipe(
      Effect.catchTag('Invalid', said(i, objectKey)),
    )

    const found =
      'upsert' in write
        ? yield* keyed(objectKey, write.by, values).pipe(
            Effect.catchTag('Invalid', said(i, objectKey)),
          )
        : null

    const id = 'update' in write ? write.id : found?.id

    if (id !== undefined) {
      const ready = yield* readyUpdate(
        objectKey,
        id,
        values,
        actor,
        'update' in write ? write.expected : undefined,
      ).pipe(Effect.catchTag('Invalid', said(i, objectKey)))

      if (!ready) {
        return yield* gone(i, objectKey)
      }

      yield* named(i, 'upsert' in write ? write.as : undefined, id)
      steps.push({ ...ready, objectKey })
      continue
    }

    // Made with an id said now, so the writes after it can point at it before it is there.
    const fresh = randomUUID()
    yield* named(i, 'update' in write ? undefined : write.as, fresh)

    const ready = yield* readyCreate(objectKey, values, actor, {}, fresh).pipe(
      Effect.catchTag('Invalid', said(i, objectKey)),
    )

    steps.push({ ...ready, objectKey })
  }

  const store = yield* Store
  // The write a database refusal came from, for saying which uniqueness rule it broke.
  let at = 0

  const done = yield* store
    .transaction(
      Effect.gen(function* () {
        // Everything every write will hold, first and in one go: each write holds its own in the
        // one order, and several would still take theirs out of it between them (records.ts `heldBy`).
        yield* records.holdRows(steps.flatMap((step) => step.holds))
        const kept = []

        for (const [i, step] of steps.entries()) {
          at = i
          const made = yield* step.write.pipe(Effect.catchTag('Invalid', said(i, step.objectKey)))

          if (!made) {
            return yield* gone(i, step.objectKey)
          }

          kept.push(made)
        }

        return kept
      }),
    )
    .pipe(
      Effect.catchTag('DatabaseError', (error) => steps[at]?.clash(error) ?? Effect.fail(error)),
    )

  // All of it is kept. What follows each write runs whatever became of the others'.
  const followed = yield* Effect.forEach(done, (made) => Effect.exit(made.after))
  const failed = followed.find(Exit.isFailure)

  if (failed) {
    return yield* Effect.failCause(failed.cause)
  }

  return done.map((made) => made.result)
})
