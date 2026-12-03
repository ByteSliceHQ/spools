import { z } from 'zod'

import type { CrmField } from '../field-types'
import { type Condition, familyOf, type Filters } from '../filters'

/**
 * What a layout's `records` tool is asked, as the CRM's own filters: `where`
 * says "these fields equal these values" (`{stage: ["won", "ordering"], owner:
 * "@me"}`), which is all a layout's author should need to learn. Pure.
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

/** What a field is asked to equal: a value, any of a list, or `null` for "holds nothing". */
const whereValue = z.union([scalar, z.boolean(), z.null(), z.array(scalar).max(MAX_VALUES)])

/** `where` as a layout writes it: field keys and what each must hold. */
export const whereSchema = z.record(z.string(), whereValue)

export type Where = z.output<typeof whereSchema>

/** One field's condition, or none for a value that asks nothing. */
function conditionFor(key: string, field: CrmField, value: Where[string]): Condition | null {
  if (value === null) {
    return { field: key, op: 'empty' }
  }

  const family = familyOf(field)

  if (value === true || value === false) {
    return family === 'boolean' ? { field: key, op: value ? 'yes' : 'no' } : null
  }

  const list = [value].flat()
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
