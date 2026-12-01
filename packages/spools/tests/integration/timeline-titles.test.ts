import { beforeEach, describe, expect, test } from 'bun:test'

import * as records from '../../src/server/records'
import { asSystem } from '../../src/server/scopes'
import * as service from '../../src/server/service'
import { Activity } from '../../src/server/store/tables'
import { db, run } from '../../src/testing/run'
import { ids, installWorld, portalWorld, users } from './portal-world'

// A line on a record's timeline is read by everyone who reads the record, and kept for good. It
// never names a record of an object one of them is kept from by role access: in the portal
// fixture `assistant.deny` keeps clients from the assistant, which reads jobs and their timelines.

portalWorld()

beforeEach(async () => {
  await installWorld()
})

const olive = { id: users.olive.id, email: 'olive@office.example', name: 'Olive Office' }

describe('a relation to an object someone is kept from', () => {
  test('a change says the field changed, never the record it now points at', async () => {
    const client = (
      await run(asSystem(records.createRecord('clients', { name: 'Zed Hidden Ltd' }, 'seed')))
    ).id

    await run(asSystem(service.updateRecord('jobs', ids.otherJob, { clientId: client }, olive)))

    const lines = await run(asSystem(records.listActivities('jobs', ids.otherJob)))
    expect(lines.map((line) => line.summary)).toContain('updated Client')
    expect(JSON.stringify(lines)).not.toContain('Zed Hidden')
  })

  test('lines written before are rewritten by `spools timeline redact`', async () => {
    const old = await db.insert(Activity, {
      objectKey: 'jobs',
      recordId: ids.otherJob,
      kind: 'change',
      summary: 'changed Client to Ada Client',
      actor: 'Olive Office',
    })

    expect(await run(asSystem(service.redactHiddenTitles()))).toBeGreaterThanOrEqual(1)
    const lines = await run(asSystem(records.listActivities('jobs', ids.otherJob)))
    expect(lines.find((line) => line.id === old.id)?.summary).toBe('updated Client')
    expect(JSON.stringify(lines)).not.toContain('to Ada Client')
  })
})
