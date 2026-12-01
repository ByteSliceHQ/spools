import { z } from 'zod'

import type { AnyTable } from '../server/store/table'
import type { Extensions, Hooks } from './extensions'
import type { ModuleConfig, RouteClaim, SpoolModule } from './modules'

/**
 * How a Spool's modules and the app are put together (src/server/spool.ts
 * calls this when the Spool is defined, so `spools gen` and the server both
 * do it). Pure: no database, no Effect.
 *
 * - Modules are taken in the order the app lists them, then the app.
 * - Two contributors may not define the same thing: an object, a field of one
 *   object, an action, a role, a guide, a handler, a run-target kind, an
 *   integration, a network, a table, a route. Each clash is refused with a
 *   message that names both.
 * - The app wins over a module only where it says so: `overrides` in
 *   `defineSpool` names each thing it replaces ("objects.approvalRequests",
 *   "handlers.notifyApprover"). An override that names nothing a module
 *   contributes is refused too, so a typo can't hide a clash.
 * - Two modules can't be reconciled by the app: one of them has to go.
 * - Hooks compose instead of clashing: every contributor's runs.
 */

/** Who contributed something, as a message names them. */
export type Contributor =
  | { readonly kind: 'app' }
  | { readonly kind: 'module'; readonly name: string }

export const APP: Contributor = { kind: 'app' }

const named = (who: Contributor) => (who.kind === 'app' ? 'the app' : `module "${who.name}"`)

// ── The config ──────────────────────────────────────────────────────────────

/**
 * The parts of a config that are merged, read loosely: everything else is
 * passed on as it is, and the whole is checked against the config's contract
 * (config-schema.ts) once it is put together.
 */
/** A uniqueness rule (src/crm/rules.ts), read for its name: the rest is checked with the config. */
const looseRule = z.looseObject({
  name: z.string().optional(),
  fields: z.array(z.string()).default([]),
})

const looseObject = z.looseObject({
  fields: z.record(z.string(), z.unknown()).optional(),
  actions: z.array(z.looseObject({ id: z.string() })).optional(),
  unique: z.array(looseRule).optional(),
})

export const looseConfig = z.looseObject({
  objects: z.record(z.string(), looseObject).optional(),
  extend: z
    .record(
      z.string(),
      z.object({
        fields: z.record(z.string(), z.unknown()).optional(),
        actions: z.array(z.looseObject({ id: z.string() })).optional(),
        unique: z.array(looseRule).optional(),
      }),
    )
    .optional(),
  /** Of the assistant's settings a module gives only `deny`: objects the tool API never reaches. */
  assistant: z.looseObject({ deny: z.array(z.string()).optional() }).optional(),
  roles: z.record(z.string(), z.unknown()).optional(),
  guides: z.record(z.string(), z.unknown()).optional(),
  automations: z.array(z.unknown()).optional(),
  modules: z.record(z.string(), z.json()).optional(),
  portals: z.record(z.string(), z.unknown()).optional(),
})

export type LooseConfig = z.output<typeof looseConfig>
type LooseObject = z.output<typeof looseObject>

/** A uniqueness rule's name, as src/crm/rules.ts `ruleName` makes it. */
const ruleNameOf = (rule: z.output<typeof looseRule>): string => rule.name ?? rule.fields.join('+')
type LooseAction = NonNullable<LooseObject['actions']>[number]

/** Reads a module's part of the config, for merging. Null when it isn't an object at all. */
export const readLoose = (input: ModuleConfig): LooseConfig | null => {
  const result = looseConfig.safeParse(input)
  return result.success ? result.data : null
}

/** What putting the config together made, and what was refused. */
export type ComposedConfig = {
  /** The app's config with every module's part in it, for config-schema.ts to check. */
  readonly config: LooseConfig
  readonly problems: readonly string[]
}

/** One keyed thing in the config and who it is from. */
type Owned<V> = { who: Contributor; value: V }

/**
 * Adds a contributor's entries to a keyed section: refuses a key someone else
 * has, unless the app is replacing a module's and says so.
 */
function addKeyed<V>(
  into: Map<string, Owned<V>>,
  entries: Readonly<Record<string, V>> | undefined,
  who: Contributor,
  path: (key: string) => string,
  overrides: Overrides,
  problems: string[],
  merge: (module: V, app: V) => V = (_module, app) => app,
): void {
  for (const [key, value] of Object.entries(entries ?? {})) {
    const held = into.get(key)

    if (!held) {
      into.set(key, { who, value })
      continue
    }

    if (who.kind === 'app' && held.who.kind === 'module' && overrides.take(path(key))) {
      into.set(key, { who: held.who, value: merge(held.value, value) })
      continue
    }

    problems.push(clash(path(key), held.who, who))
  }
}

/** The message for two contributors defining one thing. */
const clash = (path: string, first: Contributor, second: Contributor): string => {
  const app = first.kind === 'app' || second.kind === 'app'
  const module = first.kind === 'module' ? first : second

  return app && module.kind === 'module'
    ? `${path} is defined by the app and by module "${module.name}". To use the app's, add "${path}" to overrides in src/spool.server.ts`
    : `${path} is defined by ${named(first)} and by ${named(second)}. Only one of them can be used`
}

/** The paths the app said it overrides, and which of them were used. */
export class Overrides {
  readonly #paths: ReadonlySet<string>
  readonly #taken = new Set<string>()

  constructor(paths: readonly string[]) {
    this.#paths = new Set(paths)
  }

  /** Whether the app overrides this path; noted as used when it does. */
  take(path: string): boolean {
    if (!this.#paths.has(path)) {
      return false
    }

    this.#taken.add(path)
    return true
  }

  /** Paths named that nothing contributed. */
  unused(): string[] {
    return [...this.#paths].filter((path) => !this.#taken.has(path))
  }
}

/** An object the app overrides takes the module's, then the app's keys over it; fields are merged by key. */
const overObject = (module: LooseObject, app: LooseObject): LooseObject => ({
  ...module,
  ...app,
  fields: Object.fromEntries([
    ...Object.entries(module.fields ?? {}),
    ...Object.entries(app.fields ?? {}),
  ]),
})

/**
 * The app's config with its modules' parts in it. `modules` are each module
 * and its part of the config, in the order the app lists them.
 */
export function composeConfig(
  app: LooseConfig,
  modules: readonly { name: string; config: LooseConfig }[],
  overrides: Overrides,
): ComposedConfig {
  const problems: string[] = []
  const objects = new Map<string, Owned<LooseObject>>()
  const roles = new Map<string, Owned<unknown>>()
  const guides = new Map<string, Owned<unknown>>()
  const portals = new Map<string, Owned<unknown>>()

  const contributors = modules.map(({ name, config }) => ({
    who: { kind: 'module', name } satisfies Contributor,
    config,
  }))

  // The app's objects keep their places, ahead of the modules' (sidebar order, icon colours).
  for (const key of Object.keys(app.objects ?? {})) {
    if (!contributors.some(({ config }) => Object.hasOwn(config.objects ?? {}, key))) {
      objects.set(key, { who: APP, value: app.objects?.[key] ?? {} })
    }
  }

  for (const { who, config } of contributors) {
    addKeyed(objects, config.objects, who, (key) => `objects.${key}`, overrides, problems)
    addKeyed(roles, config.roles, who, (key) => `roles.${key}`, overrides, problems)
    addKeyed(guides, config.guides, who, (key) => `guides.${key}`, overrides, problems)
    addKeyed(portals, config.portals, who, (key) => `portals.${key}`, overrides, problems)
  }

  const appObjects = Object.fromEntries(
    Object.entries(app.objects ?? {}).filter(([key]) => objects.get(key)?.who.kind !== 'app'),
  )

  addKeyed(objects, appObjects, APP, (key) => `objects.${key}`, overrides, problems, overObject)
  addKeyed(roles, app.roles, APP, (key) => `roles.${key}`, overrides, problems)
  addKeyed(guides, app.guides, APP, (key) => `guides.${key}`, overrides, problems)
  // A portal the app overrides is the app's, whole: who may reach what is not merged key by key.
  addKeyed(portals, app.portals, APP, (key) => `portals.${key}`, overrides, problems)

  // Who each field and action of each object is from, before modules add to them.
  const fieldOwners = new Map<string, Contributor>()
  // Who each uniqueness rule a module added to another's object is from, by its path.
  const ruleOwners = new Map<string, Contributor>()

  for (const [key, { who, value }] of objects) {
    const given = who.kind === 'module' ? moduleObject(contributors, who.name, key) : undefined

    for (const field of Object.keys(value.fields ?? {})) {
      // An object the app overrides: a field its module didn't give is the app's.
      const own = given !== undefined && !Object.hasOwn(given.fields ?? {}, field)
      fieldOwners.set(`${key}.${field}`, own ? APP : who)
    }

    for (const action of value.actions ?? []) {
      fieldOwners.set(`${key}#${action.id}`, who)
    }
  }

  for (const { who, config } of contributors) {
    for (const [target, extension] of Object.entries(config.extend ?? {})) {
      const object = objects.get(target)

      if (!object) {
        problems.push(
          `module "${who.name}" adds to objects.${target}, which neither the app nor any module defines`,
        )

        continue
      }

      const fields = { ...object.value.fields }
      const actions: LooseAction[] = [...(object.value.actions ?? [])]

      for (const [field, definition] of Object.entries(extension.fields ?? {})) {
        const path = `objects.${target}.fields.${field}`
        const held = fieldOwners.get(`${target}.${field}`)

        if (held === undefined) {
          fields[field] = definition
          fieldOwners.set(`${target}.${field}`, who)
        } else if (!(held.kind === 'app' && overrides.take(path))) {
          problems.push(clash(path, held, who))
        }
      }

      for (const action of extension.actions ?? []) {
        const held = fieldOwners.get(`${target}#${action.id}`)

        if (held === undefined) {
          actions.push(action)
          fieldOwners.set(`${target}#${action.id}`, who)
        } else {
          problems.push(clash(`objects.${target}.actions.${action.id}`, held, who))
        }
      }

      // Uniqueness rules (src/crm/rules.ts) a module adds to an object it doesn't own, over its own
      // fields or anyone's: each must have a name nobody else's rule on the object has.
      const unique = [...(object.value.unique ?? [])]

      for (const rule of extension.unique ?? []) {
        const name = ruleNameOf(rule)
        const path = `objects.${target}.unique.${name}`

        const held =
          ruleOwners.get(path) ??
          (unique.some((other) => ruleNameOf(other) === name) ? object.who : undefined)

        if (held === undefined) {
          unique.push(rule)
          ruleOwners.set(path, who)
        } else {
          problems.push(clash(path, held, who))
        }
      }

      const value: LooseObject = { ...object.value, fields, actions }

      if (unique.length > 0) {
        value.unique = unique
      }

      objects.set(target, { who: object.who, value })
    }
  }

  const {
    modules: _settings,
    extend: _extend,
    roles: _roles,
    portals: _portals,
    assistant,
    ...rest
  } = app

  // `assistant.deny`: every module's objects kept from the tool API, and the app's.
  const denied = [
    ...(assistant?.deny ?? []),
    ...contributors.flatMap(({ config }) => config.assistant?.deny ?? []),
  ]

  const values = <V>(map: Map<string, Owned<V>>) =>
    Object.fromEntries([...map].map(([key, { value }]) => [key, value]))

  const config: LooseConfig = {
    ...rest,
    objects: values(objects),
    guides: values(guides),
    automations: [
      ...contributors.flatMap((contributor) => contributor.config.automations ?? []),
      ...(app.automations ?? []),
    ],
  }

  if (portals.size > 0) {
    config.portals = values(portals)
  }

  if (assistant !== undefined) {
    config.assistant = assistant
  }

  if (denied.length > 0) {
    config.assistant = { ...assistant, deny: [...new Set(denied)] }
  }

  // No roles at all is not the same as none: without the key there is no Team page.
  if (app.roles !== undefined || roles.size > 0) {
    config.roles = values(roles)
  }

  return { config, problems }
}

/** The object a module gave under a key, before the app's override. */
const moduleObject = (
  contributors: readonly { who: { name: string }; config: LooseConfig }[],
  name: string,
  key: string,
): LooseObject | undefined =>
  contributors.find(({ who }) => who.name === name)?.config.objects?.[key]

// ── Code ────────────────────────────────────────────────────────────────────

/** Run-target kinds the framework has (src/server/actions.ts). Only the app may replace one. */
const BUILT_IN_KINDS = new Set(['swirls', 'campaign', 'local'])

type Keyed<V> = Readonly<Record<string, V>> | undefined

/** Each contributor's entries of one keyed part of the extensions, merged; clashes refused. */
function mergeKeyed<V>(
  parts: readonly { who: Contributor; entries: Keyed<V> }[],
  path: (key: string) => string,
  overrides: Overrides,
  problems: string[],
  builtIn: ReadonlySet<string> = new Set(),
): Record<string, V> | undefined {
  const merged = new Map<string, Owned<V>>()

  for (const { who, entries } of parts) {
    for (const [key, value] of Object.entries(entries ?? {})) {
      if (who.kind === 'module' && builtIn.has(key)) {
        problems.push(`${path(key)} from module "${who.name}" would replace the framework's own`)
        continue
      }

      const held = merged.get(key)

      if (!held) {
        merged.set(key, { who, value })
      } else if (who.kind === 'app' && overrides.take(path(key))) {
        merged.set(key, { who, value })
      } else {
        problems.push(clash(path(key), held.who, who))
      }
    }
  }

  return parts.some(({ entries }) => entries !== undefined)
    ? Object.fromEntries([...merged].map(([key, { value }]) => [key, value]))
    : undefined
}

/** A part only one contributor may give (the email transport, the scope source). */
function single<V>(
  parts: readonly { who: Contributor; value: V | undefined }[],
  path: string,
  overrides: Overrides,
  problems: string[],
): V | undefined {
  const given = parts.filter(
    (part): part is { who: Contributor; value: V } => part.value !== undefined,
  )

  const [first, second] = given

  if (!first || !second) {
    return first?.value
  }

  const app = given.find((part) => part.who.kind === 'app')

  if (app && given.length === 2 && overrides.take(path)) {
    return app.value
  }

  problems.push(clash(path, first.who, second.who))
  return first.value
}

type BeforeCreate = NonNullable<Hooks['beforeCreate']>
type BeforeUpdate = NonNullable<Hooks['beforeUpdate']>
/** The values a `before*` hook is handed and may return changed. */
type Values = Parameters<BeforeCreate>[0]['values']

/**
 * `before*` hooks, one after the other: each is handed the values the one
 * before it returned. A throw refuses the change, and the hooks after it don't run.
 */
function chain<E extends { values: Values }>(
  hooks: readonly ((event: E) => Promise<Values | void> | Values | void)[],
): ((event: E) => Promise<Values>) | undefined {
  if (hooks.length === 0) {
    return undefined
  }

  return async (event) => {
    let values = event.values

    for (const hook of hooks) {
      values = (await hook({ ...event, values })) ?? values
    }

    return values
  }
}

/**
 * Hooks that must all say `true`, one after the other: the first that says anything else (or
 * throws) decides, and the ones after it don't run.
 */
function every<E>(
  hooks: readonly ((event: E) => Promise<boolean> | boolean)[],
): ((event: E) => Promise<boolean>) | undefined {
  if (hooks.length === 0) {
    return undefined
  }

  return async (event) => {
    for (const hook of hooks) {
      // Only `true` lets it through: what an app's JavaScript hands back may be anything.
      const said: unknown = await hook(event)

      if (said !== true) {
        return false
      }
    }

    return true
  }
}

/**
 * `beforeDelete` hooks, one after the other: a throw refuses the delete, and
 * the hooks after it don't run.
 */
function each<E>(
  hooks: readonly ((event: E) => Promise<void> | void)[],
): ((event: E) => Promise<void>) | undefined {
  if (hooks.length === 0) {
    return undefined
  }

  return async (event) => {
    for (const hook of hooks) {
      await hook(event)
    }
  }
}

/**
 * `after*` hooks, every one of them, in order: one that throws doesn't stop
 * the next. The change stays either way; the first failure is then thrown, so
 * staff see "Saved, but a step after it failed" with its message, as with one hook.
 */
function all<E>(
  hooks: readonly ((event: E) => Promise<void> | void)[],
): ((event: E) => Promise<void>) | undefined {
  if (hooks.length === 0) {
    return undefined
  }

  return async (event) => {
    const failures: { thrown: unknown }[] = []

    for (const hook of hooks) {
      try {
        await hook(event)
      } catch (thrown) {
        failures.push({ thrown })
      }
    }

    const [first] = failures

    if (first) {
      throw first.thrown
    }
  }
}

const defined = <V>(values: readonly V[]): NonNullable<V>[] =>
  values.filter((value): value is NonNullable<V> => value !== undefined && value !== null)

/** Every contributor's hooks, as one set of hooks. */
function composeHooks(parts: readonly Extensions[]): Hooks | undefined {
  const of = <K extends keyof Hooks>(name: K) => defined(parts.map((part) => part.hooks?.[name]))

  const hooks: Hooks = {
    beforeCreate: chain<Parameters<BeforeCreate>[0]>(of('beforeCreate')),
    afterCreate: all(of('afterCreate')),
    beforeUpdate: chain<Parameters<BeforeUpdate>[0]>(of('beforeUpdate')),
    afterUpdate: all(of('afterUpdate')),
    beforeDelete: each(of('beforeDelete')),
    confirmPortalMember: every(of('confirmPortalMember')),
    afterDelete: all(of('afterDelete')),
  }

  return parts.some((part) => part.hooks !== undefined) ? hooks : undefined
}

/** What putting the server code together made, and what was refused. */
export type ComposedExtensions = {
  readonly extensions: Extensions
  readonly problems: readonly string[]
}

/**
 * The modules' extensions and the app's, as one. Modules come first in the
 * order the app lists them, then the app. With no modules it is the app's own,
 * unchanged.
 */
export function composeExtensions(
  app: Extensions,
  modules: readonly { name: string; extensions: Extensions }[],
  overrides: Overrides,
): ComposedExtensions {
  if (modules.length === 0) {
    return { extensions: app, problems: [] }
  }

  const problems: string[] = []

  const parts = [
    ...modules.map(({ name, extensions }) => ({
      who: { kind: 'module', name } satisfies Contributor,
      extensions,
    })),
    { who: APP, extensions: app },
  ]

  const keyed = <V>(pick: (extensions: Extensions) => Keyed<V>) =>
    parts.map(({ who, extensions }) => ({ who, entries: pick(extensions) }))

  const one = <V>(pick: (extensions: Extensions) => V | undefined) =>
    parts.map(({ who, extensions }) => ({ who, value: pick(extensions) }))

  const posts = mergeKeyed(
    keyed((e) => e.marketing?.posts),
    (key) => `marketing.posts.${key}`,
    overrides,
    problems,
  )

  const ads = mergeKeyed(
    keyed((e) => e.marketing?.ads),
    (key) => `marketing.ads.${key}`,
    overrides,
    problems,
  )

  const canManage = single(
    one((e) => e.marketing?.canManage),
    'marketing.canManage',
    overrides,
    problems,
  )

  const location = single(
    one((e) => e.files?.location),
    'files.location',
    overrides,
    problems,
  )

  const marketing =
    posts === undefined && ads === undefined && canManage === undefined
      ? undefined
      : { posts, ads, canManage }

  const extensions: Extensions = {
    handlers: mergeKeyed(
      keyed((e) => e.handlers),
      (key) => `handlers.${key}`,
      overrides,
      problems,
    ),
    runTargets: mergeKeyed(
      keyed((e) => e.runTargets),
      (key) => `runTargets.${key}`,
      overrides,
      problems,
      BUILT_IN_KINDS,
    ),
    hooks: composeHooks(parts.map((part) => part.extensions)),
    email: single(
      one((e) => e.email),
      'email',
      overrides,
      problems,
    ),
    integrations: mergeKeyed(
      keyed((e) => e.integrations),
      (key) => `integrations.${key}`,
      overrides,
      problems,
    ),
    marketing,
    roles: single(
      one((e) => e.roles),
      'roles',
      overrides,
      problems,
    ),
    scopes: single(
      one((e) => e.scopes),
      'scopes',
      overrides,
      problems,
    ),
    files: location === undefined ? undefined : { location },
  }

  return { extensions, problems }
}

// ── Tables and routes ───────────────────────────────────────────────────────

/**
 * Tables that would share a name or a model. `owners` says whose each table
 * is: the framework's, an adapter's, an object's, a module's.
 */
export function tableClashes(owned: readonly { table: AnyTable; owner: string }[]): string[] {
  const problems: string[] = []

  for (const what of ['name', 'model'] as const) {
    const seen = new Map<string, string>()

    for (const { table, owner } of owned) {
      const held = seen.get(table[what])

      if (held === undefined) {
        seen.set(table[what], owner)
      } else {
        problems.push(
          `the ${what === 'name' ? 'table' : 'model'} "${table[what]}" is ${held} and ${owner}. Rename one`,
        )
      }
    }
  }

  return problems
}

/** The first segment of a route's path, under the CRM's pathless layout: "/_crm/approvals" is "approvals". */
const firstSegment = (path: string): string =>
  path
    .split('/')
    .filter((segment) => segment !== '' && !segment.startsWith('_'))
    .at(0) ?? ''

/**
 * Routes two modules both claim, and module pages whose path an object's key
 * would take (an object's list is at /<key>, so the two can't share it).
 */
export function routeClashes(
  modules: readonly { name: string; routes: readonly RouteClaim[] }[],
  objectKeys: readonly string[],
): string[] {
  const problems: string[] = []
  const claimed = new Map<string, string>()

  for (const { name, routes } of modules) {
    for (const route of routes) {
      for (const key of [`path ${route.path}`, `file ${route.file}`]) {
        const held = claimed.get(key)

        if (held !== undefined && held !== name) {
          problems.push(`the route ${key} is claimed by module "${held}" and by module "${name}"`)
        }

        claimed.set(key, name)
      }

      const segment = firstSegment(route.path)

      if (route.kind === 'page' && objectKeys.includes(segment)) {
        problems.push(
          `module "${name}" has a page at ${route.path}, where the list of objects.${segment} is`,
        )
      }
    }
  }

  return problems
}

/**
 * Module endpoints that say they serve a portal: only an endpoint can, and
 * the composed config must have that portal (a module's own, another's, or
 * the app's).
 */
export function portalRouteProblems(
  modules: readonly { name: string; routes: readonly RouteClaim[] }[],
  portalKeys: readonly string[],
): string[] {
  return modules.flatMap(({ name, routes }) =>
    routes.flatMap((route) => {
      if (route.portal === undefined) {
        return []
      }

      if (route.kind !== 'endpoint') {
        return [
          `module "${name}" says its page at ${route.path} serves the portal "${route.portal}": only an endpoint (portalRoute) can`,
        ]
      }

      return portalKeys.includes(route.portal)
        ? []
        : [
            `module "${name}" has an endpoint at ${route.path} for the portal "${route.portal}", which the config doesn't have (portals.${route.portal})`,
          ]
    }),
  )
}

/** The modules a Spool was given, checked for the same name twice. */
export function moduleNameClashes(modules: readonly SpoolModule[]): string[] {
  const seen = new Set<string>()
  const problems: string[] = []

  for (const { name } of modules) {
    if (seen.has(name)) {
      problems.push(`module "${name}" is listed twice in "modules"`)
    }

    seen.add(name)
  }

  return problems
}
