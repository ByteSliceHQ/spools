import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { z } from 'zod'

import { devAuth } from '../../src/adapters/auth/dev/server'
import { sequences } from '../../src/modules'
import { hasFeature, needFeature } from '../../src/server/features'
import { operations } from '../../src/server/operations'
import * as records from '../../src/server/records'
import { disposeRuntime } from '../../src/server/runtime/app'
import { restoreSpool, spool, type Spool } from '../../src/server/spool'
import { runTool } from '../../src/server/tools'
import { failure, installStandIns, run } from '../../src/testing/run'
import config from '../fixtures/wide.config.json' with { type: 'json' }
import { type FixtureStore, OPENING, openFixtureStore } from '../support/fixture-store'

// A Spool that lists one built-in module and no other (src/core/features.ts): email sequences are
// there, and mailbox sync, marketing and contact tracking are nowhere. On each store TEST_STORE names.

let before: Spool
let opened: FixtureStore

beforeAll(async () => {
  before = spool()

  opened = await openFixtureStore(
    'features',
    { config, auth: devAuth(), modules: [sequences] },
    { bare: true },
  )

  await installStandIns({})
}, OPENING)

afterAll(async () => {
  restoreSpool(before)
  await disposeRuntime()
  await opened.close()
})

const tablesThere = async () =>
  (
    await opened.sql.query<{ name: string }>(
      `select table_name as name from information_schema.tables where table_schema = 'public'`,
    )
  ).map((row) => row.name)

describe('a Spool with one built-in module', () => {
  test('has that feature and its tables, and no other', async () => {
    expect(hasFeature('sequences')).toBe(true)
    expect(hasFeature('marketing')).toBe(false)

    // PGlite makes its tables when the store is first used.
    await run(records.createRecord('jobs', { name: 'Kitchen' }, 'script'))
    const tables = await tablesThere()

    expect(tables).toContain('sequence_runs')
    expect(tables).toContain('email_suppressions')
    expect(tables).toContain('activities')
    expect(tables).not.toContain('marketing_posts')
    expect(tables).not.toContain('marketing_ads')
    expect(tables).not.toContain('mailbox_sync')
  })

  test('answers the operations and addresses of its features only', async () => {
    const names = operations().map((operation) => operation.name)

    expect(names).toContain('email.unsubscribe')
    expect(names).toContain('records.list')
    expect(names).not.toContain('marketing.get')
    expect(names).not.toContain('mailbox.sync')
    expect(names).not.toContain('activities.log')
    expect(names).not.toContain('reports.activity')

    const { headlessServer } = await import('../../src/headless')
    const served = headlessServer()

    const ask = (path: string, init: RequestInit = {}) =>
      served.fetch(new Request(`https://api.example.com${path}`, init))

    expect((await ask('/api/v1/marketing.get', { method: 'POST' })).status).toBe(404)
    expect((await ask('/api/v1/mailbox.status', { method: 'POST' })).status).toBe(404)
    expect((await ask('/api/cron/marketing')).status).toBe(404)
    expect((await ask('/api/cron/mail-sync')).status).toBe(404)
    // Sequences are on: the link in an email is answered, and a forged one refused.
    expect((await ask('/unsubscribe?t=forged')).status).toBe(400)
    expect((await ask('/api/cron/sequences')).status).not.toBe(404)

    const session = await ask('/api/v1/session.get', { method: 'POST' })
    const answer: { data: { features: string[] } } = await session.json()

    expect(answer.data.features).toEqual(['sequences'])
  })

  test('says what switches a feature on to code that asks for one it lacks', async () => {
    expect(await failure(needFeature('marketing'))).toMatchObject({
      _tag: 'Invalid',
      message:
        'This Spool has no marketing. Add "marketing" from @swirls/spools/modules to "modules" in src/spool.server.ts.',
    })

    // The assistant has no tool of a feature that is off.
    expect(await run(runTool('marketing_context', {}))).toEqual({
      ok: false,
      error: 'Unknown tool "marketing_context"',
    })
  })

  test('works as it did for everything else: records, and what runs', async () => {
    const { headlessServer } = await import('../../src/headless')
    const served = headlessServer()

    const call = async (name: string, input?: Record<string, string>) => {
      const answer = await served.fetch(
        new Request(`https://api.example.com/api/v1/${name}`, {
          method: 'POST',
          ...(input === undefined
            ? {}
            : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }),
        }),
      )

      return {
        status: answer.status,
        body: z.object({ data: z.unknown() }).parse(await answer.json()),
      }
    }

    const job = await run(records.createRecord('jobs', { name: 'Bathroom' }, 'script'))
    const found = await call('records.get', { objectKey: 'jobs', id: job.id })

    expect(found.status).toBe(200)
    expect(found.body.data).toMatchObject({ record: { id: job.id, name: 'Bathroom' } })

    // What runs automatically is read without the tables of the features that are off.
    const overview = await call('workflows.overview')

    expect(overview.status).toBe(200)
    expect(overview.body.data).toMatchObject({ sequences: [] })
    expect(spool().features.size).toBe(1)
  })
})
