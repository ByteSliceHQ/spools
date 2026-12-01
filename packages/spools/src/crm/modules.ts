import { z } from 'zod'

import {
  type Column,
  defineTable,
  type Table,
  type TableOf,
  type TableSpec,
} from '../server/store/table'
import type { crmConfigSchema } from './config-schema'
import type { Extensions } from './extensions'
import { tableName } from './naming'

/**
 * Modules: feature sets that plug into a Spool. A module is a package (or a
 * folder) built only from the framework's public APIs. It contributes a part
 * of the config (objects, fields on objects others own, roles, guides,
 * automations), server code (hooks, handlers, run targets, integrations,
 * networks), private tables, settings of its own in crm.config.json, and, from
 * its browser half (src/crm/ui/slots.tsx), panels and sidebar entries.
 *
 * An app lists the modules it uses in src/spool.server.ts, in order:
 *
 *   defineSpool({ crm, extensions, modules: [approvals], ... })
 *
 * How the parts are put together, and what is refused, is src/crm/compose.ts.
 * See docs/modules.md.
 */

// ── What a module's part of the config is ───────────────────────────────────

type ConfigInput = z.input<typeof crmConfigSchema>

/** An object, as crm.config.json describes one. */
export type ObjectInput = ConfigInput['objects'][string]
/** A field, as crm.config.json describes one. */
export type FieldInput = ObjectInput['fields'][string]
/** An action on an object's records. */
export type ActionInput = NonNullable<ObjectInput['actions']>[number]
/** A role (`roles` in crm.config.json). */
export type RoleInput = NonNullable<ConfigInput['roles']>[string]
/** A guide, or `false` to turn a built-in one off. */
export type GuideInput = NonNullable<ConfigInput['guides']>[string]
/** An automation: what runs when records of an object change. */
export type AutomationInput = NonNullable<ConfigInput['automations']>[number]
/** A portal (`portals` in crm.config.json): people who are not teammates, through a front end (docs/portals.md). */
export type PortalInput = NonNullable<ConfigInput['portals']>[string]

/**
 * What a module adds to an object someone else defines: the app, or another
 * module listed before or after it. Each field key and action id must be new
 * on that object.
 */
export type ObjectExtension = {
  /** Fields may carry the record rules' flags (`immutable`, `readonly`, `audit`, `untrusted`). */
  readonly fields?: Readonly<Record<string, FieldInput>>
  readonly actions?: readonly ActionInput[]
  /**
   * Uniqueness rules on the object (src/crm/rules.ts), over the fields this
   * module adds or the object's own. Each needs a name no other rule on the
   * object has: a clash is refused, naming both.
   */
  readonly unique?: NonNullable<ObjectInput['unique']>
}

/** A module's part of the config. Every key is checked with the rest of the config. */
export type ModuleConfig = {
  /** Objects of the module's own, by key. */
  readonly objects?: Readonly<Record<string, ObjectInput>>
  /** Fields and actions added to objects the module doesn't define, by the object's key. */
  readonly extend?: Readonly<Record<string, ObjectExtension>>
  readonly roles?: Readonly<Record<string, RoleInput>>
  readonly guides?: Readonly<Record<string, GuideInput>>
  /** Run after the automations of modules listed before it, and before the app's own. */
  readonly automations?: readonly AutomationInput[]
  /**
   * Portals the module ships, by key: checked with the rest of the composed
   * config, so a portal may name the app's objects and the module's alike.
   */
  readonly portals?: Readonly<Record<string, PortalInput>>
  /**
   * Objects the tool API never reaches (`assistant.deny`): added to the app's,
   * and every other module's. An object's own `unique`, `lock`, `appendOnly`
   * and `signals`, field flags and a role's `access` come with `objects`,
   * `extend` and `roles` as the config has them.
   */
  readonly assistant?: { readonly deny?: readonly string[] }
}

// ── Settings ────────────────────────────────────────────────────────────────

/** A value crm.config.json can hold. */
export type Json = z.infer<ReturnType<typeof z.json>>

/**
 * A module's settings: `modules.<name>` in crm.config.json, checked with the
 * module's own Zod schema when the Spool is defined (and by `spools gen`). The
 * schema goes into crm.config.schema.json, so an editor knows it too.
 */
export type ModuleSettings<Name extends string = string, Output = unknown> = {
  readonly module: Name
  /** The settings' JSON Schema, for crm.config.schema.json. */
  readonly jsonSchema: () => Readonly<Record<string, Json>>
  /** Checks what crm.config.json holds for the module: the settings, or what is wrong with them. */
  readonly check: (
    input: Json | undefined,
  ) => { ok: true; value: Output } | { ok: false; problem: string }
  /**
   * This Spool's settings for the module, from server code. Throws when the
   * module isn't one of the Spool's: a bug in whoever called it.
   */
  readonly read: () => Output
}

declare global {
  /** Installed by src/server/spool.ts: each module's settings as crm.config.json has them. Read by `ModuleSettings.read`. */
  var spoolsModuleSettings: ReadonlyMap<string, Json | undefined> | undefined
}

/**
 * Declares a module's settings. Pass the result to `defineModule` as `settings`,
 * and read them from the module's server code with `settings.read()`.
 *
 *   export const settings = defineModuleSettings('approvals', z.object({ threshold: z.number().default(5000) }).default({}))
 */
export function defineModuleSettings<const Name extends string, Schema extends z.ZodType>(
  module: Name,
  schema: Schema,
): ModuleSettings<Name, z.output<Schema>> {
  // Parsed once for each set of settings the process has been given (tests define several Spools).
  const parsed = new WeakMap<ReadonlyMap<string, Json | undefined>, z.output<Schema>>()

  const check = (input: Json | undefined) => {
    const result = schema.safeParse(input)

    return result.success
      ? { ok: true as const, value: result.data }
      : { ok: false as const, problem: z.prettifyError(result.error) }
  }

  return {
    module,
    jsonSchema: () => {
      const made = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' })
      const { $schema: _version, ...rest } = jsonObject.parse(made)
      return rest
    },
    check,
    read: () => {
      const installed = globalThis.spoolsModuleSettings

      if (!installed || !installed.has(module)) {
        throw new Error(
          `The module "${module}" is not one of this Spool's. List it in "modules" in src/spool.server.ts.`,
        )
      }

      const known = parsed.get(installed)

      if (known !== undefined) {
        return known
      }

      const result = check(installed.get(module))

      if (!result.ok) {
        throw new Error(`crm.config.json modules.${module}: ${result.problem}`)
      }

      parsed.set(installed, result.value)
      return result.value
    },
  }
}

const jsonObject = z.record(z.string(), z.json())

// ── Private tables ──────────────────────────────────────────────────────────

/**
 * A table a module keeps for itself: not a CRM object, so it has no page, no
 * hooks or automations, isn't searched and isn't reachable by the assistant's
 * tool API. It has no record scope: in a Spool with scopes it is a shared
 * table, as an adapter's are. Its name and model start with the module's, so
 * two modules can't collide. A module reads and writes it through
 * `moduleTables` in `@swirls/spools/extensions`.
 */
export type ModuleTable<Name extends string = string, Row = unknown, Insert = unknown> = Table<
  Row,
  Insert
> & {
  readonly module: Name
}

/**
 * Describes one of a module's private tables. `name` and `model` are the
 * module's own: they are kept as `<module>_<name>` and `<Module><Model>`
 * ("approvals" + "decisions" is the table `approvals_decisions`, model
 * `ApprovalsDecision`).
 *
 *   export const Decisions = moduleTable('approvals', {
 *     model: 'Decision',
 *     name: 'decisions',
 *     columns: { id: table.id(), createdAt: table.createdAt(), requestId: table.text() },
 *   })
 */
export function moduleTable<const Name extends string, const C extends Record<string, Column>>(
  module: Name,
  spec: Omit<TableSpec<C>, 'scope'>,
): TableOf<C> & { readonly module: Name } {
  const made = defineTable({
    ...spec,
    model: `${module.charAt(0).toUpperCase()}${module.slice(1)}${spec.model}`,
    name: `${tableName(module)}_${spec.name}`,
  })

  return { ...made, module }
}

// ── Pages and endpoints ─────────────────────────────────────────────────────

/**
 * A page or endpoint a module has, which the app mounts with a small route
 * file, as it does the framework's own. `spools modules` lists the files a
 * Spool's modules expect and says which are missing, with what to put in them.
 */
export type RouteClaim = {
  /** `page` mounts route options (`createFileRoute(path)(options)`); `endpoint` mounts handlers (`{ server: { handlers } }`). */
  readonly kind: 'page' | 'endpoint'
  /** The route's path as TanStack Router names it: "/_crm/approvals", "/api/approvals/$id". */
  readonly path: `/${string}`
  /** The route file, from the app's folder: "src/routes/_crm/approvals.tsx". */
  readonly file: `src/routes/${string}`
  /** Where the route file imports it from, e.g. "@acme/spools-approvals/pages". */
  readonly from: string
  /** The name it is exported as. */
  readonly export: string
  /**
   * For an endpoint made with `portalRoute`: the portal it serves, by key. The
   * composed config must have that portal, and `spools modules` says which
   * portal each endpoint is for.
   */
  readonly portal?: string
}

// ── The module ──────────────────────────────────────────────────────────────

/** The keys of a keyed part of a module's config, as override paths. */
type Keys<T> = Extract<keyof NonNullable<T>, string>

type FieldPaths<E> = {
  [
    O in Keys<E>
  ]: `objects.${O}.fields.${Keys<NonNullable<E>[O] extends ObjectExtension ? NonNullable<E>[O]['fields'] : never>}`
}[Keys<E>]

/** What an app may override of a module's config, when the compiler can see it. */
export type ConfigPathsOf<C extends ModuleConfig> =
  | `objects.${Keys<C['objects']>}`
  | FieldPaths<C['extend']>
  | `roles.${Keys<C['roles']>}`
  | `guides.${Keys<C['guides']>}`
  | `portals.${Keys<C['portals']>}`

/** What an app may override of a module's config made from its settings: any key, checked when the Spool is defined. */
type AnyConfigPath =
  | `objects.${string}`
  | `objects.${string}.fields.${string}`
  | `roles.${string}`
  | `guides.${string}`
  | `portals.${string}`

/** What an app may override of a module's code (checked when the Spool is defined). */
export type CodePath =
  | `handlers.${string}`
  | `runTargets.${string}`
  | `integrations.${string}`
  | `marketing.posts.${string}`
  | `marketing.ads.${string}`
  | 'marketing.canManage'
  | 'email'
  | 'roles'
  | 'scopes'
  | 'files.location'

/**
 * A module, as `defineModule` makes it: what `defineSpool` puts together.
 * `Paths` are what an app may override (`ConfigPathsOf`, `CodePath`); it is there for
 * the compiler only.
 */
export type SpoolModule<Name extends string = string, Paths extends string = string> = {
  readonly name: Name
  readonly label: string
  readonly settings: ModuleSettings<Name> | undefined
  /** The module's part of the config, for its settings (already checked). */
  readonly configFor: (settings: Json | undefined) => ModuleConfig
  readonly extensions: Extensions
  readonly tables: readonly ModuleTable<Name>[]
  readonly routes: readonly RouteClaim[]
  /** Types only. */
  readonly overridable?: readonly Paths[]
}

/** A module that gives no config: it lets an app override nothing of it. */
type NoConfig = { readonly objects?: undefined }

/** What `defineModule` is given, whichever way the module gives its config. */
export type ModuleDefinition<Name extends string, Settings> = {
  /**
   * The module's name: camelCase, as an object key. It is the key of its
   * settings (`modules.<name>` in crm.config.json) and the start of its
   * tables' names, and it names the module in every message.
   */
  readonly name: Name
  /** What the module is called, as staff read it. */
  readonly label: string
  readonly settings?: ModuleSettings<Name, Settings>
  /** Hooks, handlers, run targets, integrations, networks: as in src/app/extensions.ts. */
  readonly extensions?: Extensions
  readonly tables?: readonly ModuleTable<Name>[]
  readonly routes?: readonly RouteClaim[]
}

/** A module whose part of the config is fixed. */
type WithConfig<C extends ModuleConfig> = {
  /** The module's part of the config. */
  readonly config?: C
  readonly configure?: never
}

/** A module whose part of the config follows from its settings. */
type WithConfigure<Settings> = {
  readonly config?: never
  /**
   * The module's part of the config as a function of its settings, for a
   * module whose objects depend on them (which object it adds a field to).
   * Needs `settings`.
   */
  readonly configure: (settings: Settings) => ModuleConfig
}

/** A module name is an object key's shape: it becomes a table prefix and a key in crm.config.json. */
const moduleName = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]*$/, 'a module name is camelCase, e.g. "timeTracking"')

/**
 * Makes a module. The compiler checks its config against the config's
 * contract, and that its settings and tables are its own (`moduleTable` and
 * `defineModuleSettings` with the same name). What an app may name in
 * `overrides` follows from its config.
 *
 *   export const approvals = defineModule({ name: 'approvals', label: 'Approvals', settings, configure, extensions, tables })
 */
export function defineModule<
  const Name extends string,
  const C extends ModuleConfig = NoConfig,
  Settings = undefined,
>(
  definition: ModuleDefinition<Name, Settings> & WithConfig<C>,
): SpoolModule<Name, ConfigPathsOf<C> | CodePath>

export function defineModule<const Name extends string, Settings>(
  definition: ModuleDefinition<Name, Settings> & WithConfigure<Settings>,
): SpoolModule<Name, AnyConfigPath | CodePath>

export function defineModule<const Name extends string, Settings>(
  definition: ModuleDefinition<Name, Settings> & {
    readonly config?: ModuleConfig
    readonly configure?: (settings: Settings) => ModuleConfig
  },
): SpoolModule<Name> {
  const named = moduleName.safeParse(definition.name)

  if (!named.success) {
    throw new Error(`Module "${definition.name}": ${named.error.issues[0]?.message ?? 'bad name'}`)
  }

  for (const table of definition.tables ?? []) {
    if (table.module !== definition.name) {
      throw new Error(
        `Module "${definition.name}" lists the table "${table.name}", which is module "${table.module}"'s.`,
      )
    }
  }

  const { config, configure, settings } = definition

  if (config !== undefined && configure !== undefined) {
    throw new Error(`Module "${definition.name}" has both "config" and "configure"; give one.`)
  }

  if (configure !== undefined && settings === undefined) {
    throw new Error(
      `Module "${definition.name}" configures itself from settings it doesn't declare.`,
    )
  }

  const configFor = (input: Json | undefined): ModuleConfig => {
    if (configure === undefined || settings === undefined) {
      return config ?? {}
    }

    const checked = settings.check(input)

    if (!checked.ok) {
      throw new Error(`crm.config.json modules.${definition.name}: ${checked.problem}`)
    }

    return configure(checked.value)
  }

  return {
    name: definition.name,
    label: definition.label,
    settings,
    configFor,
    extensions: definition.extensions ?? {},
    tables: definition.tables ?? [],
    routes: definition.routes ?? [],
  }
}
