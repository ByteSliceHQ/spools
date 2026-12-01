import { Effect } from 'effect'
import { z } from 'zod'

import type { CrmObject } from '../crm/config-schema'
import { idsKey } from '../crm/links'
import { fieldLabel } from '../crm/naming'
import {
  appendAudit,
  auditLine,
  conditionList,
  conflictMessage,
  describeConditions,
  foldConditions,
  isEmptyValue,
  isLocked,
  type RuleConditions,
  ruleName,
  rulesFor,
  sameValue,
  valueKey,
} from '../crm/rules'
import type { RecordInput, RecordValues } from './records'
import { Conflict, type DatabaseError, Invalid } from './runtime/errors'
import { asSystem } from './scopes'
import { crmConfig, getObject, objectTable } from './spool'
import type { CrmRecord, CrmValue } from './store/objects'
import { and, asc, eq, isNull, neq, not, notNull, oneOf, or, type Predicate } from './store/query'
import { Store } from './store/store'

/**
 * Record rules (src/crm/rules.ts) as the data layer enforces them: on every
 * write, whoever makes it, through `records.ts` and `service.ts`. What a rule
 * refuses is said in words for staff: `Conflict` for a uniqueness rule,
 * `Invalid` for the others.
 */

/** A row's values by key, as the store keys them, from a stored record or checked input. */
type Row = Readonly<Record<string, CrmValue>>

/**
 * The rows a uniqueness rule's `where` picks out, as a store condition: the
 * same as its partial index says (schema-sql.ts `conditionSql`), so the data
 * layer and the database agree. Null for every row.
 */
const uniqueWhere = (obj: CrmObject, where: RuleConditions | undefined): Predicate | null =>
  foldConditions<Predicate>(where, {
    one: (c) => {
      const column = valueKey(obj, c.field)

      if ('equals' in c) {
        return eq(column, c.equals)
      }

      if ('in' in c) {
        return oneOf(column, c.in)
      }

      if ('notIn' in c) {
        return or(isNull(column), not(oneOf(column, c.notIn)))
      }

      return c.empty ? isNull(column) : notNull(column)
    },
    all: (parts) => and(...parts),
    any: (parts) => or(...parts),
  })

const scalar = z.union([z.string(), z.number(), z.boolean(), z.date()])

/**
 * Checked values (`parseInput`) as a row the rules read: each a column's value.
 * The input schema made them so; anything else (a links change) reads as empty.
 */
export const rowOf = (values: RecordValues): Row =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, scalar.nullable().catch(null).parse(value)]),
  )

/** The field a row's key is the value of: `company` for `companyId`, `tags` for `tagsIds`. */
export function fieldOfKey(
  obj: CrmObject,
  key: string,
): { field: string; links: boolean } | undefined {
  if (Object.hasOwn(obj.fields, key) && obj.fields[key]?.type !== 'relations') {
    return { field: key, links: false }
  }

  for (const [field, def] of Object.entries(obj.fields)) {
    if (def.type === 'relation' && key === `${field}Id`) {
      return { field, links: false }
    }

    if (def.type === 'relations' && key === idsKey(field)) {
      return { field, links: true }
    }
  }

  return undefined
}

// ── Uniqueness ──────────────────────────────────────────────────────────────

/**
 * Fails with `Conflict` when a record holding `row` would share a uniqueness
 * rule's values with another (`id` is the record itself, on a change). Looked
 * up as the server: a record out of the writer's reach clashes all the same,
 * and only the rule's words are said of it, never which record it is.
 */
export const mustBeUnique = Effect.fn('rules.mustBeUnique')(function* (
  objectKey: string,
  row: Row,
  id?: string,
) {
  const obj = getObject(objectKey)
  const store = yield* Store

  for (const rule of rulesFor(obj, row)) {
    const parts: Predicate[] = []

    for (const field of rule.fields) {
      const value = scalar.safeParse(row[valueKey(obj, field)]).data

      if (value === undefined) {
        // Nothing to compare by: an empty value never clashes.
        parts.length = 0
        break
      }

      parts.push(eq(valueKey(obj, field), value))
    }

    if (parts.length === 0) {
      continue
    }

    const picked = uniqueWhere(obj, rule.where)

    if (picked !== null) {
      parts.push(picked)
    }

    if (id !== undefined) {
      parts.push(neq('id', id))
    }

    const other = yield* asSystem(
      store.first(objectTable(objectKey), { filter: and(...parts), select: ['id'] }),
    )

    if (other) {
      return yield* new Conflict({
        objectKey,
        rule: ruleName(rule),
        message: conflictMessage(obj, rule),
      })
    }
  }

  return undefined
})

/** What a driver's failure says of itself, as far as telling a unique index's refusal goes. */
const driverFailure = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  cause: z.unknown().optional(),
})

const DUPLICATE = 'duplicate key value violates unique constraint'

/** Whether a database failure is a unique index refusing a row (Postgres's 23505), however the driver wrapped it. */
export function isUniqueViolation(error: DatabaseError): boolean {
  let at = driverFailure.safeParse(error.cause).data

  for (let depth = 0; depth < 6 && at; depth++) {
    if (at.code === '23505' || at.message?.includes(DUPLICATE)) {
      return true
    }

    at = driverFailure.safeParse(at.cause).data
  }

  return error.message.includes(DUPLICATE)
}

/**
 * A database failure said the way a uniqueness rule says it, when it is one:
 * two writes raced past the check before either was kept, and the database's
 * unique index refused the second. `now` reads what the record would hold. It
 * is asked again once the failed write is gone: inside a transaction Postgres
 * refuses every statement after a failed one, so there the original failure
 * goes on up, to be said by whoever ran the transaction (`service.ts`).
 */
export const clashOr =
  <E, R>(objectKey: string, now: Effect.Effect<Row | null, E, R>, id?: string) =>
  (error: DatabaseError): Effect.Effect<never, Conflict | DatabaseError, R | Store> =>
    isUniqueViolation(error)
      ? now.pipe(
          Effect.flatMap((row) => (row === null ? Effect.void : mustBeUnique(objectKey, row, id))),
          Effect.matchEffect({
            onFailure: (failed): Effect.Effect<never, Conflict | DatabaseError> =>
              failed instanceof Conflict ? Effect.fail(failed) : Effect.fail(error),
            onSuccess: (): Effect.Effect<never, Conflict | DatabaseError> => Effect.fail(error),
          }),
        )
      : Effect.fail(error)

// ── Changes: immutable fields, locks, append-only objects ───────────────────

/**
 * The relations fields a change to this record may not touch: ones kept as
 * they were made, every one of an append-only object's, and the ones a lock
 * the record is under doesn't except. `records.ts` refuses a change to their
 * links (`writeLinks`).
 */
export function frozenLinks(objectKey: string, previous: CrmRecord | null): Set<string> {
  const obj = getObject(objectKey)
  const locked = isLocked(obj, previous ?? undefined)

  return new Set(
    Object.entries(obj.fields)
      .filter(
        ([key, def]) =>
          def.type === 'relations' &&
          (def.immutable === true ||
            obj.appendOnly === true ||
            (locked && !(obj.lock?.except ?? []).includes(key))),
      )
      .map(([key]) => key),
  )
}

/** Why a change to a relations field that may not change is refused. */
export function frozenMessage(objectKey: string, field: string): string {
  const obj = getObject(objectKey)
  const label = fieldLabel(field, obj.fields[field])

  if (obj.appendOnly) {
    return appendOnlyMessage(obj)
  }

  return obj.fields[field]?.immutable ? immutableMessage(label) : lockMessage(obj)
}

const appendOnlyMessage = (obj: CrmObject) =>
  `${obj.labelPlural} stay as they were written: one can be added or deleted, not changed.`

const immutableMessage = (label: string) =>
  `${label} stays as it was first written and can't be changed.`

/**
 * The columns a portal member reads of an object, when a refusal is worded
 * for one: a message then names no field and no value outside them, and a
 * value they sent is never compared with a stored one they can't read (it
 * would tell them whether they guessed it). Null for everyone else.
 */
export type Readable = ReadonlySet<string> | null

/** Whether a field's value may be named, or compared with what is stored, for whoever the refusal is for. */
const known = (obj: CrmObject, readable: Readable, field: string) =>
  readable === null || readable.has(valueKey(obj, field))

function lockMessage(obj: CrmObject, readable: Readable = null): string {
  if (obj.lock?.message) {
    return obj.lock.message
  }

  const named = [...conditionList(obj.lock?.when).map((c) => c.field), ...(obj.lock?.except ?? [])]

  // A lock whose condition or exceptions are fields the member can't read is described to them in no detail.
  if (!named.every((field) => known(obj, readable, field))) {
    return `This ${obj.label.toLowerCase()} is locked: it can no longer be changed here.`
  }

  const except = (obj.lock?.except ?? []).map((key) => fieldLabel(key, obj.fields[key]))
  const why = describeConditions(obj, obj.lock?.when)

  return `This ${obj.label.toLowerCase()} is locked (${why}): ${
    except.length === 0 ? 'it can no longer be changed' : `only ${except.join(', ')} can change`
  }.`
}

/**
 * Refuses a portal member's delete of a record its `lock` holds: what a lock
 * keeps as it is, a member doesn't take away either. Null when it may go.
 */
export function deleteRefusal(obj: CrmObject, row: Row, readable: Readable = null): Invalid | null {
  if (!isLocked(obj, row)) {
    return null
  }

  return new Invalid({
    message: lockMessage(obj, readable).replace(
      /it can no longer be changed( here)?|only .* can change/,
      'it can no longer be deleted',
    ),
  })
}

/**
 * Refuses a change to a record that its rules don't allow: an append-only
 * object's records never change, an `immutable` field keeps what it was
 * made with, and a record a `lock` holds changes only in the fields the lock
 * excepts. A value the record already holds is no change (a form sends every
 * field back). Links are refused where they are written (`frozenLinks`).
 */
export function changeRefusal(
  objectKey: string,
  previous: CrmRecord,
  values: RecordValues,
  readable: Readable = null,
): Invalid | null {
  const obj = getObject(objectKey)
  const locked = isLocked(obj, previous)
  const except = new Set(obj.lock?.except ?? [])

  for (const [key, value] of Object.entries(rowOf(values))) {
    const of = fieldOfKey(obj, key)

    // A value the record already holds is no change, but only for someone who reads what it holds.
    if (!of || of.links || (known(obj, readable, of.field) && sameValue(value, previous[key]))) {
      continue
    }

    if (obj.appendOnly) {
      return new Invalid({ message: appendOnlyMessage(obj) })
    }

    if (obj.fields[of.field]?.immutable) {
      return new Invalid({ message: immutableMessage(fieldLabel(of.field, obj.fields[of.field])) })
    }

    if (locked && !except.has(of.field)) {
      return new Invalid({ message: lockMessage(obj, readable) })
    }
  }

  return null
}

/** Whether any rule of this object needs the record as it is before a change is checked. */
export const rulesNeedPrevious = (obj: CrmObject): boolean =>
  (obj.unique ?? []).length > 0 ||
  obj.lock !== undefined ||
  obj.parentLock !== undefined ||
  obj.appendOnly === true ||
  Object.values(obj.fields).some((f) => f.immutable === true)

// ── Readonly fields: what a person may not write ────────────────────────────

const linksSent = z.union([
  z.array(z.string()).transform((set) => ({ set, add: [], remove: [] })),
  z.object({
    set: z.array(z.string()).optional(),
    add: z.array(z.string()).default([]),
    remove: z.array(z.string()).default([]),
  }),
])

/**
 * The fields of an object that say who a portal's sign-in is (`members.login`)
 * and whether they are let in (`members.active`): readonly whatever the
 * object's own config says (the config's checks ask for `readonly` on them
 * too), so only the server's own code ever writes them.
 */
export const rosterFields = (objectKey: string): ReadonlySet<string> =>
  new Set(
    Object.values(crmConfig().portals ?? {}).flatMap((portal) =>
      portal.members.object === objectKey
        ? [
            portal.members.login,
            ...(portal.members.active === undefined ? [] : [portal.members.active]),
          ]
        : [],
    ),
  )

/**
 * Refuses values a person (or the assistant, or a CSV import) sent for a
 * `readonly` field, or a portal roster's login or active field: only the
 * server's own code writes one. A value the record
 * already holds is no change, so a form that sends every field back is not
 * refused for it. Checked before the app's `before` hook, whose values are
 * the app's own and may set it.
 */
export function readonlyRefusal(
  objectKey: string,
  values: RecordInput,
  previous?: CrmRecord,
  readable: Readable = null,
): Invalid | null {
  const obj = getObject(objectKey)
  const roster = rosterFields(objectKey)

  for (const [key, sent] of Object.entries(values)) {
    const of = fieldOfKey(obj, key)

    if (!of || (obj.fields[of.field]?.readonly !== true && !roster.has(of.field))) {
      continue
    }

    // Someone who can't read what the record holds is refused any value: no comparison to learn from.
    if (previous && !known(obj, readable, of.field)) {
      const label = fieldLabel(of.field, obj.fields[of.field])
      return new Invalid({ message: `${label} is kept by the CRM itself and can't be set here.` })
    }

    let changes: boolean

    if (of.links) {
      const links = linksSent.safeParse(sent).data
      const set = links?.set

      changes =
        links === undefined ||
        links.add.length > 0 ||
        links.remove.length > 0 ||
        (set !== undefined &&
          !sameValue(
            set.toSorted(),
            (z.array(z.string()).safeParse(previous?.[key]).data ?? []).toSorted(),
          ))
    } else {
      const value = scalar.nullable().optional().safeParse(sent)

      changes =
        !value.success ||
        !(previous ? sameValue(value.data, previous[key]) : isEmptyValue(value.data))
    }

    if (changes) {
      const label = fieldLabel(of.field, obj.fields[of.field])
      return new Invalid({ message: `${label} is kept by the CRM itself and can't be set here.` })
    }
  }

  return null
}

// ── Audited fields: a trail of what people changed ──────────────────────────

/** A value as a line of an audit trail shows it: a select by its label, a day and time in UTC. */
function auditText(obj: CrmObject, field: string, value: CrmValue): string {
  const def = obj.fields[field]
  const one = scalar.safeParse(value).data

  if (one === undefined || isEmptyValue(one)) {
    return ''
  }

  if (def?.type === 'select') {
    return def.options.find((o) => o.value === one)?.label ?? String(one)
  }

  if (def?.type === 'boolean') {
    return one === true ? 'yes' : 'no'
  }

  return one instanceof Date ? one.toISOString().slice(0, 16).replace('T', ' ') : String(one)
}

/**
 * What a person's change adds to the audit trails of its record: for each
 * `audit` field the change gives a new value, a line saying who, when, before
 * and after (src/crm/rules.ts `auditLine`), added to the text field the rule
 * names. Empty when the change touches no audited field. `values` are the
 * change once checked (`parseInput`), and `sent` what it says of the trail
 * fields itself, if anything: the lines go after that.
 */
export function auditTrail(
  objectKey: string,
  previous: CrmRecord,
  values: RecordValues,
  who: string,
  at: Date,
): Record<string, string> {
  const obj = getObject(objectKey)
  const row = rowOf(values)
  const lines = new Map<string, string[]>()

  for (const [field, def] of Object.entries(obj.fields)) {
    const note = def.audit?.note
    const key = valueKey(obj, field)

    if (note === undefined || !Object.hasOwn(row, key) || sameValue(row[key], previous[key])) {
      continue
    }

    const line = auditLine({
      label: fieldLabel(field, def),
      who,
      at,
      before: auditText(obj, field, previous[key]),
      after: auditText(obj, field, row[key]),
    })

    lines.set(note, [...(lines.get(note) ?? []), line])
  }

  return Object.fromEntries(
    [...lines].map(([note, added]) => {
      const trail = scalar.safeParse(Object.hasOwn(row, note) ? row[note] : previous[note]).data
      return [note, appendAudit(trail === undefined ? null : String(trail), added)]
    }),
  )
}

// ── Checking the records already there ──────────────────────────────────────

/** Records that already break a uniqueness rule: the values they share, and their ids. */
export type Violation = {
  objectKey: string
  rule: string
  /** The rule's fields and the value the records share in each. */
  values: Record<string, string>
  ids: string[]
}

/**
 * Every group of records that already breaks one of the config's uniqueness
 * rules, for `spools rules`: what to put right before the database can be
 * given the rule's index (docs/database.md#uniqueness-rules). Reads each
 * rule's records a thousand at a time, as the server, whoever's they are.
 */
export const uniqueViolations = Effect.fn('rules.uniqueViolations')(function* (only?: string) {
  const store = yield* Store
  const found: Violation[] = []

  for (const [objectKey, obj] of Object.entries(crmConfig().objects)) {
    if (only !== undefined && objectKey !== only) {
      continue
    }

    for (const rule of obj.unique ?? []) {
      const columns = rule.fields.map((field) => valueKey(obj, field))

      const picked = uniqueWhere(obj, rule.where)

      const parts: Predicate[] = [
        ...columns.map((column) => notNull(column)),
        ...(picked === null ? [] : [picked]),
      ]

      const groups = new Map<string, { values: Record<string, string>; ids: string[] }>()

      for (let offset = 0; ; offset += 1000) {
        const rows = yield* asSystem(
          store.find(objectTable(objectKey), {
            filter: and(...parts),
            select: ['id', ...columns],
            order: [asc('id')],
            limit: 1000,
            offset,
          }),
        )

        for (const row of rows) {
          const values = Object.fromEntries(
            rule.fields.map((field) => {
              const value = scalar.safeParse(row[valueKey(obj, field)]).data
              return [field, value instanceof Date ? value.toISOString() : String(value ?? '')]
            }),
          )

          const key = JSON.stringify(Object.values(values))
          const group = groups.get(key) ?? { values, ids: [] }
          group.ids.push(row.id)
          groups.set(key, group)
        }

        if (rows.length < 1000) {
          break
        }
      }

      for (const group of groups.values()) {
        if (group.ids.length > 1) {
          found.push({ objectKey, rule: ruleName(rule), ...group })
        }
      }
    }
  }

  return found
})
