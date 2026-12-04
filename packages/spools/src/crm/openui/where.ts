import { z } from 'zod'

import type { CrmField } from '../field-types'
import { type Condition, familyOf, type Filters, isOp } from '../filters'

/**
 * What a layout's `records` and `summary` tools are asked, as the CRM's own
 * filters: `where` says "these fields equal these values" (`{stage: ["won",
 * "ordering"], owner: "@me"}`), which is most of what a layout's author needs
 * to learn. For what equality can't say, a field takes one of the list
 * filters' own questions instead: `{closeDate: {op: "inNext", value: 30}}`,
 * `{status: {op: "notIn", value: ["received"]}}` (the operators of each kind of
 * field are src/crm/filters.ts). Pure.
 *
 * The result goes through `cleanFilters` like every other filter, which drops
 * what the config doesn't allow, so nothing here needs to refuse.
 */

type ObjectLike = { readonly fields: Readonly<Record<string, CrmField>> }

const scalar = z.union([z.string(), z.number()])

/** The most fields one `where` names: a page's worth of conditions, as a saved view has. */
export const MAX_WHERE = 10

/** The most values one field is matched against. */
const MAX_VALUES = 50

/** One of the list filters' questions, asked of a field: `{op: "after", value: "2026-11-30"}`. */
const asked = z.strictObject({
  op: z.string().min(1).max(40),
  value: z.union([scalar, z.array(scalar).max(MAX_VALUES)]).optional(),
})

/** A value or a list of them, as the list a field is asked to equal any of. */
const equals = z.union([scalar.transform((one) => [one]), z.array(scalar)])

/** What a field is asked: to equal a value or any of a list, `null` for "holds nothing", or a question with an operator. */
const whereValue = z.union([scalar, z.boolean(), z.null(), z.array(scalar).max(MAX_VALUES), asked])

/** `where` as a layout writes it: field keys and what each must hold. */
export const whereSchema = z.record(z.string(), whereValue)

export type Where = z.output<typeof whereSchema>

/** One field's condition, or none for a value that asks nothing. */
function conditionFor(key: string, field: CrmField, value: Where[string]): Condition | null {
  if (value === null) {
    return { field: key, op: 'empty' }
  }

  // A question with its own operator. `cleanFilters` drops one the field can't be asked.
  const question = asked.safeParse(value)

  if (question.success) {
    const { op, value: about } = question.data

    if (!isOp(op)) {
      return null
    }

    return about === undefined ? { field: key, op } : { field: key, op, value: about }
  }

  const family = familyOf(field)

  if (value === true || value === false) {
    return family === 'boolean' ? { field: key, op: value ? 'yes' : 'no' } : null
  }

  const list = equals.safeParse(value).data ?? []
  const [first] = list

  if (first === undefined || family === 'boolean') {
    return null
  }

  switch (family) {
    case 'choice':
      return { field: key, op: 'in', value: list.map(String) }

    case 'links':
      return { field: key, op: 'anyOf', value: list.map(String) }

    case 'number': {
      const number = Number(first)
      return Number.isFinite(number) ? { field: key, op: 'eq', value: number } : null
    }

    case 'date':
      return { field: key, op: 'on', value: String(first) }

    default:
      return { field: key, op: 'is', value: String(first) }
  }
}

/** `where` as one group of conditions, every one of which a record must meet. */
export function whereFilters(obj: ObjectLike, where: Where | undefined): Filters {
  const conditions = Object.entries(where ?? {})
    .slice(0, MAX_WHERE)
    .flatMap(([key, value]) => {
      const field = Object.hasOwn(obj.fields, key) ? obj.fields[key] : undefined
      const condition = field ? conditionFor(key, field, value) : null
      return condition ? [condition] : []
    })

  return conditions.length > 0 ? [conditions] : []
}

/** The fields a `where` asks a question of with an operator, with the operator: what must not be dropped unsaid. */
export const whereQuestions = (where: Where | undefined): { field: string; op: string }[] =>
  Object.entries(where ?? {})
    .slice(0, MAX_WHERE)
    .flatMap(([field, value]) => {
      const question = asked.safeParse(value)
      return question.success ? [{ field, op: question.data.op }] : []
    })
