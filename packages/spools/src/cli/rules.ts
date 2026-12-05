#!/usr/bin/env bun
/**
 * spools rules: list the records that already break a uniqueness rule of
 * spool.config.json (`unique` on an object), before the database is given the
 * rule's index. Run it after adding or changing a rule, and before
 * `bun run db:push` or `bun run db:plan`: Postgres refuses to make a unique
 * index over rows that share values, and the migration would fail.
 *
 *   spools rules            every object
 *   spools rules <object>   one object
 *
 * Exits with an error when any rule is broken, listing each group of records
 * that share values (by id), so they can be put right first: change or delete
 * all but one of each. The rules are the composed config's: the app's, and
 * those its modules bring (`extend.<object>.unique` among them). See
 * docs/database.md#uniqueness-rules.
 */
import { uniqueViolations } from '../server/record-rules'
import { disposeRuntime, runServer } from '../server/runtime/app'
import { ModuleConflict } from '../server/spool'

// The app's Spool, its modules composed in: its config and its database.
try {
  await import(`${process.cwd()}/src/spool.server.ts`)
} catch (error) {
  if (!(error instanceof ModuleConflict)) {
    throw error
  }

  console.error(error.message)
  process.exit(1)
}

const only = process.argv[2]
const found = await runServer(uniqueViolations(only))
await disposeRuntime()

if (found.length === 0) {
  console.log('✓ No records break a uniqueness rule.')
  process.exit(0)
}

for (const v of found) {
  const shared = Object.entries(v.values)
    .map(([field, value]) => `${field} = ${JSON.stringify(value)}`)
    .join(', ')

  console.error(`✗ ${v.objectKey} "${v.rule}": ${v.ids.length} records share ${shared}`)

  for (const id of v.ids.slice(0, 20)) {
    console.error(`    ${id}`)
  }

  if (v.ids.length > 20) {
    console.error(`    and ${v.ids.length - 20} more`)
  }
}

console.error(
  `\n${found.length} group(s) of records break a uniqueness rule. Put them right (change or delete all but one of each), then run this again.`,
)

process.exit(1)
