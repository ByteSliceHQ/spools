/**
 * Roles (`roles` in crm.config.json): what someone does in the business, and
 * so what the CRM puts in front of them. A role changes what Home and the
 * sidebar show. With `access` it also says which objects the role may reach,
 * and the server enforces that (`objectAccess` below; src/server/object-access.ts).
 * Without `access` a role grants nothing and refuses nothing.
 *
 * Who holds which role is kept by email (`team_roles`, src/server/roles.ts),
 * set on the Team page by the people `access.admins` names. Pure and shared
 * by server and client.
 */
import type { ObjectAccess } from '../server/runtime/access'
import { ownerFields } from './home'

type RoleHome = {
  create: boolean
  pipeline?: false | { owner?: string | string[]; team: boolean } | undefined
}

/** What a role may reach (`access` on a role, or `access.default` for someone who holds none). */
type Access = { deny: readonly string[]; readOnly: true | readonly string[] }

type Role = {
  label: string
  hide: string[]
  home?: RoleHome | undefined
  access?: Access | undefined
}

type RoleConfig = {
  roles?: Readonly<Record<string, Role>> | undefined
  access?: { default?: Access | undefined } | undefined
  home?:
    | { create?: string | undefined; pipeline?: { owner: string | string[] } | undefined }
    | undefined
}

/** What Home is for one person, once their roles are taken together. */
type HomeForRoles = {
  /** Whether the New button is theirs. */
  create: boolean
  /** The owner fields that make a record theirs, or the whole team's; null when Home has no pipeline for them. */
  pipeline: { owners: string[]; team: boolean } | null
}

/** The roles of `named` that the config still has, in the config's order. */
export function heldRoles(config: RoleConfig, named: readonly string[]): string[] {
  return Object.keys(config.roles ?? {}).filter((key) => named.includes(key))
}

/**
 * What Home is for someone holding these roles. Someone with several gets
 * what any of them is given: a part of Home is left out only when every role
 * they hold leaves it out. Someone with none gets Home as the config has it.
 *
 * `owners` are the pipeline's owner fields that make a record theirs: the
 * union of what their roles name. `team` shows them everyone's instead.
 */
export function roleHome(config: RoleConfig, held: readonly string[]): HomeForRoles {
  const all = config.home?.pipeline ? ownerFields(config.home.pipeline.owner) : []
  const roles = heldRoles(config, held).flatMap((key) => config.roles?.[key] ?? [])
  const none = { create: config.home?.create !== undefined, pipeline: null }

  if (roles.length === 0) {
    return { ...none, pipeline: config.home?.pipeline ? { owners: all, team: false } : null }
  }

  const create = none.create && roles.some((role) => role.home?.create !== false)

  const shown = roles.flatMap((role) =>
    role.home?.pipeline === false ? [] : [role.home?.pipeline],
  )

  if (!config.home?.pipeline || shown.length === 0) {
    return { create, pipeline: null }
  }

  // A role that names no field counts every one of them.
  const named = new Set(shown.flatMap((p) => (p?.owner === undefined ? all : ownerFields(p.owner))))

  return {
    create,
    pipeline: {
      owners: all.filter((field) => named.has(field)),
      team: shown.some((p) => p?.team === true),
    },
  }
}

/**
 * The objects the sidebar leaves out for someone holding these roles: the
 * ones every role they hold hides. Someone with no role is shown them all.
 */
export function hiddenObjects(config: RoleConfig, held: readonly string[]): string[] {
  const roles = heldRoles(config, held).flatMap((key) => config.roles?.[key] ?? [])
  const [first, ...rest] = roles

  return first ? first.hide.filter((key) => rest.every((role) => role.hide.includes(key))) : []
}

/** Whether this email is one of the people who set roles (`access.admins`). */
export const isAdmin = (admins: readonly string[], email: string): boolean =>
  admins.some((admin) => admin.trim().toLowerCase() === email.trim().toLowerCase())

// Declared beside the server's use of it, whose module the package exports, so an app's route
// types can name it (the session carries one).
export type { ObjectAccess } from '../server/runtime/access'

/** Whether a config says anything about what roles reach: without it nobody's access is narrowed. */
export const usesObjectAccess = (config: RoleConfig): boolean =>
  config.access?.default !== undefined ||
  Object.values(config.roles ?? {}).some((role) => role.access !== undefined)

/** What one role (or the default) keeps from its holder, over these objects. */
const keptBy = (access: Access | undefined, objects: readonly string[]) => ({
  hidden: new Set(access?.deny ?? []),
  readOnly: new Set(access?.readOnly === true ? objects : (access?.readOnly ?? [])),
})

/**
 * Whether someone who reads `objectKey` may be kept from `to`: a role, the
 * no-role default (`access.default`) or the assistant (`assistant.deny`) that
 * denies `to` and not `objectKey`. A line on `objectKey`'s timeline must then
 * not name a record of `to` (src/server/service.ts): what is written there is
 * read by everyone who reads the record, and kept for good.
 */
export function deniedBeside(
  config: RoleConfig & { assistant?: { deny?: readonly string[] | undefined } | undefined },
  objectKey: string,
  to: string,
): boolean {
  const denies = [
    ...Object.values(config.roles ?? {}).map((role) => role.access?.deny ?? []),
    config.access?.default?.deny ?? [],
    config.assistant?.deny ?? [],
  ]

  return denies.some((deny) => deny.includes(to) && !deny.includes(objectKey))
}

/**
 * What someone holding these roles may not do. A person gets what any of their
 * roles allows: an object is hidden only when every role they hold denies it,
 * and read-only only when no role they hold may change it. A role without
 * `access` allows everything. Someone who holds no role gets `access.default`,
 * and without it everything, as before roles. Null when nothing is kept.
 */
export function objectAccess(
  config: RoleConfig,
  held: readonly string[],
  objects: readonly string[],
): ObjectAccess | null {
  if (!usesObjectAccess(config)) {
    return null
  }

  const roles = heldRoles(config, held).flatMap((key) => config.roles?.[key] ?? [])

  const kept =
    roles.length === 0
      ? [keptBy(config.access?.default, objects)]
      : roles.map((role) => keptBy(role.access, objects))

  const hidden = objects.filter((key) => kept.every((k) => k.hidden.has(key)))

  const readOnly = objects.filter(
    (key) => !hidden.includes(key) && kept.every((k) => k.hidden.has(key) || k.readOnly.has(key)),
  )

  return hidden.length === 0 && readOnly.length === 0 ? null : { hidden, readOnly }
}

/** What a role may do with an object, in words for the Team page: "edits", "reads only", "can't see". */
export function roleReach(role: Role, objectKey: string): 'edits' | 'reads' | 'hidden' {
  if (role.access?.deny.includes(objectKey)) {
    return 'hidden'
  }

  const readOnly = role.access?.readOnly
  return readOnly === true || readOnly?.includes(objectKey) ? 'reads' : 'edits'
}
