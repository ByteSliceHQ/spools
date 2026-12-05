import { z } from 'zod'

import { fieldLabel } from './naming'

/**
 * Record rules: what spool.config.json says must hold of an object's records,
 * whoever writes them (a front end's forms, the HTTP API, the tool API, a CSV
 * import, an app's own code). Pure and shared by server and browser: the
 * server enforces them (src/server/records.ts, src/server/service.ts) and a
 * front end leaves out the inputs they refuse (src/core/record-state.ts).
 *
 * - `unique` on an object: no two records share these fields' values, of the
 *   records a condition picks out. The database keeps it (a unique index, partial
 *   when it has `where`); the data layer says so first, as a `Conflict`.
 * - `lock` on an object: once a record meets a condition, nothing but the fields
 *   it excepts changes. `appendOnly`: records are added and deleted, never changed.
 * - On a field: `immutable` (set when the record is made, never after),
 *   `readonly` (only the server's own code writes it), `audit` (a person's
 *   change leaves a line in a note field) and `untrusted` (written by people
 *   outside the team; the assistant is handed it marked as data).
 *
 * The condition language is closed and small: a field equals a value, is one
 * of several (`in`) or none of them (`notIn`), or is empty, or is not. A list
 * means all of them; `{ "anyOf": [...] }` means at least one of its groups
 * (each one condition, or a list that must all hold). An `anyOf` is not
 * nested in another, so every store says the same thing in its own terms.
 */

/** A value a condition compares with. */
export type RuleLiteral = string | number | boolean

/**
 * One condition: a field holds a value, holds one of several, holds none of
 * them (an empty field holds none), or is (or isn't) empty.
 */
export type RuleCondition =
  | { readonly field: string; readonly equals: RuleLiteral }
  | { readonly field: string; readonly empty: boolean }
  | { readonly field: string; readonly in: readonly RuleLiteral[] }
  | { readonly field: string; readonly notIn: readonly RuleLiteral[] }

/** Conditions that must all hold: one, or a list of them. */
export type RuleGroup = RuleCondition | readonly RuleCondition[]

/** At least one of several groups holds. */
export type RuleAnyOf = { readonly anyOf: readonly RuleGroup[] }

/** One part of a rule's conditions: a condition, or an `anyOf`. */
export type RuleClause = RuleCondition | RuleAnyOf

/** One clause, or several that must all hold. */
export type RuleConditions = RuleClause | readonly RuleClause[]

/** A uniqueness rule of an object, as the config says it. */
export type UniqueRule = {
  readonly name?: string | undefined
  readonly fields: readonly string[]
  readonly where?: RuleConditions | undefined
  readonly message?: string | undefined
}

/** A value as a record holds it (src/server/store/objects.ts `SpoolValue`), as a page holds it, or as a write sends it once checked. */
export type RuleValue =
  | string
  | number
  | boolean
  | Date
  | null
  | undefined
  | readonly RuleValue[]
  | { readonly [key: string]: RuleValue }

/** A record's values by key, as the store keys them (a relation by `<field>Id`). */
export type RuleRow = Readonly<Record<string, RuleValue>>

/** The least of a field's definition the rules read. */
type FieldLike = {
  readonly type: string
  readonly label?: string | undefined
  readonly options?: readonly { readonly value: string; readonly label?: string | undefined }[]
  readonly immutable?: boolean | undefined
  readonly readonly?: boolean | undefined
  readonly untrusted?: boolean | undefined
  readonly audit?: { readonly note: string } | undefined
}

/** The least of an object's definition the rules read. */
export type RuledObject = {
  readonly label: string
  readonly labelPlural: string
  readonly fields: Readonly<Record<string, FieldLike>>
  readonly unique?: readonly UniqueRule[] | undefined
  readonly lock?:
    | {
        readonly when: RuleConditions
        readonly except?: readonly string[]
        readonly message?: string | undefined
      }
    | undefined
  readonly appendOnly?: boolean | undefined
}

const isAnyOf = (clause: RuleClause): clause is RuleAnyOf => 'anyOf' in clause

const isConditionList = (group: RuleGroup): group is readonly RuleCondition[] =>
  Array.isArray(group)

const isClauseList = (conditions: RuleConditions): conditions is readonly RuleClause[] =>
  Array.isArray(conditions)

/** A group's conditions, as a list. */
export const groupList = (group: RuleGroup): readonly RuleCondition[] =>
  isConditionList(group) ? group : [group]

/** The clauses that must all hold, as a list. */
export const clauseList = (conditions: RuleConditions | undefined): readonly RuleClause[] => {
  if (conditions === undefined) {
    return []
  }

  return isClauseList(conditions) ? conditions : [conditions]
}

/**
 * Every single condition in the conditions, however they are grouped: for
 * checks of the fields they name. Not what must hold: `foldConditions` is.
 */
export const conditionList = (conditions: RuleConditions | undefined): readonly RuleCondition[] =>
  clauseList(conditions).flatMap((clause) =>
    isAnyOf(clause) ? clause.anyOf.flatMap(groupList) : [clause],
  )

/**
 * The conditions folded into one thing, the same shape in every store: every
 * clause (`all`), an `anyOf` as at least one of its groups (`any`), each
 * group's conditions all (`all`). Null when there are none (which hold of
 * every row).
 */
export function foldConditions<T>(
  conditions: RuleConditions | undefined,
  fold: {
    readonly one: (condition: RuleCondition) => T
    readonly all: (parts: readonly T[]) => T
    readonly any: (parts: readonly T[]) => T
  },
): T | null {
  const allOf = (parts: readonly T[]): T =>
    parts.length === 1 && parts[0] !== undefined ? parts[0] : fold.all(parts)

  const clauses = clauseList(conditions)

  if (clauses.length === 0) {
    return null
  }

  return allOf(
    clauses.map((clause) =>
      isAnyOf(clause)
        ? fold.any(clause.anyOf.map((group) => allOf(groupList(group).map(fold.one))))
        : fold.one(clause),
    ),
  )
}

const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

/** The key a field's value is held under on a row: a relation's is its record's id. */
export const valueKey = (obj: Pick<RuledObject, 'fields'>, field: string): string =>
  own(obj.fields, field)?.type === 'relation' ? `${field}Id` : field

/** A value with no parts: what a column holds. */
type Scalar = string | number | boolean | Date

const scalar = z.union([z.string(), z.number(), z.boolean(), z.date()])

/** A value as one thing to compare: a list or a related record is its JSON, nothing is null. */
const scalarOf = (value: RuleValue): Scalar | null => {
  if (value === null || value === undefined) {
    return null
  }

  return scalar.safeParse(value).data ?? JSON.stringify(value)
}

const text = z.string()
const isNumberValue = (value: Scalar): value is number => Object.is(Number(value), value)

/** Empty is nothing at all, or text with nothing in it. */
export const isEmptyValue = (value: RuleValue): boolean => {
  const one = scalarOf(value)
  return one === null || text.safeParse(one).data?.trim() === ''
}

const timeOf = (value: Scalar): number =>
  value instanceof Date ? value.getTime() : new Date(String(value)).getTime()

/**
 * Whether two values are the same as a record holds them: a form sends text
 * where a row holds a number or a date, and money comes back as "12.00".
 */
export function sameValue(a: RuleValue, b: RuleValue): boolean {
  const [x, y] = [scalarOf(a), scalarOf(b)]

  if (x === null || y === null || isEmptyValue(x) || isEmptyValue(y)) {
    return isEmptyValue(x) && isEmptyValue(y)
  }

  if (x instanceof Date || y instanceof Date) {
    return timeOf(x) === timeOf(y)
  }

  if (isNumberValue(x) || isNumberValue(y)) {
    return Number(x) === Number(y)
  }

  return String(x) === String(y)
}

/** Whether one condition holds of a row (keyed as the store keys it: a relation by `<field>Id`). */
export function conditionHolds(
  obj: Pick<RuledObject, 'fields'>,
  condition: RuleCondition,
  row: RuleRow,
): boolean {
  const value = row[valueKey(obj, condition.field)]

  const isOneOf = (values: readonly RuleLiteral[]) =>
    !isEmptyValue(value) && values.some((one) => sameValue(value, one))

  if ('equals' in condition) {
    return isOneOf([condition.equals])
  }

  if ('in' in condition) {
    return isOneOf(condition.in)
  }

  if ('notIn' in condition) {
    return !isOneOf(condition.notIn)
  }

  return isEmptyValue(value) === condition.empty
}

/** Whether the conditions hold of a row. No conditions hold of every row. */
export const conditionsHold = (
  obj: Pick<RuledObject, 'fields'>,
  conditions: RuleConditions | undefined,
  row: RuleRow,
): boolean =>
  foldConditions(conditions, {
    one: (c) => conditionHolds(obj, c, row),
    all: (parts) => parts.every(Boolean),
    any: (parts) => parts.some(Boolean),
  }) ?? true

/** A field's name as staff read it, as everywhere else in the Spool. */
const labelOf = (obj: Pick<RuledObject, 'fields'>, key: string): string =>
  fieldLabel(key, own(obj.fields, key))

/** Conditions in words: "Status is Submitted and Checked out at is empty", "either A or (B and C)". */
export function describeConditions(
  obj: Pick<RuledObject, 'fields'>,
  conditions: RuleConditions | undefined,
): string {
  const valueOf = (field: string, value: RuleLiteral) =>
    own(obj.fields, field)?.options?.find((o) => o.value === value)?.label ?? String(value)

  const values = (field: string, list: readonly RuleLiteral[]) =>
    list.map((value) => valueOf(field, value)).join(', ')

  const one = (c: RuleCondition): string => {
    const label = labelOf(obj, c.field)

    if ('equals' in c) {
      return `${label} is ${valueOf(c.field, c.equals)}`
    }

    if ('in' in c) {
      return `${label} is one of ${values(c.field, c.in)}`
    }

    if ('notIn' in c) {
      return `${label} is none of ${values(c.field, c.notIn)}`
    }

    return `${label} is ${c.empty ? 'empty' : 'filled in'}`
  }

  return (
    foldConditions(conditions, {
      one,
      all: (parts) => parts.join(' and '),
      any: (parts) =>
        `either ${parts.map((part) => (part.includes(' and ') ? `(${part})` : part)).join(' or ')}`,
    }) ?? ''
  )
}

/** A rule's name: the config's, or one made from its fields ("projectId+jobNumber"). */
export const ruleName = (rule: UniqueRule): string => rule.name ?? rule.fields.join('+')

/** What staff read when a rule refuses a record: the config's message, or one made from the rule. */
export function conflictMessage(obj: RuledObject, rule: UniqueRule): string {
  if (rule.message) {
    return rule.message
  }

  const fields = rule.fields.map((f) => labelOf(obj, f))

  const these =
    fields.length === 1
      ? `this ${fields[0]}`
      : `these ${fields.slice(0, -1).join(', ')} and ${fields.at(-1)}`

  const among = rule.where ? ` (of those where ${describeConditions(obj, rule.where)})` : ''
  return `Another ${obj.label.toLowerCase()}${among} already has ${these}.`
}

/**
 * The uniqueness rules a record is subject to as it would be written: those
 * whose condition it meets and whose fields it has all filled in (an empty
 * value never clashes, as in the database's unique index).
 */
export function rulesFor(obj: RuledObject, row: RuleRow): readonly UniqueRule[] {
  return (obj.unique ?? []).filter(
    (rule) =>
      conditionsHold(obj, rule.where, row) &&
      rule.fields.every((f) => !isEmptyValue(row[valueKey(obj, f)])),
  )
}

/** Whether a field is never written by a person (`readonly`). */
export const isReadonlyField = (obj: Pick<RuledObject, 'fields'>, key: string): boolean =>
  own(obj.fields, key)?.readonly === true

/** Whether records of this object are never changed once made. */
export const isAppendOnly = (obj: Pick<RuledObject, 'appendOnly'>): boolean =>
  obj.appendOnly === true

/** Whether a record is locked: the object has a lock and the record meets it. */
export const isLocked = (
  obj: Pick<RuledObject, 'fields' | 'lock'>,
  row: RuleRow | undefined,
): boolean => obj.lock !== undefined && row !== undefined && conditionsHold(obj, obj.lock.when, row)

/**
 * Whether a person may change this field of this record, as the page offers
 * it: not a field only the server writes, not one kept as it was made, not a
 * record locked (unless the lock excepts the field), and not an object whose
 * records stay as written. `row` is undefined for a record being made.
 */
export function fieldEditable(
  obj: Pick<RuledObject, 'fields' | 'lock' | 'appendOnly'>,
  key: string,
  row: RuleRow | undefined,
): boolean {
  const field = own(obj.fields, key)

  if (!field || field.readonly) {
    return false
  }

  if (row === undefined) {
    return true
  }

  if (obj.appendOnly || field.immutable) {
    return false
  }

  return !isLocked(obj, row) || (obj.lock?.except ?? []).includes(key)
}

/** Whether a field holds text from outside the team (`untrusted`). */
export const isUntrustedField = (obj: Pick<RuledObject, 'fields'>, key: string): boolean =>
  own(obj.fields, key)?.untrusted === true

/**
 * A line of an audited field's trail: who changed it, when, and from what to
 * what. `at` is a day and time in UTC ("2026-12-01 09:30").
 */
export function auditLine(options: {
  label: string
  who: string
  at: Date
  before: string
  after: string
}): string {
  const at = options.at.toISOString().slice(0, 16).replace('T', ' ')
  return `${at} ${options.who} changed ${options.label}: ${options.before || '(empty)'} → ${options.after || '(empty)'}`
}

/** The longest an audit trail grows: the oldest lines are let go first. */
export const AUDIT_NOTE_MAX = 20_000

/** A trail with a line added, cut from the front to stay within `max`. */
export function appendAudit(
  trail: string | null | undefined,
  lines: readonly string[],
  max = AUDIT_NOTE_MAX,
): string {
  const all = [...(trail ? trail.split('\n') : []), ...lines]

  while (all.length > 1 && all.join('\n').length > max) {
    all.shift()
  }

  return all.join('\n').slice(-max)
}
