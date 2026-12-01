import type { CrmField } from '../crm/field-types'
import { type PortalConfig, type PortalRowRule, rowRules } from '../crm/portals'
import {
  conditionsHold,
  foldConditions,
  type RuleCondition,
  type RuleConditions,
  type RuleRow,
  valueKey,
} from '../crm/rules'
import type { PortalMember } from './runtime/access'
import { and, eq, isNull, not, notNull, oneOf, or, type Predicate, some } from './store/query'

/**
 * Which records of an object a portal member reaches (`rows` in a portal's
 * config, src/crm/portals.ts), as a store condition. Pure: the store's portal
 * guard (store/portal.ts) narrows every read, count, change, delete and hold
 * of a member's with it, and the record layer checks a record a member makes
 * against the same rules (portal-access.ts `ownRow`, `newRowChecks` here).
 *
 * A portal object's `rows` is one rule for reading and writing, or
 * `{ read, write }`. What a member may write is what both rules reach: the
 * write rule narrows the read rule, and never widens it.
 */

type ObjectLike = { readonly fields: Readonly<Record<string, CrmField>> }

type ConfigLike = {
  readonly objects: Readonly<Record<string, ObjectLike>>
  readonly portals?: Readonly<Record<string, PortalConfig>> | undefined
}

/** Reading (and counting, and following a relation to), or writing (changing, deleting). */
export type ReachMode = 'read' | 'write'

/** A condition no row meets: what an object the portal says nothing of reaches. */
export const NO_ROWS: Predicate = isNull('id')

const objectOf = (config: ConfigLike, objectKey: string) =>
  Object.hasOwn(config.objects, objectKey) ? config.objects[objectKey] : undefined

/** The portal's `rows` for an object, or undefined when the object is not in the portal or doesn't say. */
export function portalRowsOf(config: ConfigLike, member: PortalMember, objectKey: string) {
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

  if ('in' in condition) {
    return and(notNull(column), oneOf(column, condition.in))
  }

  // Empty holds none of the values.
  if ('notIn' in condition) {
    return not(and(notNull(column), oneOf(column, condition.notIn)))
  }

  const empty = TEXTUAL.has(field?.type ?? '') ? or(isNull(column), eq(column, '')) : isNull(column)
  return condition.empty ? empty : not(empty)
}

/** Conditions as one store condition, or null when there are none. */
const conditionsOf = (obj: ObjectLike, conditions: RuleConditions | undefined): Predicate | null =>
  foldConditions<Predicate>(conditions, {
    one: (c) => conditionOf(obj, c),
    all: (parts) => and(...parts),
    any: (parts) => or(...parts),
  })

/** Both conditions; null is every row. */
const both = (a: Predicate | null, b: Predicate | null): Predicate | null =>
  a === null ? b : b === null ? a : and(a, b)

/** The object a relation field of `obj` leads to, when it is one. */
const relationTarget = (obj: ObjectLike, field: string): string | undefined => {
  const relation = Object.hasOwn(obj.fields, field) ? obj.fields[field] : undefined
  return relation?.type === 'relation' ? relation.to : undefined
}

/**
 * One rule's condition. `through` without `member` reaches the records whose
 * relation leads to a record the member reads of the object it leads to,
 * whatever that object's own rule is: one hop only, so a rule there that goes
 * `through` again without a member (the config's checks refuse it) reaches
 * nothing.
 */
function ruleReach(
  config: ConfigLike,
  member: PortalMember,
  obj: ObjectLike,
  rule: PortalRowRule,
  hops: number,
): Predicate | null {
  if (rule === 'all') {
    return null
  }

  const parts: Predicate[] = []

  if (rule.member !== undefined) {
    const mine = eq(`${rule.member}Id`, member.id)
    parts.push(rule.through === undefined ? mine : some(rule.through, mine))
  } else if (rule.through !== undefined) {
    const target = relationTarget(obj, rule.through)

    if (target === undefined || hops > 0) {
      return NO_ROWS
    }

    const there = reachOf(config, member, target, 'read', hops + 1)
    parts.push(some(rule.through, there ?? undefined))
  }

  const where = conditionsOf(obj, rule.where)

  if (where !== null) {
    parts.push(where)
  }

  const unless = conditionsOf(obj, rule.unless)

  if (unless !== null) {
    parts.push(not(unless))
  }

  return parts.length === 1 && parts[0] ? parts[0] : and(...parts)
}

function reachOf(
  config: ConfigLike,
  member: PortalMember,
  objectKey: string,
  mode: ReachMode,
  hops: number,
): Predicate | null {
  const rules = rowRules(portalRowsOf(config, member, objectKey))
  const obj = objectOf(config, objectKey)

  if (rules === undefined || !obj) {
    return NO_ROWS
  }

  const read = ruleReach(config, member, obj, rules.read, hops)
  return mode === 'read' ? read : both(read, ruleReach(config, member, obj, rules.write, hops))
}

/**
 * The condition every record a member reaches of an object meets, to read
 * (`read`, the default) or to write (`write`: the read rule and the write
 * rule both), or null when they reach every record. An object whose `rows`
 * is missing (the config's checks refuse that) reaches none.
 */
export const rowReach = (
  config: ConfigLike,
  member: PortalMember,
  objectKey: string,
  mode: ReachMode = 'read',
): Predicate | null => reachOf(config, member, objectKey, mode, 0)

/**
 * What a record a member makes must be, to be in their reach to read and to
 * write: what the record layer (`ownRow`) and the store's guard (`mustOwn`)
 * both check, each in its own way.
 *
 * - `sets`: relation columns that must be the member's own roster record (the
 *   record layer sets them when they are left out);
 * - `related`: a relation column whose record must exist and meet `filter`
 *   (null: any record), for a `through`;
 * - `holds`: whether the conditions hold of the row's own values.
 *
 * Null when the object is not in the portal or doesn't say (no record of it
 * may be made).
 */
export type NewRowChecks = {
  readonly sets: readonly string[]
  readonly related: readonly {
    readonly column: string
    readonly objectKey: string
    readonly filter: Predicate | null
  }[]
  readonly holds: (row: RuleRow) => boolean
}

export function newRowChecks(
  config: ConfigLike,
  member: PortalMember,
  objectKey: string,
): NewRowChecks | null {
  const rules = rowRules(portalRowsOf(config, member, objectKey))
  const obj = objectOf(config, objectKey)

  if (rules === undefined || !obj) {
    return null
  }

  const sets: string[] = []
  const related: { column: string; objectKey: string; filter: Predicate | null }[] = []
  const ruled: Exclude<PortalRowRule, 'all'>[] = []

  for (const rule of [rules.read, rules.write]) {
    if (rule === 'all') {
      continue
    }

    ruled.push(rule)

    if (rule.through === undefined) {
      if (rule.member !== undefined) {
        sets.push(`${rule.member}Id`)
      }

      continue
    }

    const target = relationTarget(obj, rule.through)

    if (target === undefined) {
      return { sets, related, holds: () => false }
    }

    related.push({
      column: `${rule.through}Id`,
      objectKey: target,
      filter:
        rule.member === undefined
          ? reachOf(config, member, target, 'read', 1)
          : eq(`${rule.member}Id`, member.id),
    })
  }

  return {
    sets: [...new Set(sets)],
    related,
    holds: (row) =>
      ruled.every(
        (rule) =>
          conditionsHold(obj, rule.where, row) &&
          (rule.unless === undefined || !conditionsHold(obj, rule.unless, row)),
      ),
  }
}
