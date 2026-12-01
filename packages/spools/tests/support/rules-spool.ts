import { afterAll, beforeAll } from 'bun:test'

import { devAuth } from '../../src/adapters/auth/dev/server'
import { pglite } from '../../src/adapters/database/pglite/server'
import type { Extensions } from '../../src/crm/extensions'
import { disposeRuntime } from '../../src/server/runtime/app'
import { defineSpool, type Spool, spool } from '../../src/server/spool'
import { installStandIns } from '../../src/testing/run'
import crm from '../fixtures/rules.config.json' with { type: 'json' }

/** The PGlite under the fixture's Spool, for a test that must reach past the store (dropping an index). */
export let rulesDatabase: { exec: (sql: string) => Promise<unknown> } | undefined

/**
 * A Spool of its own for the tests of record rules, role access and change
 * signals (tests/fixtures/rules.config.json): jobs with a unique number, visits
 * with one open per person per job and an audited hours field, closeouts that
 * lock once submitted, append-only messages, and roles that keep the ledger
 * from some people. Always a PGlite of its own, whose tables the adapter makes
 * from the config, uniqueness rules included: the Postgres and Prisma stores
 * are not run here (see docs/database.md#tests). The Spool the preload file
 * defined is put back when the file is done.
 */
export function useRulesSpool(extensions: Extensions = {}): void {
  let before: Spool
  let close: () => Promise<void>

  beforeAll(async () => {
    before = spool()
    const { PGlite } = await import('@electric-sql/pglite')
    const client = await PGlite.create()
    rulesDatabase = client
    close = () => client.close()
    defineSpool({ crm, extensions, auth: devAuth(), database: pglite({ client }) })
    await installStandIns({})
  })

  afterAll(async () => {
    defineSpool({ ...before, crm: before.config })
    await disposeRuntime()
    await close()
  })
}

/** The fixture's config, as it is written. */
export const rulesConfig = crm
