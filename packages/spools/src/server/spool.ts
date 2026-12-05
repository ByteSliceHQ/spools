import {
  composeConfig,
  composeExtensions,
  looseConfig,
  moduleNameClashes,
  Overrides,
  readLoose,
  tableClashes,
} from '../core/compose'
import { type SpoolConfig, spoolConfigSchema } from '../core/config-schema'
import type { Extensions } from '../core/extensions'
import { type Feature, FEATURE_LABELS, featureHint } from '../core/features'
import type { Json, ModuleConfig, ModuleSettings, SpoolModule } from '../core/modules'
import type { FrontEnd } from './front-end'
import type { Adapter } from './runtime/adapter'
import type { AgentsAdapter } from './runtime/agents'
import type { AuthAdapter } from './runtime/auth'
import type { EmailAdapter } from './runtime/email'
import type { FilesAdapter } from './runtime/files'
import type { RateLimitAdapter } from './runtime/rate-limit'
import type { VaultAdapter } from './runtime/vault'
import { linkTables, type ObjectTable, objectTables } from './store/objects'
import type { StoreAdapter } from './store/store'
import type { AnyTable } from './store/table'
import { systemTables, systemTablesWith } from './store/tables'

/**
 * A Spool: one business's Spool, put together from its config, its own code and
 * the adapters it runs on. An app makes one in `src/spool.server.ts`:
 *
 *   export default defineSpool({
 *     crm,                      // spool.config.json
 *     extensions,               // src/app/extensions.ts
 *     auth: clerk(),
 *     database: postgres(),
 *     agents: swirls(),
 *   });
 *
 * The framework never imports the app. It reads the app's Spool from here, and
 * there is one per server process, as there is one Effect runtime
 * (runtime/app.ts): a deployment serves a single business.
 *
 * Server-side only. The browser receives a copy of the config without the
 * access list (`toPublicConfig` in src/core/config.ts).
 */
export type SpoolOptions<Modules extends readonly SpoolModule[] = readonly SpoolModule[]> = {
  /** The contents of spool.config.json. Checked against the contract in src/core/config-schema.ts. */
  config: unknown
  /** The app's own server code: hooks, handlers, run targets. */
  extensions?: Extensions
  /** Who signs people in. */
  auth: AuthAdapter
  /** Where records are kept. */
  database: StoreAdapter
  /** Where files are kept. Without one, the file operations say files aren't set up. */
  files?: FilesAdapter
  /** What sends campaign email. Without one, emails are logged. */
  email?: EmailAdapter
  /** What encrypts stored secrets. Without one, none are stored. */
  vault?: VaultAdapter
  /** What runs agents and workflows. Without one, workflows are skipped and the assistant is off. */
  agents?: AgentsAdapter
  /** Where rate limits are counted. Without one, in this server's memory: per instance. */
  rateLimits?: RateLimitAdapter
  /**
   * Where the app's front end is, for the few answers that send a browser to one of its pages
   * (sign-in, connecting accounts, unsubscribing). Without it, those pages are on this origin.
   */
  frontEnd?: FrontEnd
  /**
   * Feature sets this Spool uses, in order: their hooks run in this order,
   * before the app's own. See docs/modules.md.
   */
  modules?: Modules
  /**
   * What the app replaces of its modules' contributions with its own, by path:
   * "objects.<key>", "objects.<key>.fields.<field>", "roles.<key>",
   * "handlers.<name>", "runTargets.<kind>", "integrations.<id>",
   * "marketing.posts.<key>", "marketing.ads.<key>", "email", "roles", "scopes",
   * "files.location". Anything else the app and a module both define is refused.
   */
  overrides?: readonly OverridePath<Modules[number]>[]
}

/** What an app may override of one module. */
type OverridePath<M> = M extends SpoolModule<string, infer Paths> ? Paths : never

/** A module as this Spool uses it. */
export type InstalledModule = {
  readonly name: string
  readonly label: string
  readonly settings: ModuleSettings | undefined
  /** Its part of the config, for this Spool's settings: already in the Spool's config. */
  readonly config: ModuleConfig
  /**
   * Its tables (store/table.ts): made with the rest, never Spool objects. A built-in module's
   * are the system tables of its feature.
   */
  readonly tables: readonly AnyTable[]
}

export type Spool = {
  readonly config: SpoolConfig
  readonly extensions: Extensions
  readonly auth: AuthAdapter
  readonly database: StoreAdapter
  readonly files: FilesAdapter | undefined
  readonly email: EmailAdapter | undefined
  readonly vault: VaultAdapter | undefined
  readonly agents: AgentsAdapter | undefined
  readonly rateLimits: RateLimitAdapter | undefined
  readonly frontEnd: FrontEnd
  /** The modules it uses, in order. Their parts are already in `config` and `extensions`. */
  readonly installed: readonly InstalledModule[]
  /** The built-in features it has: those whose module it lists (src/core/features.ts). */
  readonly features: ReadonlySet<Feature>
  /** Each module's settings as spool.config.json has them. */
  readonly moduleSettings: ReadonlyMap<string, Json | undefined>
}

/** What every adapter has, whichever service it provides. */
type AnyAdapter = Omit<Adapter<never>, 'layer'>

declare global {
  /**
   * This process's Spool. It lives on the global object so that every copy of
   * this module (the app's bundle, the dev server's own) sees the same one.
   */
  var spoolsSpool: Spool | undefined
}

/**
 * Checks the options and makes them this process's Spool. Throws, naming every
 * problem, when the config doesn't satisfy the contract, or when its modules
 * and the app define the same thing (src/core/compose.ts).
 */
export function defineSpool<const Modules extends readonly SpoolModule[] = readonly []>(
  options: SpoolOptions<Modules>,
): Spool {
  const modules = options.modules ?? []

  const composed = compose(
    options.config,
    options.extensions ?? {},
    modules,
    options.overrides ?? [],
  )

  const features = featuresOf(modules)
  const refused = withoutFeature(composed.config, features)

  if (refused.length > 0) {
    throw new ModuleConflict(refused)
  }

  const made: Spool = {
    config: composed.config,
    extensions: composed.extensions,
    auth: options.auth,
    database: options.database,
    files: options.files,
    email: options.email,
    vault: options.vault,
    agents: options.agents,
    rateLimits: options.rateLimits,
    frontEnd: options.frontEnd ?? {},
    installed: modules.map(({ name, label, settings, tables, builtIn }) => ({
      name,
      label,
      settings,
      config: composed.parts.get(name) ?? {},
      tables: [...tables, ...(builtIn?.tables ?? [])],
    })),
    features,
    moduleSettings: composed.settings,
  }

  // Without modules, `spools gen` is what compares tables, as it was.
  const clashes = modules.length > 0 ? tableClashes(ownedTables(made)) : []

  if (clashes.length > 0) {
    throw new ModuleConflict(clashes)
  }

  globalThis.spoolsModuleSettings = composed.settings
  globalThis.spoolsSpool = made
  return made
}

/**
 * Makes a Spool that was defined before this process's Spool again, as it was: its modules'
 * parts are already in it. For a test that defined another and puts the first one back.
 */
export function restoreSpool(made: Spool): Spool {
  globalThis.spoolsModuleSettings = made.moduleSettings
  globalThis.spoolsSpool = made
  return made
}

/** The built-in features a list of modules switches on. */
const featuresOf = (modules: readonly SpoolModule[]): ReadonlySet<Feature> =>
  new Set(modules.flatMap((module) => (module.builtIn ? [module.builtIn.feature] : [])))

/**
 * The parts of the config that belong to a feature this Spool doesn't have: said, with what to
 * add, before anything is made of a config whose campaigns would never send.
 */
const withoutFeature = (config: SpoolConfig, features: ReadonlySet<Feature>): string[] => {
  const parts: [string, Feature, boolean][] = [
    ['campaigns', 'sequences', Object.keys(config.campaigns).length > 0],
    ['marketing', 'marketing', config.marketing !== undefined],
  ]

  return parts.flatMap(([key, feature, used]) =>
    used && !features.has(feature)
      ? [
          `spool.config.json has "${key}", which is the ${FEATURE_LABELS[feature]} module's. ${featureHint(feature)}`,
        ]
      : [],
  )
}

/** The modules and the app's own config define the same things, or a module's settings are wrong. */
export class ModuleConflict extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`The Spool's modules and its own config don't fit together:\n  ${problems.join('\n  ')}`)
  }
}

/** The Spool's config and code with its modules' parts in them. */
type Composed = {
  readonly config: SpoolConfig
  readonly extensions: Extensions
  /** Each module's settings as spool.config.json has them. */
  readonly settings: ReadonlyMap<string, Json | undefined>
  /** Each module's part of the config. */
  readonly parts: ReadonlyMap<string, ModuleConfig>
}

/**
 * The config and extensions with the modules' parts in them, and each module's
 * settings as spool.config.json has them. With no modules, the app's own,
 * exactly as they were.
 */
function compose(
  raw: SpoolOptions['config'],
  extensions: Extensions,
  modules: readonly SpoolModule[],
  overrides: readonly string[],
): Composed {
  const given = looseConfig.safeParse(raw)
  const settingsOf = (given.success ? given.data.modules : undefined) ?? {}
  const settings = new Map(modules.map(({ name }) => [name, settingsOf[name]]))

  const stale = Object.keys(settingsOf)
    .filter((name) => !settings.has(name))
    .map(
      (name) =>
        `spool.config.json has settings for module "${name}" (modules.${name}), which src/spool.server.ts doesn't list in "modules"`,
    )

  if (modules.length === 0 && overrides.length === 0) {
    if (stale.length > 0) {
      throw new ModuleConflict(stale)
    }

    return { config: spoolConfigSchema.parse(raw), extensions, settings, parts: new Map() }
  }

  if (!given.success) {
    // Not a config at all: the contract says what is wrong with it.
    return { config: spoolConfigSchema.parse(raw), extensions, settings, parts: new Map() }
  }

  const app = given.data
  const problems = [...moduleNameClashes(modules), ...stale]
  const fragments = new Map<string, ModuleConfig>()

  const parts = modules.flatMap(({ name, settings: declared, configFor }) => {
    const input = settings.get(name)
    const checked = declared?.check(input)

    if (checked && !checked.ok) {
      problems.push(`spool.config.json modules.${name}: ${checked.problem}`)
      return []
    }

    if (!declared && input !== undefined) {
      problems.push(`spool.config.json has settings for module "${name}", which takes none`)
    }

    const part = configFor(input)
    const config = readLoose(part)
    fragments.set(name, part)

    if (!config) {
      problems.push(`module "${name}" gives a part of the config that isn't shaped like one`)
      return []
    }

    return [{ name, config }]
  })

  const taken = new Overrides(overrides)
  const config = composeConfig(app, parts, taken)
  const code = composeExtensions(extensions, modules, taken)

  problems.push(
    ...config.problems,
    ...code.problems,
    ...taken
      .unused()
      .map(
        (path) =>
          `overrides names "${path}", which the app doesn't define over any module's. Take it out`,
      ),
  )

  // What clashes is said first: the config put together from clashing parts would only be confusing.
  if (problems.length > 0) {
    throw new ModuleConflict(problems)
  }

  const parsed = spoolConfigSchema.parse(config.config)

  return { config: parsed, extensions: code.extensions, settings, parts: fragments }
}

/** Every table a Spool keeps, and whose each one is: for refusing two of one name. */
const ownedTables = (made: Spool): { table: AnyTable; owner: string }[] => [
  ...systemTablesWith(made.installed.flatMap((module) => module.tables)).map((table) => ({
    table,
    owner: "one of the Spool's own tables",
  })),
  ...Object.entries(objectTables(made.config)).map(([key, table]) => ({
    table,
    owner: `the table of objects.${key}`,
  })),
  ...linkTables(made.config).map((link) => ({
    table: link.table,
    owner: `the links table of a relations field`,
  })),
  ...adaptersOf(made).flatMap((adapter) =>
    (adapter.tables ?? []).map((table) => ({ table, owner: `adapter "${adapter.id}"'s` })),
  ),
  ...made.installed.flatMap((module) =>
    module.tables
      .filter((table) => !systemTables.includes(table))
      .map((table) => ({ table, owner: `module "${module.name}"'s` })),
  ),
]

/**
 * Whatever keeps tables in the Spool's database beside the config's: its
 * adapters and its modules. `allTables(config, tableKeepersOf(spool))` is
 * every table the Spool has.
 */
export const tableKeepersOf = (made: Spool): { tables?: readonly AnyTable[] }[] => [
  ...adaptersOf(made),
  ...made.installed,
]

/** The adapters a Spool uses, whatever their port. */
export const adaptersOf = ({
  auth,
  database,
  files,
  email,
  vault,
  agents,
  rateLimits,
}: Spool): AnyAdapter[] =>
  [auth, database, files, email, vault, agents, rateLimits].filter((a) => a !== undefined)

/** This process's Spool. */
export function spool(): Spool {
  const current = globalThis.spoolsSpool

  if (!current) {
    throw new Error(
      'No Spool is defined. Import src/spool.server.ts (it calls defineSpool) before using the server.',
    )
  }

  return current
}

/** The validated config. */
export const spoolConfig = (): SpoolConfig => spool().config

/** One object from the config. An unknown key is a bug in the caller: input is checked before it gets here. */
export function getObject(objectKey: string) {
  const { objects } = spoolConfig()
  const obj = Object.hasOwn(objects, objectKey) ? objects[objectKey] : undefined

  if (!obj) {
    throw new Error(`Unknown object "${objectKey}"`)
  }

  return obj
}

/** The table an object's records are in. */
export function objectTable(objectKey: string): ObjectTable {
  getObject(objectKey)
  const table = objectTables(spoolConfig())[objectKey]

  // Every object of the config has a table, so this is the object being unknown.
  if (!table) {
    throw new Error(`Unknown object "${objectKey}"`)
  }

  return table
}
