#!/usr/bin/env bun
/**
 * spools modules: what each module of the app's Spool contributes, and the
 * route files they expect. Exits 1 when a route file is missing or is the
 * app's own, printing what to put in the missing ones.
 *
 * Usage: spools modules
 */
import { ModuleConflict, spool } from '../server/spool'
import { routeProblems, routeStatus } from './module-routes'

const root = `${process.cwd()}/`

try {
  await import(`${root}src/spool.server.ts`)
} catch (error) {
  if (!(error instanceof ModuleConflict)) {
    throw error
  }

  console.error(error.message)
  process.exit(1)
}

const { installed } = spool()

if (installed.length === 0) {
  console.log('This Spool uses no modules ("modules" in src/spool.server.ts).')
  process.exit(0)
}

const list = (label: string, names: readonly string[]) =>
  names.length > 0 ? [`    ${label}: ${names.join(', ')}`] : []

for (const module of installed) {
  const { config } = module

  const extended = Object.entries(config.extend ?? {}).flatMap(([object, extension]) =>
    Object.keys(extension.fields ?? {}).map((field) => `${object}.${field}`),
  )

  console.log(
    [
      `${module.label} (${module.name})`,
      ...list('objects', Object.keys(config.objects ?? {})),
      ...list('fields on others', extended),
      // Uniqueness rules on objects the module doesn't own, and objects it keeps from the assistant.
      ...list(
        'rules on others',
        Object.entries(config.extend ?? {}).flatMap(([object, extension]) =>
          (extension.unique ?? []).map((rule) => `${object}.${rule.name ?? rule.fields.join('+')}`),
        ),
      ),
      ...list('kept from the assistant', config.assistant?.deny ?? []),
      ...list('roles', Object.keys(config.roles ?? {})),
      ...list('guides', Object.keys(config.guides ?? {})),
      ...list('portals', Object.keys(config.portals ?? {})),
      ...list(
        'tables',
        module.tables.map((table) => table.name),
      ),
      ...list('settings', module.settings ? [`modules.${module.name} in crm.config.json`] : []),
      ...list(
        'routes',
        module.routes.map((route) =>
          route.portal === undefined ? route.file : `${route.file} (portal ${route.portal})`,
        ),
      ),
    ].join('\n'),
  )
}

const statuses = routeStatus(root, installed)
const problems = routeProblems(statuses)

if (problems.length === 0) {
  console.log(`\n✓ every route file the modules expect is there (${statuses.length})`)
  process.exit(0)
}

console.error(`\n${problems.join('\n')}`)

for (const status of statuses.filter(({ state }) => state === 'missing')) {
  console.error(`\n${status.claim.file}:\n\n${status.contents}`)
}

process.exit(1)
