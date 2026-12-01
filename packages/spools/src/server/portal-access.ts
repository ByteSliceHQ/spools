import { Effect, Predicate } from 'effect'

import type { Actor } from '../crm/extensions'
import { portalColumns } from '../crm/portals'
import type { RecordInput } from './records'
import { CurrentPortal, type PortalMember } from './runtime/access'
import { portalRefused } from './runtime/errors'
import { crmConfig } from './spool'
import type { CrmRecord, CrmValue } from './store/objects'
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
