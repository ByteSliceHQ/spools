import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { devAuth } from '../../src/adapters/auth/dev/server'
import * as records from '../../src/server/records'
import { disposeRuntime } from '../../src/server/runtime/app'
import { defineSpool, type Spool, spool } from '../../src/server/spool'
import { installStandIns, run } from '../../src/testing/run'
import crm from '../fixtures/wide.config.json' with { type: 'json' }
import { type FixtureStore, OPENING, openFixtureStore } from '../support/fixture-store'

// A record whose relation leads to an object with more fields than one Postgres function
// call can name (tests/fixtures/wide.config.json: a job with 61 fields, and the columns every record has). Read
// whole, on each store TEST_STORE names: through Prisma, each related record was one
// `json_build_object` with two arguments a column, past Postgres's 100.

let before: Spool
let opened: FixtureStore

beforeAll(async () => {
  before = spool()
  opened = await openFixtureStore('wide', { crm, auth: devAuth() })
  await installStandIns({})
}, OPENING)

afterAll(async () => {
  defineSpool({ ...before, crm: before.config })
  await disposeRuntime()
  await opened.close()
})

const details = Object.fromEntries(
  Array.from({ length: 60 }, (_, i) => [`detail${String(i + 1).padStart(2, '0')}`, `d${i + 1}`]),
)

describe('a relation to an object with many fields', () => {
  test('the record page reads the related record whole', async () => {
    const job = await run(records.createRecord('jobs', { name: 'Kitchen', ...details }, 'script'))

    const deal = await run(
      records.createRecord('deals', { name: 'Smith', jobId: job.id }, 'script'),
    )

    const read = await run(records.getRecord('deals', deal.id))

    expect(read?.['job']).toMatchObject({
      id: job.id,
      name: 'Kitchen',
      detail01: 'd1',
      detail60: 'd60',
    })
  })

  test('a list read whole brings each related record', async () => {
    const job = await run(records.createRecord('jobs', { name: 'Bath', ...details }, 'script'))
    await run(records.createRecord('deals', { name: 'Jones', jobId: job.id }, 'script'))
    await run(records.createRecord('deals', { name: 'Nobody' }, 'script'))

    const list = await run(
      records.listRecords({ objectKey: 'deals', sort: { field: 'name', dir: 'asc' }, limit: 10 }),
    )

    const byName = new Map(list.map((row) => [row['name'], row]))

    expect(byName.get('Jones')?.['job']).toMatchObject({
      id: job.id,
      name: 'Bath',
      detail60: 'd60',
    })

    expect(byName.get('Nobody')?.['job']).toBeNull()
  })

  test('a relation read for its title only still reads', async () => {
    const job = await run(records.createRecord('jobs', { name: 'Utility', ...details }, 'script'))
    await run(records.createRecord('deals', { name: 'Brown', jobId: job.id }, 'script'))

    const list = await run(
      records.listRecords({
        objectKey: 'deals',
        relations: 'titles',
        sort: { field: 'name', dir: 'asc' },
      }),
    )

    expect(list.find((row) => row['name'] === 'Brown')?.['job']).toMatchObject({ name: 'Utility' })
  })
})
