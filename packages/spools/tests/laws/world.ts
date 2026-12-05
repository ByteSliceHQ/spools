import { PGlite } from '@electric-sql/pglite'
import { Effect } from 'effect'

import { pglite } from '../../src/adapters/database/pglite/server'
import type { ScopeGrant, ScopeInfo } from '../../src/core/scopes'
import { type AppServices, disposeRuntime } from '../../src/server/runtime/app'
import { Auth, type AuthAdapter } from '../../src/server/runtime/auth'
import { asSystem, asUser, Scopes } from '../../src/server/scopes'
import { defineSpool } from '../../src/server/spool'
import type { StaffUser } from '../../src/server/users'
import { installStandIns, run } from '../../src/testing/run'
import fixture from '../fixtures/scoped.config.json' with { type: 'json' }
import { everyFeature } from '../support/features'

/**
 * The Spool the laws are checked on: the scoped fixture (a business with two
 * branches, North and South) on a PGlite of its own. It is the world of
 * tests/integration/scopes-world.ts with nothing in it, made without `bun:test`
 * because the laws run under Vitest.
 *
 *   nora   holds North, and may write
 *   ned    holds North, read-only
 *   sam    holds South, and may write
 *   bo     holds both, and may write in both
 *   vera   holds both: reads North, and may write South
 *   hana   head office: every branch
 *   otto   on the access list, and holds nothing
 */

const person = (id: string, name: string): StaffUser => ({
  id: `user_${id}`,
  name,
  email: `${id}@example.com`,
})

export const people = {
  nora: person('nora', 'Nora North'),
  ned: person('ned', 'Ned Northview'),
  sam: person('sam', 'Sam South'),
  bo: person('bo', 'Bo Both'),
  vera: person('vera', 'Vera Visiting'),
  hana: person('hana', 'Hana Office'),
  otto: person('otto', 'Otto Outside'),
} as const

export type Who = keyof typeof people

const grants: Record<string, ScopeGrant[]> = {
  user_nora: [{ scope: 'north', role: 'member' }],
  user_ned: [{ scope: 'north', role: 'viewer' }],
  user_sam: [{ scope: 'south', role: 'member' }],
  user_bo: [
    { scope: 'north', role: 'member' },
    { scope: 'south', role: 'member' },
  ],
  user_vera: [
    { scope: 'north', role: 'viewer' },
    { scope: 'south', role: 'member' },
  ],
  user_hana: [{ scope: '*', role: 'headOffice' }],
  user_otto: [],
}

const branches: ScopeInfo[] = [
  { key: 'north', label: 'North' },
  { key: 'south', label: 'South' },
]

const directory = Auth.layerTest(
  Object.values(people).map((p) => ({ id: p.id, name: p.name, email: p.email, accounts: [] })),
)

const auth: AuthAdapter = {
  id: 'test',
  label: 'The test sign-in',
  session: async () => null,
  layer: directory,
}

const ENV = {
  APP_SECRET: 's'.repeat(40),
  APP_URL: 'https://api.example.com',
  CRON_SECRET: 'c'.repeat(32),
}

/** Makes the scoped Spool this process's. Call once, before the laws run. */
export async function openWorld(): Promise<void> {
  Object.assign(process.env, ENV)

  defineSpool({
    config: fixture,
    auth,
    database: pglite({ client: await PGlite.create() }),
    modules: everyFeature,
  })

  await installStandIns({ auth: directory, scopes: Scopes.layerTest(grants, branches) })
}

export const closeWorld = () => disposeRuntime()

/** Runs a program as the server itself: every branch. For checking what is really there. */
export const sys = <A, E>(program: Effect.Effect<A, E, AppServices>) => run(asSystem(program))

/** Runs a program as one of the people above, working in `wanted`: a branch, or null for all of theirs. */
export const as = <A, E>(
  who: Who,
  program: Effect.Effect<A, E, AppServices>,
  wanted: string | null,
) => run(asUser(people[who], wanted)(program))

/** How a program ended: what it gave, or the name of the typed failure it ended with. */
export const outcome = <A, E extends { readonly _tag: string }>(
  program: Effect.Effect<A, E, AppServices>,
) =>
  Effect.match(program, {
    onSuccess: (value) => ({ ok: true as const, value }),
    onFailure: (error) => ({ ok: false as const, tag: error._tag }),
  })
