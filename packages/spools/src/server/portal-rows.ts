import type { CrmField } from '../crm/field-types'
import type { PortalConfig, PortalRows } from '../crm/portals'
import { conditionList, type RuleCondition, type RuleConditions, valueKey } from '../crm/rules'
import type { PortalMember } from './runtime/access'
import { and, eq, isNull, not, notNull, or, type Predicate, some } from './store/query'

/**
 * Which records of an object a portal member reaches (`rows` in a portal's
 * config, src/crm/portals.ts), as a store condition. Pure: the store's portal
 * guard (store/portal.ts) narrows every read, count, change and hold of a
 * member's with it, and the record layer checks a record a member makes
 * against the same rule (portal-access.ts `ownRow`).
 */

type ObjectLike = { readonly fields: Readonly<Record<string, CrmField>> }

type ConfigLike = {
  readonly objects: Readonly<Record<string, ObjectLike>>
  readonly portals?: Readonly<Record<string, PortalConfig>> | undefined
}

/** A condition no row meets: what an object the portal says nothing of reaches. */
export const NO_ROWS: Predicate = isNull('id')

/** The portal's `rows` for an object, or undefined when the object is not in the portal or doesn't say. */
export function portalRowsOf(
  config: ConfigLike,
  member: PortalMember,
  objectKey: string,
): PortalRows | undefined {
  const portal = config.portals?.[member.portal]

  const rules =
    portal && Object.hasOwn(portal.objects, objectKey) ? portal.objects[objectKey] : undefined

  return rules?.rows
}

/** The types whose empty value may be text with nothing in it, as well as nothing at all. */
const TEXTUAL = new Set(['text', 'longtext', 'email', 'phone', 'url', 'select'])

/** One rule condition as a store condition: true or false of every row, never unknown. */
function conditionOf(obj: ObjectLike, condition: RuleCondition): Predicate {
  const column = valueKey(obj, condition.field)
  const field = Object.hasOwn(obj.fields, condition.field) ? obj.fields[condition.field] : undefined

  if ('equals' in condition) {
    return and(notNull(column), eq(column, condition.equals))
  }

  const empty = TEXTUAL.has(field?.type ?? '') ? or(isNull(column), eq(column, '')) : isNull(column)
  return condition.empty ? empty : not(empty)
}

const allOf = (obj: ObjectLike, conditions: RuleConditions | undefined): Predicate[] =>
  conditionList(conditions).map((c) => conditionOf(obj, c))

/**
 * The condition every record a member reaches of an object meets, or null
 * when they reach every record (`"all"`). An object whose `rows` is missing
 * (the config's checks refuse that) reaches none.
 */
export function rowReach(
  config: ConfigLike,
  member: PortalMember,
  objectKey: string,
): Predicate | null {
  const rows = portalRowsOf(config, member, objectKey)
  const obj = Object.hasOwn(config.objects, objectKey) ? config.objects[objectKey] : undefined

  if (rows === 'all') {
    return null
  }

  if (rows === undefined || !obj) {
    return NO_ROWS
  }

  const parts: Predicate[] = []

  if (rows.member !== undefined) {
    const mine = eq(`${rows.member}Id`, member.id)
    parts.push(rows.through === undefined ? mine : some(rows.through, mine))
  }

  parts.push(...allOf(obj, rows.where))

  const unless = allOf(obj, rows.unless)

  if (unless.length > 0) {
    parts.push(not(and(...unless)))
  }

  return parts.length === 1 && parts[0] ? parts[0] : and(...parts)
}
