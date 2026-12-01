import { Effect, Predicate } from 'effect'

import type { Actor } from '../crm/extensions'
import { portalColumns } from '../crm/portals'
import type { RuleRow } from '../crm/rules'
import { newRowChecks, type ReachMode, rowReach } from './portal-rows'
import type { RecordInput } from './records'
import { CurrentPortal, type PortalMember } from './runtime/access'
import { NotFound, portalRefused } from './runtime/errors'
import { portalBookkeeping } from './scopes'
import { crmConfig, objectTable } from './spool'
import type { CrmRecord, CrmValue } from './store/objects'
import { and, eq } from './store/query'
import { Store } from './store/store'
import type { CrmUser } from './users'

/**
 * What a portal member's writes and answers are, for the record layer
 * (records.ts, service.ts): which fields a write may set, who the timeline says
 * made it, and a record cut down to what the member reads. The store's own
 * guard (store/portal.ts) is underneath all of this; these say it first, in the
 * member's own terms (field keys, not columns), before any hook runs.
 */

/** Who a portal member is on the timeline and in `createdBy`: never a teammate's id. */
export const portalActorId = (member: PortalMember): string =>
  `portal:${member.portal}:${member.id}`

/** A portal member as the actor of a change: what hooks, automations and the timeline are told. */
export const portalActor = (member: PortalMember): NonNullable<Actor> => ({
  id: portalActorId(member),
  email: '',
  name: member.name,
})

/** A portal member as the uploader of a file (files.ts keeps uploads by person). */
export const portalUploader = (member: PortalMember): CrmUser => ({
  id: portalActorId(member),
  email: '',
  name: member.name,
})

const label = (member: PortalMember) =>
  crmConfig().portals?.[member.portal]?.label ?? `The portal "${member.portal}"`

/**
 * Refuses a write a portal member may not make, before anything is done about
 * it: an object their portal doesn't let them add to or change, or a field it
 * doesn't name in `create` or `update`. Values are keyed as a write is (a
 * relation as `<field>Id`). Nothing to check for anyone else.
 */
export const mustPortalWrite = Effect.fn('portals.mustPortalWrite')(function* (
  objectKey: string,
  values: RecordInput,
  mode: 'create' | 'update',
) {
  const member = yield* CurrentPortal

  if (!member) {
    return undefined
  }

  const columns = portalColumns(crmConfig(), member.portal, objectKey)
  const allowed = mode === 'create' ? columns?.create : columns?.update

  if (!allowed) {
    return yield* portalRefused(
      `${label(member)} can't ${mode === 'create' ? 'add to' : 'change'} ${objectKey}`,
    )
  }

  const refused = Object.entries(values).find(
    ([key, value]) => value !== undefined && !allowed.has(key),
  )

  return refused
    ? yield* portalRefused(`${label(member)} can't set ${objectKey}.${refused[0]}`)
    : undefined
})

/** Refuses a delete by a portal member: a member deletes nothing. */
/** Refuses a member's delete of an object their portal doesn't delete from (`delete: true`). */
export const mustPortalDelete = Effect.fn('portals.mustPortalDelete')(function* (
  member: PortalMember,
  objectKey: string,
) {
  return portalColumns(crmConfig(), member.portal, objectKey)?.delete === true
    ? undefined
    : yield* portalRefused(`${label(member)} can't delete ${objectKey}`)
})

export const mustNotBePortal = Effect.fn('portals.mustNotBePortal')(function* (what: string) {
  const member = yield* CurrentPortal

  return member ? yield* portalRefused(`${label(member)} can't ${what}`) : undefined
})

/** A related record as a row carries it: a record of fields, or nothing. */
const isRelated = (value: CrmValue): value is Record<string, CrmValue> =>
  value !== null &&
  !(value instanceof Date) &&
  !Array.isArray(value) &&
  !Predicate.isString(value) &&
  !Predicate.isNumber(value) &&
  !Predicate.isBoolean(value)

/**
 * A record as a portal member may be shown it: its id and times, the fields
 * its portal reads, and of a related record only what that record's object
 * lets the member read (nothing more than the relation's id when it lets them
 * read none). Applied to every record the record layer hands back to a member.
 */
export function projectRecord(
  member: PortalMember,
  objectKey: string,
  record: CrmRecord,
): CrmRecord {
  const config = crmConfig()
  const columns = portalColumns(config, member.portal, objectKey)
  const kept: Record<string, CrmValue> = {}

  for (const [key, value] of Object.entries(record)) {
    if (columns?.read.has(key)) {
      kept[key] = value
      continue
    }

    const to = columns?.relations.get(key)
    const there = to === undefined ? null : portalColumns(config, member.portal, to)

    if (there && there.read.size > 0 && isRelated(value)) {
      kept[key] = Object.fromEntries(
        Object.entries(value).filter(([column]) => there.read.has(column)),
      )
    }
  }

  return { ...kept, id: record.id, createdAt: record.createdAt, updatedAt: record.updatedAt }
}

// ── Which records a member reaches (`rows`, portal-rows.ts) ─────────────────

/** A value as the rules compare it: a scalar as it is, anything else (a list, a change of links) nothing. */
const isRuleScalar = <Value>(value: Value): value is Value & (string | number | boolean | Date) =>
  Predicate.isString(value) ||
  Predicate.isNumber(value) ||
  Predicate.isBoolean(value) ||
  value instanceof Date

/**
 * Whether a record is in a portal member's reach (`rows`). Asked as the record
 * layer's bookkeeping (the portal's fields lifted, the member's scope kept),
 * so it says the same for an object the member changes but doesn't read. A
 * record out of reach is "not found" to them.
 */
export const memberReaches = Effect.fn('portals.memberReaches')(function* (
  member: PortalMember,
  objectKey: string,
  id: string,
  mode: ReachMode = 'read',
) {
  const rule = rowReach(crmConfig(), member, objectKey, mode)
  const store = yield* Store

  const found = yield* portalBookkeeping(
    store.count(objectTable(objectKey), {
      where: { id },
      filter: rule === null ? undefined : and(eq('id', id), rule),
    }),
  )

  return found > 0
})

/** Whether a record is in the current portal member's reach: true for anyone who is not one. */
export const inMemberReach = Effect.fn('portals.inMemberReach')(function* (
  objectKey: string,
  id: string,
) {
  const member = yield* CurrentPortal
  return member ? yield* memberReaches(member, objectKey, id) : true
})

/**
 * Refuses a portal member's write that points a relation at a record they
 * don't reach: every relation value they set must lead to a record of an
 * object their portal names, in their `rows` there (their own roster record
 * always is). A record that isn't there and one that isn't theirs are the same
 * "not found", so a write tells nobody which ids exist. A many-records field
 * (`<field>Ids`) is no portal's to write. Nothing to check for anyone else.
 */
export const mustReachRelated = Effect.fn('portals.mustReachRelated')(function* (
  member: PortalMember,
  objectKey: string,
  values: RecordInput,
) {
  const obj = crmConfig().objects[objectKey]

  if (!obj) {
    return undefined
  }

  for (const [key, field] of Object.entries(obj.fields)) {
    if (field.type === 'relations' && values[`${key}Ids`] !== undefined) {
      return yield* portalRefused(`${label(member)} can't set ${objectKey}.${key}`)
    }

    const id = field.type === 'relation' ? values[`${key}Id`] : undefined

    if (field.type !== 'relation' || id === undefined || id === null || id === '') {
      continue
    }

    // Their own roster record is theirs to name, whatever the portal reads of the roster.
    if (field.to === member.objectKey && id === member.id) {
      continue
    }

    if (portalColumns(crmConfig(), member.portal, field.to) === null) {
      return yield* portalRefused(`${label(member)} reaches no ${field.to} record`)
    }

    if (!Predicate.isString(id) || !(yield* memberReaches(member, field.to, id))) {
      return yield* new NotFound({ what: 'Record' })
    }
  }

  return undefined
})

/**
 * A record a portal member makes, in their reach (`rows`): the member field
 * is set to them when they leave it out, and a value naming anyone else is
 * refused; a relation the reach goes through must lead to a record of theirs
 * (one that isn't is not found); the conditions must hold of what they send,
 * with the object's defaults for what they leave out. The values as they are
 * for anyone else.
 */
export const ownRow = Effect.fn('portals.ownRow')(function* (
  objectKey: string,
  values: RecordInput,
) {
  const member = yield* CurrentPortal

  if (!member) {
    return values
  }

  yield* mustReachRelated(member, objectKey, values)
  const config = crmConfig()
  const checks = newRowChecks(config, member, objectKey)

  const refused = portalRefused(
    `${label(member)} can't make a ${objectKey} record out of their reach`,
  )

  const obj = config.objects[objectKey]

  if (checks === null || !obj) {
    return yield* refused
  }

  let made: RecordInput = values

  for (const key of checks.sets) {
    const sent = values[key]

    if (sent === undefined || sent === null || sent === '') {
      made = { ...made, [key]: member.id }
    } else if (sent !== member.id) {
      return yield* refused
    }
  }

  for (const related of checks.related) {
    const id = values[related.column]

    if (!Predicate.isString(id) || id === '') {
      return yield* refused
    }

    const store = yield* Store

    const reached = yield* portalBookkeeping(
      store.count(objectTable(related.objectKey), {
        where: { id },
        filter: related.filter === null ? undefined : and(eq('id', id), related.filter),
      }),
    )

    if (reached === 0) {
      return yield* new NotFound({ what: 'Record' })
    }
  }

  const row: RuleRow = Object.fromEntries([
    ...Object.entries(obj.fields).flatMap(([key, field]) =>
      'default' in field && field.default !== undefined && isRuleScalar(field.default)
        ? [[key, field.default]]
        : [],
    ),
    ...Object.entries(made).flatMap(([key, value]) =>
      value !== null && value !== undefined && isRuleScalar(value) ? [[key, value]] : [],
    ),
  ])

  return checks.holds(row) ? made : yield* refused
})
