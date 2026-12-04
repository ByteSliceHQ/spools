#!/usr/bin/env bun
import { $ } from 'bun'
/**
 * spools gen: compile crm.config.json into:
 *   - prisma/schema.prisma        (Prisma 8 data contract: system tables, one table
 *                                  per object, one per many-to-many relation)
 *   - crm.config.schema.json      (JSON Schema for editor autocomplete)
 *   - src/crm.types.ts            (each object's record and values, for a front end
 *                                  of the app's own: `createClient<Crm>()`)
 * then run `prisma contract emit`.
 *
 * The config is the app's with its modules' parts in it (src/crm/compose.ts),
 * as src/spool.server.ts defines it.
 *
 * Usage: spools gen [--no-emit]
 */
import { z } from 'zod'

import { generatePrisma } from '../crm/codegen'
import { generateTypes } from '../crm/codegen-types'
import { crmConfigSchema } from '../crm/config-schema'
import { ModuleConflict, spool, tableKeepersOf } from '../server/spool'
import { linkTables } from '../server/store/objects'
import { allTables } from '../server/store/schema-sql'
import { routeProblems, routeStatus } from './module-routes'

const root = `${process.cwd()}/`

// The app's Spool is its config with its modules' parts in it, and says which adapters
// there are, and so which tables they keep. Defining it checks the config.
try {
  await import(`${root}src/spool.server.ts`)
} catch (error) {
  if (error instanceof z.ZodError) {
    console.error('crm.config.json is invalid:\n')
    console.error(z.prettifyError(error))
    process.exit(1)
  }

  if (error instanceof ModuleConflict) {
    console.error(error.message)
    process.exit(1)
  }

  throw error
}

const { config, installed } = spool()
const tables = allTables(config, tableKeepersOf(spool()))

for (const what of ['model', 'name'] as const) {
  const clash = tables.find((t, i) => tables.findIndex((other) => other[what] === t[what]) !== i)

  if (clash) {
    // Either an object's table or a relations field's links table is the one to rename.
    const links = linkTables(config).some(
      (link) => link.table[what] === clash[what] && tables.includes(link.table),
    )

    console.error(
      `crm.config.json has ${links ? 'a relations field' : 'an object'} whose table would be another table's: "${clash[what]}". Rename its key.`,
    )

    process.exit(1)
  }
}

const { schema, warnings } = generatePrisma(config, tableKeepersOf(spool()))
await Bun.write(`${root}prisma/schema.prisma`, schema)

const jsonSchema = z.toJSONSchema(crmConfigSchema, { io: 'input', unrepresentable: 'any' })

// Each module's settings, under its name, so an editor checks them too.
if (installed.length > 0) {
  jsonSchema.properties = {
    ...jsonSchema.properties,
    modules: {
      type: 'object',
      description: "Settings of the Spool's modules, by module name. See docs/modules.md.",
      properties: Object.fromEntries(
        installed.map((module) => [
          module.name,
          module.settings ? module.settings.jsonSchema() : { not: {} },
        ]),
      ),
      additionalProperties: false,
    },
  }
}

await Bun.write(`${root}crm.config.schema.json`, `${JSON.stringify(jsonSchema, null, 2)}\n`)

const objects = Object.keys(config.objects).length
const links = linkTables(config).length
const own = installed.reduce((count, module) => count + module.tables.length, 0)

console.log(
  `✓ prisma/schema.prisma (${objects} objects + ${links > 0 ? `${links} links tables + ` : ''}${own > 0 ? `${own} module tables + ` : ''}${tables.length - objects - links - own} system tables)`,
)

console.log('✓ crm.config.schema.json')

await Bun.write(`${root}src/crm.types.ts`, generateTypes(config))
console.log('✓ src/crm.types.ts')

for (const w of warnings) {
  console.warn(`⚠ ${w}`)
}

// Run targets can name handlers and kinds from src/app/extensions.ts, so check them
// against the real registry (the schema alone can't know what extensions register).
const { validateRunTargets } = await import('../server/actions')
const problems = validateRunTargets()

if (problems.length > 0) {
  console.error(`\ncrm.config.json has unresolved run targets:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}

// A layout that will not draw as written (`ui` in the config): said here, where the config is checked.
const { checkLayouts, problemLines } = await import('../crm/openui/check')

for (const layout of checkLayouts(config)) {
  for (const line of problemLines(layout.problems.filter((p) => p.severity === 'error'))) {
    console.warn(`⚠ ${layout.path}: ${line} (spools ui check says more)`)
  }
}

// A page of the Spool's own is served by one route file, which an app made before layouts hasn't.
if (
  Object.keys(config.ui?.pages ?? {}).length > 0 &&
  !(await Bun.file(`${root}src/routes/_crm/pages.$page.tsx`).exists())
) {
  console.warn(
    "⚠ ui.pages needs src/routes/_crm/pages.$page.tsx: `createFileRoute('/_crm/pages/$page')(customPage)` from @swirls/spools/pages/custom (docs/layouts.md)",
  )
}

// A module's pages and endpoints need a route file in the app each: say which are not there yet.
for (const problem of routeProblems(routeStatus(root, installed))) {
  console.warn(`⚠ ${problem} (spools modules says what to put in it)`)
}

if (!process.argv.includes('--no-emit')) {
  await $`bunx prisma contract emit`.cwd(root)
}
