/**
 * Roles (`roles` in crm.config.json): what someone does in the business, and
 * so what the CRM puts in front of them. A role changes what Home and the
 * sidebar show. It grants nothing and refuses nothing: every record is as
 * reachable as it was, by search, by link and by its list.
 *
 * Who holds which role is kept by email (`team_roles`, src/server/roles.ts),
 * set on the Team page by the people `access.admins` names. Pure and shared
 * by server and client.
 */
import { ownerFields } from './home'

type RoleHome = {
  create: boolean
  pipeline?: false | { owner?: string | string[]; team: boolean } | undefined
}

type Role = { label: string; hide: string[]; home?: RoleHome | undefined }

type RoleConfig = {
  roles?: Readonly<Record<string, Role>> | undefined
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
