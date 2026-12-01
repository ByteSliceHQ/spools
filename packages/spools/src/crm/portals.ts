import { z } from 'zod'

import { type CrmField, ident } from './field-types'
import { isFolderName } from './files'
import { conditionList } from './rules'
import { ruleConditions } from './rules-schema'

/**
 * Portals: people who are not teammates (installation crews, clients,
 * vendors) reaching a narrow part of the CRM's records through a front end of
 * their own, which forwards each person's own sign-in token. Pure and shared:
 * what a portal is in crm.config.json, the checks `spools gen` and start-up
 * make, and which columns each portal may read and write.
 *
 * Enforced on the server (src/server/portals.ts for who is calling,
 * src/server/store/portal.ts for what they reach). See docs/portals.md.
 */

/**
 * Which records of an object a member reaches. Every portal object says, out
 * loud: `"all"` is every record of the object, and anything else ties a record
 * to the member.
 *
 * - `{ "member": "crew" }`: records whose relation field `crew` (to the
 *   portal's roster) is the member's own roster record;
 * - `{ "through": "job", "member": "crew" }`: records whose relation `job`
 *   leads to a record whose `crew` is the member (a time entry of a visit of
 *   theirs);
 * - `{ "through": "job" }` (no `member`): records whose relation `job` leads
 *   to a record the member reads of that object, whatever its own `rows`
 *   say there (a log line of any job in their reach). One hop: the object it
 *   leads to may not itself reach `through` without a `member`;
 * - `"where"` (the conditions hold) and `"unless"` (they don't), in the
 *   record rules' condition language (`equals`, `in`, `notIn`, `empty`, and
 *   `anyOf` groups): `{ "member": "crew", "unless": { "field": "stage",
 *   "in": ["complete", "cancelled"] } }`. Either may be given without
 *   `member`, for records that are the same for every member.
 *
 * One rule reaches records to read and to write alike. `{ "read": <rule>,
 * "write": <rule> }` says each: a member writes (changes, deletes, makes) only
 * records both rules reach, so the write rule narrows reading, never widens
 * it.
 *
 * A record out of reach is not there for the member: not read, counted,
 * changed, held, uploaded to or linked. A record a member makes is made in
 * their reach: the member field is set to them, and refused when it names
 * anyone else.
 */
const rowRuleSchema = z.union([
  z.literal('all'),
  z
    .strictObject({
      /** A relation field to the roster: on this object, or on the object `through` leads to. */
      member: ident.optional(),
      /**
       * A relation field of this object: to the object that holds `member`, or
       * without `member`, to an object whose records the member reads.
       */
      through: ident.optional(),
      /** Only records the conditions hold of. */
      where: ruleConditions.optional(),
      /** Only records the conditions don't hold of. */
      unless: ruleConditions.optional(),
    })
    .refine(
      (rows) =>
        rows.member !== undefined ||
        rows.through !== undefined ||
        rows.where !== undefined ||
        rows.unless !== undefined,
      {
        message:
          'say which records: "member", "through", "where" or "unless", or "all" for every record',
      },
    ),
])

const rowsSchema = z.union([
  rowRuleSchema,
  z.strictObject({
    /** The records a member reads. */
    read: rowRuleSchema,
    /** Of those, the records a member writes: changes, deletes and makes. */
    write: rowRuleSchema,
  }),
])

/** One rule of a portal object's `rows`: every record, or the records it picks out. */
export type PortalRowRule = z.output<typeof rowRuleSchema>

export type PortalRows = z.output<typeof rowsSchema>

/** A portal object's `rows` as its rule to read and its rule to write (the same rule when it says one). */
export const rowRules = (
  rows: PortalRows | undefined,
): { read: PortalRowRule; write: PortalRowRule } | undefined =>
  rows === undefined
    ? undefined
    : rows !== 'all' && 'read' in rows
      ? { read: rows.read, write: rows.write }
      : { read: rows, write: rows }

/** What one portal may do with one object's records. Deny by default: a field not named is not there. */
const portalObjectSchema = z.object({
  /** Which records members reach (`rowsSchema`). Required: a config must say, even when it is all of them. */
  rows: rowsSchema.optional(),
  /** Fields a member reads. `id`, `createdAt` and `updatedAt` always come with a record. */
  read: z.array(ident).default([]),
  /** Fields a member may set on a new record. Without it, members make none. */
  create: z.array(ident).optional(),
  /** Fields a member may change on a record. Without it, members change none. */
  update: z.array(ident).optional(),
  /**
   * Whether members delete records of the object: only records their `rows`
   * reach to write, never one its `lock` holds (or its parent's). Off unless
   * it says `true`.
   */
  delete: z.boolean().optional(),
  /**
   * Encrypted fields named in `read` on purpose. An encrypted field is refused
   * in `read` unless it is named here too: it is marked encrypted because it is
   * sensitive.
   */
  allowEncrypted: z.array(ident).optional(),
  /**
   * Folders inside a record's own folder (the object's `files.folders`) that
   * members may upload into and be given a link to a file in. Without it,
   * members reach no file of this object's records.
   */
  files: z
    .object({
      folders: z.array(z.string().refine(isFolderName, 'use a folder name')).min(1),
    })
    .optional(),
})

export const portalSchema = z.object({
  /** What the portal is called, in the server's log and the docs of the app. */
  label: z.string().trim().min(1).max(60),
  /**
   * The roster: the object whose records are the portal's members, and its
   * fields. `login` holds the sign-in provider's user id of the person a record
   * is; `active`, a boolean, must be true for them to be let in; `name` is what
   * the timeline calls them.
   */
  members: z.object({
    object: ident,
    login: ident,
    active: ident.optional(),
    name: ident.optional(),
    /**
     * A claim the sign-in provider holds about the login (`AuthUser.claims`, which the
     * business sets and the person can't) that must name the member's roster record by its
     * id: the provider says which record a login is, as well as the roster saying which login
     * a record is. Without it, members are found by the roster alone.
     */
    claim: z.string().trim().min(1).max(100).optional(),
  }),
  /** A role the sign-in provider (the `Roles` source) must say the person holds. */
  role: z.string().trim().min(1).max(64).optional(),
  objects: z.record(ident, portalObjectSchema),
  limits: z
    .object({
      /** Requests a minute for one member. */
      perMinute: z.number().int().min(1).max(100_000).default(120),
      /** Requests a minute for one member on routes marked `bucket: 'sync'` (offline queues catching up). */
      syncPerMinute: z.number().int().min(1).max(100_000).default(300),
      /** Failed sign-in checks a minute from one address, before it is refused without checking. */
      failuresPerMinute: z.number().int().min(1).max(100_000).default(30),
      /**
       * A circuit breaker for callers whose address can't be told (no `TRUST_PROXY`):
       * failed token checks a minute, all together, past which a bad token is 429
       * instead of 401. Counts only failed checks; a valid token is never refused by it.
       */
      verificationsPerMinute: z.number().int().min(1).max(1_000_000).default(6000),
      /** Uploads one member may start in any day. */
      uploadsPerDay: z.number().int().min(1).max(100_000).default(200),
      /** Megabytes one member may upload in any day, counted as each upload is started. */
      uploadMegabytesPerDay: z.number().int().min(1).max(100_000).default(2000),
    })
    .prefault({}),
})

export const portalsSchema = z.record(ident, portalSchema)

export type PortalConfig = z.output<typeof portalSchema>
export type PortalObjectRules = z.output<typeof portalObjectSchema>

/** What every record shows a member besides its portal's `read` fields. */
export const ALWAYS_READ = ['id', 'createdAt', 'updatedAt'] as const

/** The system columns a portal may name in `read` (never `createdBy`: it is a teammate's id). */
const READABLE_SYSTEM = new Set<string>(['createdAt', 'updatedAt'])

/**
 * The environment variable that names the origins of a portal's front ends:
 * `fieldCrew` reads `PORTAL_FIELD_CREW_ORIGINS`.
 */
export const portalOriginsVariable = (portalKey: string): string =>
  `PORTAL_${portalKey.replace(/([A-Z])/g, '_$1').toUpperCase()}_ORIGINS`

type ObjectLike = {
  readonly fields: Readonly<Record<string, CrmField>>
  readonly files?: { readonly folders: readonly string[] } | undefined
}

type ConfigLike = {
  readonly objects: Readonly<Record<string, ObjectLike>>
  readonly portals?: Readonly<Record<string, PortalConfig>> | undefined
}

/** One field's column on its object's table, or null for a field with none (a `relations` field). */
const columnOf = (key: string, field: CrmField | undefined): string | null => {
  if (!field) {
    return READABLE_SYSTEM.has(key) ? key : null
  }

  if (field.type === 'relations') {
    return null
  }

  return field.type === 'relation' ? `${key}Id` : key
}

/** Which columns of one object's table a portal reads and writes, and which relations it may follow. */
export type PortalColumns = {
  /** Empty when the portal reads none of the object's records. */
  readonly read: ReadonlySet<string>
  readonly create: ReadonlySet<string> | null
  readonly update: ReadonlySet<string> | null
  /** Whether members delete records of the object (`delete: true`), in their reach to write. */
  readonly delete: boolean
  /** Relation fields in `read`, by field key: the object each leads to. */
  readonly relations: ReadonlyMap<string, string>
}

/**
 * The columns a portal reaches on one object, or null when the object is not
 * in the portal at all. Field keys become columns: a relation `company` is the
 * column `companyId`.
 */
export function portalColumns(
  config: ConfigLike,
  portalKey: string,
  objectKey: string,
): PortalColumns | null {
  const portal = config.portals?.[portalKey]

  const rules =
    portal && Object.hasOwn(portal.objects, objectKey) ? portal.objects[objectKey] : undefined

  const obj = Object.hasOwn(config.objects, objectKey) ? config.objects[objectKey] : undefined

  if (!rules || !obj) {
    return null
  }

  const columns = (keys: readonly string[]) =>
    new Set(
      keys.flatMap((key) => {
        const column = columnOf(key, Object.hasOwn(obj.fields, key) ? obj.fields[key] : undefined)
        return column ? [column] : []
      }),
    )

  const relations = new Map<string, string>()

  for (const key of rules.read) {
    const field = Object.hasOwn(obj.fields, key) ? obj.fields[key] : undefined

    if (field?.type === 'relation') {
      relations.set(key, field.to)
    }
  }

  return {
    // An object whose `read` is empty is not read at all: not even its records' ids.
    read: rules.read.length > 0 ? new Set([...ALWAYS_READ, ...columns(rules.read)]) : new Set(),
    create: rules.create ? columns(rules.create) : null,
    update: rules.update ? columns(rules.update) : null,
    delete: rules.delete === true,
    relations,
  }
}

type Issue = { path: (string | number)[]; message: string }

/**
 * What is wrong with the config's portals, for the config schema's checks.
 * Every object and field they name must exist; an encrypted field is refused in
 * `read` unless `allowEncrypted` names it; `relations` fields aren't reachable
 * through a portal; the roster's `login` must be a plain text field members
 * can't write, `active` a boolean and `name` a text field.
 *
 * What can't be checked here: that no two roster records hold the same login.
 * Fields have no uniqueness rule, so the server refuses a login two records
 * hold (src/server/portals.ts) until the office fixes it.
 */
export function portalIssues(config: ConfigLike): Issue[] {
  const issues: Issue[] = []

  for (const [portalKey, portal] of Object.entries(config.portals ?? {})) {
    const at = (...path: (string | number)[]): (string | number)[] => [
      'portals',
      portalKey,
      ...path,
    ]

    const roster = Object.hasOwn(config.objects, portal.members.object)
      ? config.objects[portal.members.object]
      : undefined

    if (!roster) {
      issues.push({
        path: at('members', 'object'),
        message: `unknown object "${portal.members.object}"`,
      })
    } else {
      const field = (key: string) =>
        Object.hasOwn(roster.fields, key) ? roster.fields[key] : undefined

      const login = field(portal.members.login)

      if (!login || login.type !== 'text' || login.encrypted) {
        issues.push({
          path: at('members', 'login'),
          message: `"${portal.members.login}" must be a text field of ${portal.members.object}, not encrypted: it holds the sign-in provider's user id, and members are found by it`,
        })
      }

      if (portal.members.active !== undefined && field(portal.members.active)?.type !== 'boolean') {
        issues.push({
          path: at('members', 'active'),
          message: `"${portal.members.active}" must be a boolean field of ${portal.members.object}`,
        })
      }

      // Who a sign-in is, and whether they are let in, is the server's own code's to write: never a
      // teammate's form, a role, an import or the assistant's tools (`readonly`, src/crm/rules.ts).
      for (const key of [portal.members.login, portal.members.active]) {
        const guarded = key === undefined ? undefined : field(key)

        const right =
          key === portal.members.login ? guarded?.type === 'text' : guarded?.type === 'boolean'

        // A field of the wrong kind is said once, above.
        if (key !== undefined && guarded && right && guarded.readonly !== true) {
          issues.push({
            path: at('members', key === portal.members.login ? 'login' : 'active'),
            message: `"${key}" of ${portal.members.object} says who may sign in to the portal "${portalKey}": mark it "readonly", so only the server's own code writes it (no teammate, role, import or the assistant's tools)`,
          })
        }
      }

      const name = portal.members.name === undefined ? undefined : field(portal.members.name)

      if (portal.members.name !== undefined && (!name || !['text', 'email'].includes(name.type))) {
        issues.push({
          path: at('members', 'name'),
          message: `"${portal.members.name}" must be a text field of ${portal.members.object}`,
        })
      }

      // No portal may let a member change who a roster record signs in as, or whether it is active.
      for (const [otherKey, other] of Object.entries(config.portals ?? {})) {
        const rules = Object.hasOwn(other.objects, portal.members.object)
          ? other.objects[portal.members.object]
          : undefined

        for (const mode of ['create', 'update'] as const) {
          for (const key of rules?.[mode] ?? []) {
            if (key === portal.members.login || key === portal.members.active) {
              issues.push({
                path: ['portals', otherKey, 'objects', portal.members.object, mode],
                message: `"${key}" says who may sign in to the portal "${portalKey}": no portal may write it`,
              })
            }
          }
        }
      }
    }

    for (const [objectKey, rules] of Object.entries(portal.objects)) {
      const obj = Object.hasOwn(config.objects, objectKey) ? config.objects[objectKey] : undefined

      if (!obj) {
        issues.push({ path: at('objects', objectKey), message: `unknown object "${objectKey}"` })
        continue
      }

      for (const mode of ['read', 'create', 'update'] as const) {
        for (const [i, key] of (rules[mode] ?? []).entries()) {
          const field = Object.hasOwn(obj.fields, key) ? obj.fields[key] : undefined

          if (!field) {
            if (!(mode === 'read' && READABLE_SYSTEM.has(key))) {
              issues.push({
                path: at('objects', objectKey, mode, i),
                message: `unknown field "${key}" on ${objectKey}`,
              })
            }

            continue
          }

          if (field.type === 'relations') {
            issues.push({
              path: at('objects', objectKey, mode, i),
              message: `"${key}" holds many records, which a portal can't reach yet`,
            })
          }

          if (mode === 'read' && field.encrypted && !(rules.allowEncrypted ?? []).includes(key)) {
            issues.push({
              path: at('objects', objectKey, mode, i),
              message: `"${key}" is encrypted: name it in "allowEncrypted" too if members are really to read it`,
            })
          }
        }
      }

      issues.push(
        ...rowsIssues(config, portal, objectKey, rules, (...path) =>
          at('objects', objectKey, ...path),
        ),
      )

      for (const [i, key] of (rules.allowEncrypted ?? []).entries()) {
        const field = Object.hasOwn(obj.fields, key) ? obj.fields[key] : undefined

        if (!field?.encrypted || !rules.read.includes(key)) {
          issues.push({
            path: at('objects', objectKey, 'allowEncrypted', i),
            message: `"${key}" must be an encrypted field named in "read"`,
          })
        }
      }

      for (const [i, folder] of (rules.files?.folders ?? []).entries()) {
        if (!(obj.files?.folders ?? []).includes(folder)) {
          issues.push({
            path: at('objects', objectKey, 'files', 'folders', i),
            message: `"${folder}" is not one of ${objectKey}'s record folders (its "files.folders")`,
          })
        }
      }
    }
  }

  issues.push(...pinnedIssues(config))
  return issues
}

/** A field of an object, when it has one by that key. */
const fieldOf = (on: ObjectLike | undefined, key: string): CrmField | undefined =>
  on && Object.hasOwn(on.fields, key) ? on.fields[key] : undefined

/**
 * What is wrong with one portal object's `rows`: missing (every object must
 * say), a `member` that is no relation to the roster, a `through` that is no
 * relation of the object, a condition about a field the object doesn't have,
 * or a portal that lets members write the fields their reach hangs on (a
 * member would move a record to someone else).
 */
function rowsIssues(
  config: ConfigLike,
  portal: PortalConfig,
  objectKey: string,
  rules: PortalObjectRules,
  at: (...path: (string | number)[]) => (string | number)[],
): Issue[] {
  const rows = rules.rows

  if (rows === undefined) {
    return [
      {
        path: at('rows'),
        message: `say which ${objectKey} records members reach: "rows": "all" for every one, or { "member": "<relation to ${portal.members.object}>" } for their own`,
      },
    ]
  }

  if (rows === 'all') {
    return []
  }

  if ('read' in rows) {
    return [
      ...ruleIssues(config, portal, objectKey, rows.read, (...path) => at('rows', 'read', ...path)),
      ...ruleIssues(config, portal, objectKey, rows.write, (...path) =>
        at('rows', 'write', ...path),
      ),
    ]
  }

  return ruleIssues(config, portal, objectKey, rows, (...path) => at('rows', ...path))
}

/** What is wrong with one rule of a portal object's `rows` (`rowsIssues`). */
function ruleIssues(
  config: ConfigLike,
  portal: PortalConfig,
  objectKey: string,
  rows: PortalRowRule,
  at: (...path: (string | number)[]) => (string | number)[],
): Issue[] {
  if (rows === 'all') {
    return []
  }

  const issues: Issue[] = []
  const obj = Object.hasOwn(config.objects, objectKey) ? config.objects[objectKey] : undefined

  let holder = obj

  if (rows.through !== undefined) {
    const through = fieldOf(obj, rows.through)
    const target = through?.type === 'relation' ? through.to : undefined

    holder =
      target !== undefined && Object.hasOwn(config.objects, target)
        ? config.objects[target]
        : undefined

    if (!holder) {
      issues.push({
        path: at('through'),
        message: `"${rows.through}" must be a relation field of ${objectKey}`,
      })
    } else if (rows.member === undefined && target !== undefined) {
      // Without a member, the reach is what the member reads of the object it leads to: one hop.
      const there = Object.hasOwn(portal.objects, target) ? portal.objects[target]?.rows : undefined
      const read = rowRules(there)?.read

      if (read === undefined || portal.objects[target]?.read.length === 0) {
        issues.push({
          path: at('through'),
          message: `"${rows.through}" leads to ${target}, which members of this portal don't read: name ${target} in the portal with its own "rows" and "read"`,
        })
      } else if (read !== 'all' && read.through !== undefined && read.member === undefined) {
        issues.push({
          path: at('through'),
          message: `"${rows.through}" leads to ${target}, whose own "rows" go "through" again: a reach goes through one relation at most`,
        })
      }
    }
  }

  // A roster the config doesn't have is said once, of the roster.
  const rosterKnown = Object.hasOwn(config.objects, portal.members.object)

  if (rows.member !== undefined && rosterKnown && (rows.through === undefined || holder)) {
    const member = fieldOf(holder, rows.member)

    if (member?.type !== 'relation' || member.to !== portal.members.object) {
      issues.push({
        path: at('member'),
        message: `"${rows.member}" must be a relation field to ${portal.members.object} (the portal's roster)${rows.through === undefined ? ` on ${objectKey}` : ''}`,
      })
    }
  }

  for (const which of ['where', 'unless'] as const) {
    for (const [i, condition] of conditionList(rows[which]).entries()) {
      const field = fieldOf(obj, condition.field)

      if (!field || field.type === 'relations') {
        issues.push({
          path: at(which, i),
          message: `"${condition.field}" is not a field of ${objectKey} a condition can be about`,
        })
      }
    }
  }

  return issues
}

/**
 * What no portal may write, because a row rule (any portal's) hangs on it:
 * whoever could write it would move records into someone's reach.
 *
 * - The field a rule ties a record to the member by (`member`, or `through`)
 *   is changed by no portal. It is set on a new record only by a portal whose
 *   own rule on the object is the same tie, which sets it to its member
 *   (`ownRow` checks it): the same roster record, so the same person.
 * - The `member` field of the object a `through` leads to is changed by no
 *   portal, and set on a new record only by a portal whose own rule on that
 *   object is that field (which sets it to the member). Otherwise someone who
 *   re-points a job's crew gains every notice of that job.
 * - A field a rule's `where` or `unless` reads is set and changed by no other
 *   portal: a write there would put records into another portal's reach. The
 *   rule's own portal may when the rule also ties records to the member: a new
 *   record is checked against its conditions, and a change only reaches the
 *   member's own records, so it can only take one of theirs out of their own
 *   reach. Without a tie the records are the whole portal's shared pool, and
 *   one member changing such a field would take records out of every other
 *   member's reach: then no portal writes it, its own included.
 */
function pinnedIssues(config: ConfigLike): Issue[] {
  const issues: Issue[] = []
  const portals = Object.entries(config.portals ?? {})

  /** Refuses `field` of `objectKey` in the `mode` of every portal `refuses` says. */
  const pin = (
    objectKey: string,
    field: string,
    why: string,
    refuses: (portalKey: string, mode: 'create' | 'update') => boolean,
  ) => {
    for (const [otherKey, other] of portals) {
      const rules = Object.hasOwn(other.objects, objectKey) ? other.objects[objectKey] : undefined

      for (const mode of ['create', 'update'] as const) {
        for (const [i, key] of (rules?.[mode] ?? []).entries()) {
          if (key === field && refuses(otherKey, mode)) {
            issues.push({
              path: ['portals', otherKey, 'objects', objectKey, mode, i],
              message: `"${key}" ${why}: members can't ${mode === 'create' ? 'set' : 'change'} it`,
            })
          }
        }
      }
    }
  }

  /** The rules (reading, writing) a portal has for an object, without `"all"`. */
  const ruledOf = (portalKey: string, objectKey: string) => {
    const rules = rowRules(config.portals?.[portalKey]?.objects[objectKey]?.rows)
    return rules ? [rules.read, rules.write].filter((rule) => rule !== 'all') : []
  }

  for (const [portalKey, portal] of portals) {
    for (const objectKey of Object.keys(portal.objects)) {
      // The same rule twice (one `rows` for both) pins the same fields twice: once is enough.
      const ruled = [...new Set(ruledOf(portalKey, objectKey))]

      for (const rows of ruled) {
        pinRule(portalKey, objectKey, rows)
      }
    }
  }

  function pinRule(portalKey: string, objectKey: string, rows: Exclude<PortalRowRule, 'all'>) {
    const tie = rows.through ?? rows.member
    const whose = `says whose a ${objectKey} record is (the portal "${portalKey}"'s "rows")`

    if (tie !== undefined) {
      // A portal whose own rule on the object ties by the same field sets it to its own member on
      // a new record (`ownRow`): the same roster record, so the same person's reach.
      pin(objectKey, tie, whose, (other, mode) => {
        const sameTie = ruledOf(other, objectKey).some(
          (own) => own.member === rows.member && own.through === rows.through,
        )

        return mode === 'update' || !sameTie
      })
    }

    const via =
      rows.through === undefined ? undefined : config.objects[objectKey]?.fields[rows.through]

    if (rows.member !== undefined && via?.type === 'relation') {
      const target = via.to
      const field = rows.member

      pin(
        target,
        field,
        `says whose the ${objectKey} records of a ${target} record are (the portal "${portalKey}"'s "rows")`,
        (other, mode) => {
          const setsSelf = ruledOf(other, target).some(
            (own) => own.through === undefined && own.member === field,
          )

          return mode === 'update' || !setsSelf
        },
      )
    }

    const shared = rows.member === undefined

    for (const condition of [...conditionList(rows.where), ...conditionList(rows.unless)]) {
      pin(
        objectKey,
        condition.field,
        shared
          ? `decides which ${objectKey} records every member of the portal "${portalKey}" reaches, and its "rows" ties no record to a member, so one member writing it would take records out of every other member's reach`
          : `decides which ${objectKey} records the portal "${portalKey}" reaches`,
        (other) => other !== portalKey || shared,
      )
    }
  }

  return issues
}

/**
 * The fields whose values decide whether a record is in a member's reach:
 * `member` (or `through`) and every field a condition is about. For the
 * server's checks of a record a member makes.
 */
export const rowsFields = (rows: PortalRows | undefined): readonly string[] => {
  const rules = rowRules(rows)
  return rules ? [...new Set([...ruleFields(rules.read), ...ruleFields(rules.write)])] : []
}

/** The fields one rule of `rows` hangs on (`rowsFields`). */
const ruleFields = (rule: PortalRowRule): string[] =>
  rule === 'all'
    ? []
    : [
        ...(rule.through === undefined
          ? rule.member === undefined
            ? []
            : [rule.member]
          : [rule.through]),
        ...conditionList(rule.where).map((c) => c.field),
        ...conditionList(rule.unless).map((c) => c.field),
      ]
