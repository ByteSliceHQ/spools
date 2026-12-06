#!/usr/bin/env bun
/**
 * spools plan: `prisma migration plan`, once it is known to start where the
 * migrations on disk end (src/core/plan-origin.ts). A plan from a `db` ref that
 * is behind the last migration makes again what later migrations made, and
 * Prisma writes it with a warning. This stops instead and says what to pass.
 *
 * Usage: spools plan --name <change> [any option of `prisma migration plan`]
 *
 * With `--from` the plan starts where it is told, and nothing is checked.
 */
import { readdirSync } from 'node:fs'

import { $ } from 'bun'
import { z } from 'zod'

import { planOrigin, type PlannedMigration } from '../core/plan-origin'

const root = `${process.cwd()}/`
const space = `${root}migrations/app/`
const args = process.argv.slice(2)

const migrationJson = z.object({ from: z.string().nullable(), to: z.string() })
const refJson = z.object({ hash: z.string() })

/** A JSON file as `schema` reads it, or undefined when it isn't there or isn't that. */
const read = async <T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> => {
  const file = Bun.file(path)
  return (await file.exists()) ? schema.safeParse(await file.json()).data : undefined
}

const folders = (): string[] => {
  try {
    return readdirSync(space, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== 'refs')
      .map((entry) => entry.name)
  } catch {
    // No migrations folder yet: the first plan makes it.
    return []
  }
}

if (!args.some((arg) => arg === '--from' || arg.startsWith('--from='))) {
  const migrations: PlannedMigration[] = []

  for (const name of folders()) {
    const migration = await read(`${space}${name}/migration.json`, migrationJson)

    if (migration) {
      migrations.push({ name, ...migration })
    }
  }

  const ref = (await read(`${space}refs/db.json`, refJson))?.hash ?? null
  const origin = planOrigin(migrations, ref)

  if (!origin.ok) {
    console.error(`No migration was planned. ${origin.why}`)

    if (origin.from) {
      console.error(
        `\nPlan from the last migration:\n\n  bun run db:plan -- ${[...args, '--from', origin.from].join(' ')}\n\nThen apply it and move the ref on (docs/deployment.md).`,
      )
    }

    process.exit(1)
  }
}

const planned = await $`bun --bun x prisma migration plan ${args}`.cwd(root).nothrow()
process.exit(planned.exitCode)
