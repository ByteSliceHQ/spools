import { z } from 'zod'

import type { CrmField } from '../field-types'

/**
 * What a layout's `summary` tool works out (src/server/layouts.ts reads the
 * records): how many records hold each value of a field, and what a number
 * field of theirs adds up to. And where a record stands on a line of steps
 * (`stepAt`), for the kit's `Steps`. Pure.
 */

type ObjectLike = {
  readonly titleField: string
  readonly fields: Readonly<Record<string, CrmField>>
}

/** A record as a list read it: named values, whatever they are. */
const rowSchema = z.record(z.string(), z.unknown())

type Row = z.output<typeof rowSchema>

/** The most records of each group a summary hands over with it. */
export const MAX_SUMMARY_TOP = 10

/** The most fields of those records it reads beside the ones it counts by. */
export const MAX_SUMMARY_FIELDS = 6

export type SummaryGroup<R extends Row = Row> = {
  /** What the field holds: an option's value, a teammate's or a record's id, "true" or "false". Null for records where it holds nothing. */
  value: string | null
  /** The value as people read it: the option's label, the teammate's name, the record's title. */
  label: string
  /** A select option's colour, or null. */
  color: string | null
  count: number
  /** The `sum` field added up; 0 without one. */
  sum: number
  /** `sum` by the option's `probability`, or null when the field's options have none. */
  weighted: number | null
  /** The first few of its records, largest `sum` first: `top` says how many. */
  rows: R[]
}

export type Summary<R extends Row = Row> = {
  groups: SummaryGroup<R>[]
  /** How many records were counted. */
  count: number
  sum: number
  /** Every group's `weighted` together, or null when the field's options have no `probability`. */
  weighted: number | null
}

export type SummaryAsk = {
  /** The field whose values are the groups. Without it there are no groups, only the totals. */
  readonly by?: string | undefined
  /** A number or currency field to add up. */
  readonly sum?: string | undefined
  /** How many of each group's records come with it. */
  readonly top?: number | undefined
  /** The values `where` keeps of the `by` field, when it names them: a select's groups are then these and no others. */
  readonly only?: readonly string[] | undefined
  /** Teammates' names by id, for a `user` field. */
  readonly names?: ReadonlyMap<string, string> | undefined
  /** The title field of the object a `relation` points to. */
  readonly relatedTitle?: string | undefined
}

/** The kinds of field a summary may group by: ones a record holds one short value of. */
const GROUPABLE: readonly CrmField['type'][] = ['select', 'user', 'relation', 'boolean', 'text']

/** Why a summary can't be asked for, in the layout author's words, or null when it can. */
export function summaryProblem(obj: ObjectLike, objectKey: string, ask: SummaryAsk): string | null {
  if (ask.by !== undefined) {
    const field = Object.hasOwn(obj.fields, ask.by) ? obj.fields[ask.by] : undefined

    if (!field) {
      return `"${ask.by}" is not a field of ${objectKey}`
    }

    if (!GROUPABLE.includes(field.type)) {
      return `\`by\` takes a select, user, relation, boolean or text field: "${ask.by}" is a ${field.type}`
    }
  }

  if (ask.sum !== undefined) {
    const field = Object.hasOwn(obj.fields, ask.sum) ? obj.fields[ask.sum] : undefined

    if (!field) {
      return `"${ask.sum}" is not a field of ${objectKey}`
    }

    if (field.type !== 'number' && field.type !== 'currency') {
      return `\`sum\` takes a number or currency field: "${ask.sum}" is a ${field.type}`
    }
  }

  return null
}

const textSchema = z.union([z.string(), z.number().transform(String)]).catch('')

/** What a row holds under a key, as text. Empty for nothing, and for what is not text or a number. */
const textOf = (row: Row, key: string): string => textSchema.parse(row[key])

const amountSchema = z
  .union([z.number(), z.string().transform(Number)])
  .refine((amount) => Number.isFinite(amount))
  .catch(0)

/** An amount a row holds, as a number. A currency field is stored as text ("12400.00"); nothing, and what is not a number, add nothing. */
export const amountOf = (row: Row, key: string): number => amountSchema.parse(row[key])

type Tally<R> = { value: string | null; label: string; color: string | null; rows: R[] }

/** What a record holds of the field it is grouped by, and what to call it. */
type Held = { value: string | null; label: string }

const NONE: Held = { value: null, label: 'None' }

/** What a row holds of the `by` field, and what to call it. */
function held(row: Row, by: string, field: CrmField, ask: SummaryAsk): Held {
  if (field.type === 'boolean') {
    return row[by] === true ? { value: 'true', label: 'Yes' } : { value: 'false', label: 'No' }
  }

  if (field.type === 'relation') {
    const id = textOf(row, `${by}Id`)
    const related = rowSchema.safeParse(row[by]).data ?? {}
    const title = textOf(related, ask.relatedTitle ?? '')
    return id === '' ? NONE : { value: id, label: title || 'Untitled' }
  }

  const value = textOf(row, by)

  if (value === '') {
    return NONE
  }

  if (field.type === 'user') {
    return { value, label: ask.names?.get(value) ?? 'Someone no longer here' }
  }

  return { value, label: value }
}

/**
 * Records as groups by a field, with each group's count and sum.
 *
 * A select's groups are its options in the config's order, the empty ones
 * too, so a pipeline keeps its shape (only the ones `where` names, when it
 * names some). Any other field's groups are the values found, the largest
 * first. Records that hold nothing are the last group.
 */
export function summarise<R extends Row>(
  obj: ObjectLike,
  rows: readonly R[],
  ask: SummaryAsk,
): Summary<R> {
  const { by, sum: summed } = ask
  const amount = (row: Row) => (summed === undefined ? 0 : amountOf(row, summed))
  const count = rows.length
  const sum = rows.reduce((all, row) => all + amount(row), 0)
  const field = by !== undefined && Object.hasOwn(obj.fields, by) ? obj.fields[by] : undefined

  if (by === undefined || !field) {
    return { groups: [], count, sum, weighted: null }
  }

  const tallies = new Map<string | null, Tally<R>>()
  const options = field.type === 'select' ? field.options : []

  for (const option of options) {
    if (!ask.only || ask.only.includes(option.value)) {
      tallies.set(option.value, {
        value: option.value,
        label: option.label ?? option.value,
        color: option.color ?? null,
        rows: [],
      })
    }
  }

  for (const row of rows) {
    const found = held(row, by, field, ask)
    const tally: Tally<R> = tallies.get(found.value) ?? { ...found, color: null, rows: [] }
    tally.rows.push(row)
    tallies.set(found.value, tally)
  }

  const probability = new Map(
    options.flatMap((option) =>
      option.probability === undefined ? [] : [[option.value, option.probability] as const],
    ),
  )

  const top = Math.max(0, Math.min(Math.trunc(ask.top ?? 0), MAX_SUMMARY_TOP))

  const groups = [...tallies.values()].map((tally): SummaryGroup<R> => {
    const total = tally.rows.reduce((all, row) => all + amount(row), 0)
    const chance = tally.value === null ? 0 : (probability.get(tally.value) ?? 0)

    // Largest first; without a sum, as they were read (newest first).
    const largest =
      summed === undefined ? tally.rows : tally.rows.toSorted((a, b) => amount(b) - amount(a))

    return {
      value: tally.value,
      label: tally.label,
      color: tally.color,
      count: tally.rows.length,
      sum: total,
      weighted: probability.size > 0 ? (total * chance) / 100 : null,
      rows: largest.slice(0, top),
    }
  })

  // A select keeps the config's order. Anything else is largest first.
  const ordered =
    field.type === 'select'
      ? groups
      : groups.toSorted(
          (a, b) => b.sum - a.sum || b.count - a.count || a.label.localeCompare(b.label),
        )

  return {
    groups: [
      ...ordered.filter((group) => group.value !== null),
      ...ordered.filter((group) => group.value === null && group.count > 0),
    ],
    count,
    sum,
    weighted:
      probability.size > 0 ? groups.reduce((all, group) => all + (group.weighted ?? 0), 0) : null,
  }
}

// ── Steps ─────────────────────────────────────────────────────────────────────

const values = z.union([z.string().transform((one) => [one]), z.array(z.string())])

/**
 * A step of a line: its name, and the values that put a record on it, by
 * "<object>.<field>": `{label: "Proposal", on: {"deals.stage": ["proposalSent", "revision"]}}`.
 */
export const stepSchema = z.object({
  label: z.string(),
  on: z.record(z.string(), values).catch({}),
})

export type Step = z.output<typeof stepSchema>

/** Values that end the line early, by "<object>.<field>", each with what to say: `{"deals.stage": {closedLost: "This deal was lost."}}`. */
export const stopsSchema = z.record(z.string(), z.record(z.string(), z.string())).catch({})

export type Stops = z.output<typeof stopsSchema>

export type StepState = {
  /** The step things stand at, or -1 when no record is on the line. */
  readonly at: number
  /** The last step was reached and nothing stopped it: every step is done. */
  readonly complete: boolean
  /** What to say of a line that ended early, or null. */
  readonly stopped: string | null
}

/**
 * Where records stand on a line of steps. The records are given in the order
 * the story goes (a deal, then the job it became): the last one that is on a
 * step says where things are, since it knows more than the ones before it.
 */
export function stepAt(
  steps: readonly Step[],
  records: readonly Row[],
  stops: Stops = {},
  objectKey = '_object',
): StepState {
  // What each record holds as "<object>.<field>", the latest record's first.
  const holds = records.toReversed().flatMap((record) =>
    Object.entries(record).flatMap(([field, value]) => {
      const said = z.string().safeParse(value)
      return said.success
        ? [{ key: `${textOf(record, objectKey)}.${field}`, value: said.data }]
        : []
    }),
  )

  const at =
    holds
      .map((one) =>
        steps.findIndex(
          (step) => Object.hasOwn(step.on, one.key) && step.on[one.key]?.includes(one.value),
        ),
      )
      .find((index) => index !== -1) ?? -1

  const [stopped = null] = holds.flatMap((one) => {
    const said = Object.hasOwn(stops, one.key) ? stops[one.key] : undefined
    return said && Object.hasOwn(said, one.value) ? [said[one.value] ?? ''] : []
  })

  return {
    at,
    complete: stopped === null && steps.length > 0 && at === steps.length - 1,
    stopped,
  }
}
