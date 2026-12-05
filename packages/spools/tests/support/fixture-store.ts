import { PGlite } from '@electric-sql/pglite'
import { $, SQL } from 'bun'

import { pglite } from '../../src/adapters/database/pglite/server'
import { postgres } from '../../src/adapters/database/postgres/server'
import { prisma } from '../../src/adapters/database/prisma/server'
import { generatePrisma } from '../../src/core/codegen'
import { defineSpool, type SpoolOptions, spool, tableKeepersOf } from '../../src/server/spool'
import { allTables } from '../../src/server/store/schema-sql'
import type { StoreAdapter } from '../../src/server/store/store'
import { everyFeature } from './features'

/**
 * The store of a fixture Spool: one an integration test defines for itself, on
 * a config that is not the starter's (record rules, modules). It is on
 * the store TEST_STORE names, as the preload file's Spool is:
 *
 *   pglite     (default) a PGlite of its own, whose tables the adapter makes
 *   postgres   a database of its own beside DATABASE_URL, through Effect SQL
 *   prisma     the same database, through Prisma 8
 *
 * On Postgres the database is the one DATABASE_URL names with `_<name>` after
 * it, on the same server. It is made if it isn't there, emptied, and brought up
 * to the Spool's schema the way an app's is: the Prisma schema `spools gen`
 * would write for it (its config with its modules' parts, and the tables its
 * adapters and modules keep), its contract emitted and `prisma db update`. The
 * Prisma project is written to tests/fixtures/stores/<name> (not committed).
 * So every fixture Spool's tables, unique and partial indexes included, are
 * made by Prisma on Postgres exactly as an app's are.
 */

export const STORE = process.env['TEST_STORE'] ?? 'pglite'

/** Whether two programs can be in the database at once. PGlite has one connection: they take turns. */
export const MANY_CONNECTIONS = STORE !== 'pglite'

/** How long a `beforeAll` that opens a fixture store may take: on Postgres, Prisma emits and pushes its schema. */
export const OPENING = { timeout: 120_000 }

/** SQL straight to a fixture's database, past the store: for a test that must look under it. */
export type RawSql = {
  /** The rows a statement gives back. */
  query: <Row>(text: string) => Promise<Row[]>
  /** Runs statements, for what they do. */
  exec: (text: string) => Promise<void>
}

export type FixtureStore = {
  readonly adapter: StoreAdapter
  readonly sql: RawSql
  /** Puts DATABASE_URL back, and lets go of the database. */
  readonly close: () => Promise<void>
}

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`
const databaseName = (url: string) => decodeURIComponent(new URL(url).pathname.slice(1))

/** Where a fixture's database is: the one DATABASE_URL names, with `_<name>` after it. */
export function fixtureDatabaseUrl(name: string): string {
  const main = process.env['DATABASE_URL']

  if (!main || !URL.canParse(main)) {
    throw new Error(
      `TEST_STORE=${STORE} needs DATABASE_URL: the connection string of a database made for tests`,
    )
  }

  const url = new URL(main)
  url.pathname = `${url.pathname.replace(/\/$/, '')}_${name}`
  return url.toString()
}

const PRISMA_CONFIG = `import { definePrismaConfig } from '@prisma/cli-engine'
import { defineConfig as ormConfig } from '@prisma/orm-postgres/config'

// Written by tests/support/fixture-store.ts: a fixture Spool's own Prisma project.
export default definePrismaConfig({
  orm: ormConfig({
    contract: './prisma/schema.prisma',
    db: {
      connection: process.env['DATABASE_URL'] ?? '',
    },
  }),
})
`

/** The fixture databases made ready in this run, and their contracts: each is pushed once. */
const ready = new Map<string, { url: string; contract: object }>()

/** Empties the given tables of a database, those that are there. */
async function truncate(url: string, tables: readonly string[]): Promise<void> {
  const database = new SQL(url)

  try {
    const there = await database<{ name: string }[]>`
      select tablename as name from pg_tables
      where schemaname = 'public' and tablename in ${database(tables)}`

    if (there.length > 0) {
      await database.unsafe(
        `truncate ${there.map((t) => `"public".${ident(t.name)}`).join(', ')} cascade`,
      )
    }
  } finally {
    await database.close()
  }
}

/**
 * Makes a fixture's database ready: there, empty, and with the schema of the
 * Spool now defined. `again` pushes the schema even if this run did already (a
 * test before may have dropped an index).
 */
async function prepare(name: string, again: boolean) {
  const made = spool()
  const { schema } = generatePrisma(made.config, tableKeepersOf(made))
  const tables = allTables(made.config, tableKeepersOf(made)).map((t) => t.name)
  const key = `${name}\n${schema}`
  const known = ready.get(key)
  const url = known?.url ?? fixtureDatabaseUrl(name)

  if (!databaseName(url).endsWith(`_${name}`)) {
    throw new Error(`Refusing to prepare "${databaseName(url)}": it is not the fixture's database`)
  }

  if (!known) {
    const server = new SQL(process.env['DATABASE_URL'] ?? '')

    try {
      const [there] =
        await server`select 1 as n from pg_database where datname = ${databaseName(url)}`

      if (!there) {
        await server.unsafe(`create database ${ident(databaseName(url))}`)
      }
    } finally {
      await server.close()
    }
  }

  if (known && !again) {
    return known
  }

  // Emptied before the push: rows a test left that break a rule would stop its index being made.
  await truncate(url, tables)

  const project = new URL(`../fixtures/stores/${name}/`, import.meta.url)
  const schemaFile = Bun.file(new URL('prisma/schema.prisma', project))
  const contractFile = Bun.file(new URL('prisma/schema.json', project))
  const cwd = project.pathname

  if (
    !(await schemaFile.exists()) ||
    (await schemaFile.text()) !== schema ||
    !(await contractFile.exists())
  ) {
    await Bun.write(new URL('prisma.config.ts', project), PRISMA_CONFIG)
    await Bun.write(schemaFile, schema)
    await $`bun --bun x prisma contract emit`.cwd(cwd).quiet()
  }

  await $`bun --bun x prisma db update`
    .cwd(cwd)
    .env({ ...process.env, DATABASE_URL: url })
    .quiet()

  const prepared = { url, contract: await contractFile.json() }
  ready.set(key, prepared)
  return prepared
}

/** One PGlite for each fixture that is shared between test files, for the whole run. */
const shared = new Map<string, PGlite>()

/**
 * Defines a fixture Spool (`options`, with the store this function chooses) and
 * says what its store is. `name` names its database on Postgres. With `shared`,
 * the files that open it in one run share its rows: one PGlite, a database
 * emptied once. Without, each file starts with none (on Postgres: emptied, and
 * its schema pushed again). With `bare`, the Spool has no built-in module but those it lists.
 */
export async function openFixtureStore(
  name: string,
  options: Omit<SpoolOptions, 'database'>,
  { shared: share = false, bare = false }: { shared?: boolean; bare?: boolean } = {},
): Promise<FixtureStore> {
  // Every fixture is the whole CRM the starter is, with its own modules after: the schema a fixture
  // was pushed with has every built-in feature's tables. `bare` is a Spool with its own modules only.
  const whole = bare
    ? options
    : { ...options, modules: [...everyFeature, ...(options.modules ?? [])] }

  if (STORE === 'pglite') {
    const client = share ? (shared.get(name) ?? (await PGlite.create())) : await PGlite.create()

    if (share) {
      shared.set(name, client)
    }

    const adapter = pglite({ client })
    defineSpool({ ...whole, database: adapter })

    return {
      adapter,
      sql: {
        query: async <Row>(text: string) => (await client.query<Row>(text)).rows,
        exec: async (text) => {
          await client.exec(text)
        },
      },
      close: () => (share ? Promise.resolve() : client.close()),
    }
  }

  if (STORE !== 'postgres' && STORE !== 'prisma') {
    throw new Error(`TEST_STORE is "${STORE}"; use "pglite", "postgres" or "prisma"`)
  }

  const main = process.env['DATABASE_URL']

  // Defined first on an adapter that is never connected, for the schema the Spool has.
  defineSpool({ ...whole, database: postgres() })
  const { url, contract } = await prepare(name, !share)

  // The adapters read DATABASE_URL when they connect: while the file runs, it names the fixture's.
  process.env['DATABASE_URL'] = url
  const adapter = STORE === 'prisma' ? prisma({ contract }) : postgres()
  defineSpool({ ...whole, database: adapter })
  const raw = new SQL(url)

  return {
    adapter,
    sql: {
      query: async <Row>(text: string) => {
        const rows: Row[] = await raw.unsafe(text)
        return rows
      },
      exec: async (text) => {
        await raw.unsafe(text).simple()
      },
    },
    close: async () => {
      await raw.close()
      process.env['DATABASE_URL'] = main ?? ''
    },
  }
}
