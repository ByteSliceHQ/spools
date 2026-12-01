import { afterAll, beforeAll } from 'bun:test'

import { devAuth } from '../../src/adapters/auth/dev/server'
import type { Extensions } from '../../src/crm/extensions'
import { disposeRuntime } from '../../src/server/runtime/app'
import { defineSpool, type Spool, spool } from '../../src/server/spool'
import { installStandIns } from '../../src/testing/run'
import crm from '../fixtures/rules.config.json' with { type: 'json' }
import { type FixtureStore, OPENING, openFixtureStore, type RawSql } from './fixture-store'

/** The database under the fixture's Spool, for a test that must reach past the store (dropping an index). */
export let rulesDatabase: RawSql | undefined

/**
 * A Spool of its own for the tests of record rules, role access and change
 * signals (tests/fixtures/rules.config.json): jobs with a unique number, visits
 * with one open per person per job and an audited hours field, closeouts that
 * lock once submitted, append-only messages, and roles that keep the ledger
 * from some people. On the store TEST_STORE names (tests/support/fixture-store.ts):
 * a PGlite of its own, whose tables the adapter makes from the config, or a
 * Postgres database of its own (`_rules`) whose tables and uniqueness indexes
 * Prisma makes from the fixture's schema. Each file starts with no records.
 * The Spool the preload file defined is put back when the file is done.
 */
export function useRulesSpool(extensions: Extensions = {}): void {
  let before: Spool
  let opened: FixtureStore

  beforeAll(async () => {
    before = spool()
    opened = await openFixtureStore('rules', { crm, extensions, auth: devAuth() })
    rulesDatabase = opened.sql
    await installStandIns({})
  }, OPENING)

  afterAll(async () => {
    defineSpool({ ...before, crm: before.config })
    await disposeRuntime()
    await opened.close()
  })
}

/** The fixture's config, as it is written. */
export const rulesConfig = crm
