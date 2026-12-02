import { beforeEach, describe, expect, test } from 'bun:test'

import * as api from '../../src/server/extension-api'
import * as records from '../../src/server/records'
import { asSystem } from '../../src/server/scopes'
import * as service from '../../src/server/service'
import { run } from '../../src/testing/run'
import { doorWorld, installWorld } from './door-world'

// Kept fields: what the server keeps on a record for itself (`readonly` fields: a job's
// `messageCount` in the rules fixture), written with no timeline line, hooks or automations, as
// the server, and only by name.

doorWorld()

const office = { id: 'user_olive', email: 'olive@example.com', name: 'Olive Office' }

const job = async (name: string) =>
  (await run(asSystem(service.createRecord('jobs', { name }, office)))).id

beforeEach(async () => {
  await installWorld()
})

describe('a kept field', () => {
  test('is written with no timeline line, and only a readonly field is', async () => {
    const id = await job('Kept: counted')
    const lines = (await run(asSystem(records.listActivities('jobs', id)))).length

    const written = await api.writeKeptFields('jobs', id, { messageCount: 3 })
    expect(written?.['messageCount']).toBe(3)
    expect((await run(asSystem(records.listActivities('jobs', id)))).length).toBe(lines)

    // A field people write is not a kept one: refused, and nothing changed.
    await expect(api.writeKeptFields('jobs', id, { name: 'Renamed' })).rejects.toThrow('readonly')
    expect((await run(asSystem(records.getRecord('jobs', id))))?.['name']).toBe('Kept: counted')

    // A person still can't write it through the service.
    await expect(
      run(service.updateRecord('jobs', id, { messageCount: 9 }, office)),
    ).rejects.toThrow()
  })

  test('with `when`, only if the record still holds those values once held', async () => {
    const id = await job('Kept: claimed')
    await api.writeKeptFields('jobs', id, { messageCount: 1 })

    const claims = await Promise.all(
      [2, 3, 4].map((count) =>
        api.writeKeptFields('jobs', id, { messageCount: count }, { when: { messageCount: 1 } }),
      ),
    )

    expect(claims.filter((claim) => claim !== null)).toHaveLength(1)
  })
})
