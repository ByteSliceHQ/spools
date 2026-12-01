import { z } from 'zod'

import { type CrmField, ident } from './field-types'
import { isFolderName } from './files'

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

/** What one portal may do with one object's records. Deny by default: a field not named is not there. */
const portalObjectSchema = z.object({
  /** Fields a member reads. `id`, `createdAt` and `updatedAt` always come with a record. */
  read: z.array(ident).default([]),
  /** Fields a member may set on a new record. Without it, members make none. */
  create: z.array(ident).optional(),
  /** Fields a member may change on a record. Without it, members change none. */
  update: z.array(ident).optional(),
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

  return issues
}
