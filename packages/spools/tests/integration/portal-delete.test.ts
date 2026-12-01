import { beforeEach, expect, test } from 'bun:test'

import { Effect } from 'effect'

import * as api from '../../src/server/extension-api'
import { portalRoute } from '../../src/server/handlers'
import * as records from '../../src/server/records'
import { asSystem } from '../../src/server/scopes'
import { objectTable, spool } from '../../src/server/spool'
import { Store } from '../../src/server/store/store'
import { run } from '../../src/testing/run'
import { describe } from './portal-keys'
import { crewRequest, ids, installWorld, portalWorld, secretsIn, tokens } from './portal-world'

// A member deletes a record only where their portal says (`delete: true`), only one in their
// reach to write, never one its lock holds; the records it pointed at say who deleted it.

portalWorld()

type Probe = () => Promise<unknown>
let probe: Probe = async () => null

const route = portalRoute('crew', 'test.delete', async () =>
  Response.json({ answer: (await probe()) ?? null }),
)

async function asCara(work: Probe) {
  probe = work
  const request = crewRequest('/delete', { token: tokens.cara, method: 'POST', body: {} })
  const response = await route({ request, params: {} })
  return { status: response.status, body: await response.json() }
}

const make = async (objectKey: string, values: Record<string, unknown>) =>
  (await run(asSystem(records.createRecord(objectKey, values, 'seed')))).id

const exists = async (objectKey: string, id: string) =>
  (await run(asSystem(records.getRecord(objectKey, id)))) !== null

/** Runs `work` with the crew portal's rules for `objectKey` changed, then puts them back. */
async function withRules(
  objectKey: string,
  change: (rules: Record<string, unknown>) => void,
  work: () => Promise<void>,
) {
  const rules = spool().config.portals?.['crew']?.objects[objectKey]

  if (!rules) {
    throw new Error(`the fixture's crew portal names ${objectKey}`)
  }

  const was = structuredClone(rules)
  change(rules)

  try {
    await work()
  } finally {
    for (const key of Object.keys(rules)) {
      Reflect.deleteProperty(rules, key)
    }

    Object.assign(rules, was)
  }
}

beforeEach(async () => {
  await installWorld()
})

describe('a member deleting', () => {
  test('is refused where the portal doesn’t say `delete`, and nothing goes', async () => {
    const log = await make('logs', { note: 'Mine', jobId: ids.job, crewId: ids.cara })
    const answer = await asCara(() => api.deleteRecord('logs', log, null))
    expect(answer).toEqual({ status: 403, body: { error: 'forbidden' } })
    expect(await exists('logs', log)).toBe(true)
  })

  test('deletes their own record, and the job it was on says who deleted it', async () => {
    const log = await make('logs', { note: 'Mis-tapped', jobId: ids.job, crewId: ids.cara })

    await withRules(
      'logs',
      (rules) => {
        rules['delete'] = true
      },
      async () => {
        const answer = await asCara(() => api.deleteRecord('logs', log, null))
        expect(answer).toEqual({ status: 200, body: { answer: true } })
        expect(await exists('logs', log)).toBe(false)

        const timeline = await run(asSystem(records.listActivities('jobs', ids.job)))
        const line = timeline.find((a) => a.summary.includes('Mis-tapped'))
        expect(line?.actorId).toBe(`portal:crew:${ids.cara}`)
        expect(line?.summary).toMatch(/^deleted a /)
      },
    )
  })

  test('another member’s record, or one out of the write rule, is not found, and stays', async () => {
    const evesOnMine = await make('logs', {
      note: 'Eve on Cara’s job',
      jobId: ids.job,
      crewId: ids.eve,
    })

    const evesOwn = await make('logs', { note: 'Eve', jobId: ids.otherJob, crewId: ids.eve })

    await withRules(
      'logs',
      (rules) => {
        rules['delete'] = true
        rules['rows'] = { read: { through: 'job', member: 'crew' }, write: { member: 'crew' } }
      },
      async () => {
        for (const id of [evesOnMine, evesOwn]) {
          const answer = await asCara(() => api.deleteRecord('logs', id, null))
          expect(answer).toEqual({ status: 200, body: { answer: false } })
          expect(secretsIn(answer.body)).toEqual([])
          expect(await exists('logs', id)).toBe(true)
        }
      },
    )
  })

  test('the app’s code deleting from the store itself is held to the same reach', async () => {
    const mine = await make('logs', { note: 'Mine', jobId: ids.job, crewId: ids.cara })
    const evesLog = await make('logs', { note: 'Eve', jobId: ids.job, crewId: ids.eve })

    const removeFromStore = (id: string) =>
      api.runServer(
        Effect.flatMap(Store, (store) => store.remove(objectTable('logs'), { where: { id } })),
      )

    const refused = await asCara(() => removeFromStore(mine))
    expect(refused.status).toBe(403)
    expect(await exists('logs', mine)).toBe(true)

    await withRules(
      'logs',
      (rules) => {
        rules['delete'] = true
      },
      async () => {
        expect((await asCara(() => removeFromStore(evesLog))).body.answer).toBe(0)
        expect(await exists('logs', evesLog)).toBe(true)
        expect((await asCara(() => removeFromStore(mine))).body.answer).toBe(1)
        expect(await exists('logs', mine)).toBe(false)
      },
    )
  })

  test('a record its lock holds is not deleted', async () => {
    const closed = await make('checkins', {
      code: 'C-1',
      crewId: ids.cara,
      jobId: ids.job,
      out: new Date(),
      closed: true,
    })

    await withRules(
      'checkins',
      (rules) => {
        rules['delete'] = true
      },
      async () => {
        const answer = await asCara(() => api.deleteRecord('checkins', closed, null))
        expect(answer.status).toBe(400)
        expect(await exists('checkins', closed)).toBe(true)
      },
    )
  })
})
