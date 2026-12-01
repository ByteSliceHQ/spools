import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { Effect } from 'effect'

import type { CrmRecord } from '../../src/server/records'
import * as records from '../../src/server/records'
import { Invalid } from '../../src/server/runtime/errors'
import * as service from '../../src/server/service'
import { crmConfig, objectTable } from '../../src/server/spool'
import { Store } from '../../src/server/store/store'
import { failure, run } from '../../src/testing/run'
import { useRulesSpool } from '../support/rules-spool'

// A record held by its parent's state (`parentLock`): visits of a closed job are not added,
// changed or deleted, whoever asks, checked with the job held. And `beforeDelete`, which refuses.

const person = { id: 'user_pat', email: 'pat@example.com', name: 'Pat Office' }
const deleted: string[] = []

useRulesSpool({
  hooks: {
    beforeDelete: ({ objectKey, record }: { objectKey: string; record: CrmRecord }) => {
      if (objectKey === 'visits' && record['member'] === 'Keep me') {
        throw new Error('This visit is kept for the audit.')
      }
    },
    afterDelete: ({ record }: { record: CrmRecord }) => {
      deleted.push(record.id)
    },
  },
})

beforeAll(() => {
  const visits = crmConfig().objects['visits']

  if (!visits) {
    throw new Error('the rules fixture has visits')
  }

  visits.parentLock = { on: 'job', when: { field: 'status', equals: 'closed' } }
})

afterAll(() => {
  const visits = crmConfig().objects['visits']

  if (visits) {
    delete visits.parentLock
  }
})

const job = async (name: string) => (await run(service.createRecord('jobs', { name }, person))).id

const visit = async (jobId: string, member = 'Sam') =>
  (await run(service.createRecord('visits', { member, jobId, checkedOutAt: new Date() }, person)))
    .id

const close = (jobId: string) =>
  run(service.updateRecord('jobs', jobId, { status: 'closed' }, person))

describe('a record held by its parent’s state', () => {
  test('is not changed, deleted or added to once its parent meets the lock, whoever asks', async () => {
    const open = await job('Parent lock: open')
    const shut = await job('Parent lock: shut')
    const before = await visit(shut)
    const elsewhere = await visit(open)
    await close(shut)

    const refusals = [
      await failure(service.updateRecord('visits', before, { hours: 3 }, person)),
      await failure(records.updateRecord('visits', before, { hours: 3 })),
      await failure(service.deleteRecord('visits', before, person)),
      await failure(service.createRecord('visits', { member: 'Ann', jobId: shut }, person)),
      // Moved onto a locked parent, as much as off one.
      await failure(service.updateRecord('visits', elsewhere, { jobId: shut }, person)),
      await failure(service.updateRecord('visits', before, { jobId: open }, person)),
    ]

    for (const refused of refusals) {
      expect(refused).toBeInstanceOf(Invalid)
      expect((refused as Invalid).message).toContain('its job is locked')
    }

    expect((await run(records.getRecord('visits', before)))?.['hours']).toBeNull()
    expect((await run(records.getRecord('visits', elsewhere)))?.['jobId']).toBe(open)

    // A visit of an open job is changed as before.
    const changed = await run(service.updateRecord('visits', elsewhere, { hours: 2 }, person))
    expect(changed?.['hours']).toBe(2)
  })

  test('waits for a parent that is being changed, and then sees it as changed', async () => {
    const jobId = await job('Parent lock: racing')
    const visitId = await visit(jobId)

    let held!: () => void

    const holding = new Promise<void>((resolve) => {
      held = resolve
    })

    // The job is held, as its own change holds it, and closed a moment later.
    const closing = run(
      Effect.gen(function* () {
        const store = yield* Store

        yield* store.transaction(
          Effect.gen(function* () {
            yield* store.lock(objectTable('jobs'), { where: { id: jobId } })
            yield* Effect.sync(held)
            yield* Effect.sleep('150 millis')
            yield* store.update(objectTable('jobs'), { where: { id: jobId } }, { status: 'closed' })
          }),
        )
      }),
    )

    await holding
    const editing = failure(service.updateRecord('visits', visitId, { hours: 5 }, person))
    await closing
    expect(await editing).toBeInstanceOf(Invalid)
    expect((await run(records.getRecord('visits', visitId)))?.['hours']).toBeNull()
  })
})

describe('beforeDelete', () => {
  test('refuses a delete by throwing: the record stays, and afterDelete is not told', async () => {
    const jobId = await job('Before delete')
    const kept = await visit(jobId, 'Keep me')
    const gone = await visit(jobId, 'Let go')

    const refused = await failure(service.deleteRecord('visits', kept, person))
    expect((refused as Error).message).toContain('kept for the audit')
    expect(await run(records.getRecord('visits', kept))).not.toBeNull()
    expect(deleted).not.toContain(kept)

    expect(await run(service.deleteRecord('visits', gone, person))).toBe(true)
    expect(deleted).toContain(gone)
  })
})
