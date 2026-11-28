#!/usr/bin/env bun
/**
 * One server for the browser tests (e2e/playwright.config.ts starts it): the
 * harness build of the app on a database of its own.
 *
 * PGlite keeps its data in `.data/pglite` under the directory the process runs
 * in, so this runs in `e2e/.data/<E2E_NAME>`: emptied, then seeded (the
 * starter's records, then the tags of e2e/seed.ts), each time.
 * The database a developer uses (`apps/starter/.data`) and their `.env` are
 * never read. It serves what `vite build --config vite.config.e2e.ts` left in
 * `dist/`.
 *
 *   E2E_NAME     the data folder, one per server (default `staff`)
 *   PORT         where it listens, on localhost only
 *   E2E_SCOPES   "1" for the starter with record scopes (e2e/scoped.ts), seeded in two branches
 */
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const starter = join(import.meta.dir, '..')
const dir = join(import.meta.dir, '.data', process.env['E2E_NAME'] || 'staff')

rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })

// Blank, not unset: a database or a sign-in key in the shell must not reach either process.
const env = {
  ...process.env,
  DATABASE_URL: '',
  POSTGRES_URL: '',
  CLERK_SECRET_KEY: '',
  HOST: 'localhost',
  // The tags the tests of many-to-many relations use (e2e/tags.ts): in the config, then seeded below.
  E2E_TAGS: 'on',
  CRM_GUIDES: process.env['CRM_GUIDES'] || 'off',
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
}

// The starter's own records first, then the harness's tags on some of them. The scoped server
// has records in two branches instead, made with its own config (e2e/scoped.ts). One at a
// time: PGlite is one process's.
const seeds =
  process.env['E2E_SCOPES'] === '1' ? ['e2e/seed-scoped.ts'] : ['scripts/seed.ts', 'e2e/seed.ts']

for (const script of seeds) {
  const seed = Bun.spawnSync(['bun', join(starter, script)], {
    cwd: dir,
    env,
    stdout: 'inherit',
    stderr: 'inherit',
  })

  if (seed.exitCode !== 0) {
    console.error(`The test database could not be seeded (${script}).`)
    process.exit(1)
  }
}

const server = Bun.spawn(['bun', join(starter, 'server.prod.ts')], {
  cwd: dir,
  env,
  stdout: 'inherit',
  stderr: 'inherit',
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.kill(signal))
}

process.exit(await server.exited)
