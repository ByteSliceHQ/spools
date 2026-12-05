#!/usr/bin/env bun
/**
 * spools modules: what each module of the app's Spool contributes.
 *
 * Usage: spools modules
 */
import { ModuleConflict, spool } from '../server/spool'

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
      ...list(
        'tables',
        module.tables.map((table) => table.name),
      ),
      ...list('settings', module.settings ? [`modules.${module.name} in spool.config.json`] : []),
    ].join('\n'),
  )
}
