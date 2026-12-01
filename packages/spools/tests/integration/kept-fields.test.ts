import { beforeEach, expect, test } from 'bun:test'

import * as api from '../../src/server/extension-api'
import { portalRoute } from '../../src/server/handlers'
import * as records from '../../src/server/records'
import { asSystem } from '../../src/server/scopes'
import { run } from '../../src/testing/run'
import { describe } from './portal-keys'
import { crewRequest, ids, installWorld, portalWorld, sightings, tokens } from './portal-world'

// Kept fields: what the server keeps on a record for itself (`readonly` fields), written with
// no timeline line, hooks or automations, as the server, and only by name.

portalWorld()

const make = async (values: Record<string, unknown>) =>
  (await run(asSystem(records.createRecord('checkins', values, 'seed')))).id

beforeEach(async () => {
  await installWorld()
})

describe('a kept field', () => {
  test('is written with no timeline line and no hook, and only a readonly field is', async () => {
    const id = await make({ code: 'K-1', crewId: ids.cara, jobId: ids.job, out: new Date() })
    const lines = (await run(asSystem(records.listActivities('checkins', id)))).length
    const seen = sightings.length

    const written = await api.writeKeptFields('checkins', id, { stampedBy: 'server' })
    expect(written?.['stampedBy']).toBe('server')
    expect((await run(asSystem(records.listActivities('checkins', id)))).length).toBe(lines)
    expect(sightings.length).toBe(seen)

    // A field people write is not a kept one: refused, and nothing changed.
    await expect(api.writeKeptFields('checkins', id, { code: 'K-2' })).rejects.toThrow('readonly')
    expect((await run(asSystem(records.getRecord('checkins', id))))?.['code']).toBe('K-1')
  })

  test('with `when`, only if the record still holds those values once held', async () => {
    const id = await make({ code: 'K-3', crewId: ids.cara, jobId: ids.job, out: new Date() })
    await api.writeKeptFields('checkins', id, { stampedBy: 'first' })

    const claims = await Promise.all(
      ['a', 'b', 'c'].map((who) =>
        api.writeKeptFields('checkins', id, { stampedBy: who }, { when: { stampedBy: 'first' } }),
      ),
    )

    expect(claims.filter((claim) => claim !== null)).toHaveLength(1)
  })

  test('is not written from a portal member’s request but through asSystem', async () => {
    const id = await make({ code: 'K-4', crewId: ids.cara, jobId: ids.job, out: new Date() })

    const route = portalRoute('crew', 'test.kept', async () =>
      Response.json({
        refused: await api.writeKeptFields('checkins', id, { stampedBy: 'member' }).then(
          () => false,
          () => true,
        ),
        lifted: await api.asSystem(() =>
          api.writeKeptFields('checkins', id, { stampedBy: 'route' }).then((r) => r !== null),
        ),
      }),
    )

    const answer = await route({
      request: crewRequest('/kept', { token: tokens.cara, method: 'POST', body: {} }),
      params: {},
    })

    expect(await answer.json()).toEqual({ refused: true, lifted: true })
  })
})
