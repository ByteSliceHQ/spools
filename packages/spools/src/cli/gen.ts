#!/usr/bin/env bun
/**
 * spools gen: compile spool.config.json into:
 *   - prisma/schema.prisma        (Prisma 8 data contract: system tables, one table
 *                                  per object, one per many-to-many relation)
 *   - spool.config.schema.json      (JSON Schema for editor autocomplete)
 *   - src/spool.types.ts            (each object's record and values, for a front end
 *                                  of the app's own: `createClient<SpoolObjects>()`)
 * then run `prisma contract emit`.
 *
 * The config is the app's with its modules' parts in it (src/core/compose.ts),
 * as src/spool.server.ts defines it.
 *
 * A key of spool.config.json that nothing reads (one an update removed, or a
 * misspelling) is listed with a warning, and `--prune` takes them out of the file.
 *
 * Usage: spools gen [--no-emit] [--prune]
 */
import { existsSync, rmSync } from 'node:fs'

import { $ } from 'bun'
import { z } from 'zod'

import { generatePrisma } from '../core/codegen'
import { generateTypes } from '../core/codegen-types'
import { spoolConfigSchema } from '../core/config-schema'
import { keyPath, unknownKeys, withoutKeys } from '../core/unknown-keys'
import { ModuleConflict, spool, tableKeepersOf } from '../server/spool'
import { linkTables } from '../server/store/objects'
import { allTables } from '../server/store/schema-sql'
import { systemTables } from '../server/store/tables'

const root = `${process.cwd()}/`

// src/spool.server.ts imports prisma/schema.json, which this command writes: an app that has
// never run it (or lost the file) could not load its Spool to make one. It gets an empty one
// to load with, which the emit below replaces, and which goes again if this stops before then.
const contractPath = `${root}prisma/schema.json`
let standIn = !existsSync(contractPath)

if (standIn) {
  await Bun.write(contractPath, '{}\n')
}

process.on('exit', () => {
  if (standIn) {
    rmSync(contractPath, { force: true })
  }
})

// The app's Spool is its config with its modules' parts in it, and says which adapters
// there are, and so which tables they keep. Defining it checks the config.
try {
  await import(`${root}src/spool.server.ts`)
} catch (error) {
  if (error instanceof z.ZodError) {
    console.error('spool.config.json is invalid:\n')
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

// What the file says that nothing reads. The schema leaves such a key out without a word, so a
// key an update removed, or a misspelled one, would otherwise do nothing and say nothing.
const configPath = `${root}spool.config.json`
const written = z.json().parse(await Bun.file(configPath).json())

// Against the Spool's whole config: the app's as the schema read it, with its modules' parts in
// it. `modules` (their settings) and `extend` (what the app adds to their objects) are read
// when the two are put together (src/core/compose.ts), and are not in what comes out.
const unread = unknownKeys(written, z.json().parse(JSON.parse(JSON.stringify(config)))).filter(
  ({ path: [first] }) => !first || !('key' in first) || !['modules', 'extend'].includes(first.key),
)

if (unread.length > 0 && process.argv.includes('--prune')) {
  await Bun.write(configPath, `${JSON.stringify(withoutKeys(written, unread), null, 2)}\n`)

  console.log(
    `✓ spool.config.json: took out ${unread.length} key${unread.length === 1 ? '' : 's'} nothing reads:\n  ${unread.map((key) => keyPath(key.path)).join('\n  ')}`,
  )
} else if (unread.length > 0) {
  console.warn(
    `⚠ spool.config.json has ${unread.length} key${unread.length === 1 ? '' : 's'} nothing reads. Run \`spools gen --prune\` to take them out:`,
  )

  for (const key of unread) {
    console.warn(`    ${keyPath(key.path)}${key.hint ? ` (${key.hint})` : ''}`)
  }
}

const tables = allTables(config, tableKeepersOf(spool()))

for (const what of ['model', 'name'] as const) {
  const clash = tables.find((t, i) => tables.findIndex((other) => other[what] === t[what]) !== i)

  if (clash) {
    // Either an object's table or a relations field's links table is the one to rename.
    const links = linkTables(config).some(
      (link) => link.table[what] === clash[what] && tables.includes(link.table),
    )

    console.error(
      `spool.config.json has ${links ? 'a relations field' : 'an object'} whose table would be another table's: "${clash[what]}". Rename its key.`,
    )

    process.exit(1)
  }
}

const { schema, warnings } = generatePrisma(config, tableKeepersOf(spool()))
await Bun.write(`${root}prisma/schema.prisma`, schema)

const jsonSchema = z.toJSONSchema(spoolConfigSchema, { io: 'input', unrepresentable: 'any' })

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

await Bun.write(`${root}spool.config.schema.json`, `${JSON.stringify(jsonSchema, null, 2)}\n`)

const objects = Object.keys(config.objects).length
const links = linkTables(config).length

// A built-in module's tables are system tables: counted with them.
const own = installed.reduce(
  (count, module) => count + module.tables.filter((t) => !systemTables.includes(t)).length,
  0,
)

console.log(
  `✓ prisma/schema.prisma (${objects} objects + ${links > 0 ? `${links} links tables + ` : ''}${own > 0 ? `${own} module tables + ` : ''}${tables.length - objects - links - own} system tables)`,
)

console.log('✓ spool.config.schema.json')

await Bun.write(`${root}src/spool.types.ts`, generateTypes(config))
console.log('✓ src/spool.types.ts')

for (const w of warnings) {
  console.warn(`⚠ ${w}`)
}

// Run targets can name handlers and kinds from src/app/extensions.ts, so check them
// against the real registry (the schema alone can't know what extensions register).
const { validateRunTargets } = await import('../server/actions')
const problems = validateRunTargets()

if (problems.length > 0) {
  console.error(`\nspool.config.json has unresolved run targets:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}

if (!process.argv.includes('--no-emit')) {
  await $`bunx prisma contract emit`.cwd(root)
  // The real one is written: nothing to take away.
  standIn = false
}
