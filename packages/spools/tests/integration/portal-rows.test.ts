import { beforeAll, beforeEach, expect, test } from 'bun:test'

import { Effect } from 'effect'

import * as api from '../../src/server/extension-api'
import { portalRoute } from '../../src/server/handlers'
import * as records from '../../src/server/records'
import { asSystem } from '../../src/server/scopes'
import { recordKey } from '../../src/server/signals'
import { objectTable, spool } from '../../src/server/spool'
import { backRelation } from '../../src/server/store/objects'
import { eq, some } from '../../src/server/store/query'
import { Store } from '../../src/server/store/store'
import { run } from '../../src/testing/run'
import { describe } from './portal-keys'
import { crewRequest, ids, installWorld, portalWorld, secretsIn, tokens } from './portal-world'

// Which records a member reaches (`rows` in tests/fixtures/portal.config.json): jobs whose crew
// is theirs, logs and check-ins of theirs, notices on a job of theirs, and every client and crew.
// Cara's job is `ids.job`; `ids.otherJob` is Eve's. A record out of reach is not there, whichever
// way the app's code asks.

portalWorld()

type Probe = () => Promise<unknown>
let probe: Probe = async () => null

const route = portalRoute('crew', 'test.rows', async () =>
  Response.json({ answer: (await probe()) ?? null }),
)

async function asCara(work: Probe, token: string = tokens.cara) {
  probe = work
  const response = await route({ request: crewRequest('/rows', { token }), params: {} })
  return { status: response.status, body: await response.json() }
}

/** A log of Cara's, made by the office on Eve's job: in her reach, the job it points at not. */
let strayLog = ''
/** A notice on each job. */
const notices = { mine: '', theirs: '' }

beforeAll(async () => {
  const make = async (objectKey: string, values: Record<string, unknown>) =>
    (await run(asSystem(records.createRecord(objectKey, values, 'seed')))).id

  strayLog = await make('logs', { note: 'Covered for Eve', jobId: ids.otherJob, crewId: ids.cara })
  notices.mine = await make('notices', { text: 'Bring ladders', jobId: ids.job })
  notices.theirs = await make('notices', { text: 'SECRET-notice of Eve', jobId: ids.otherJob })
})

beforeEach(async () => {
  await installWorld()
})

describe('a member reaches only their own records', () => {
  test('a list, a count and a record by id: another crew’s job is not there', async () => {
    const list = await asCara(() => api.listRecords({ objectKey: 'jobs', limit: 50 }))
    expect(list.body.answer.map((job: { id: string }) => job.id)).toEqual([ids.job])

    const counted = await asCara(() => api.countMatching({ objectKey: 'jobs' }))
    expect(counted.body.answer).toBe(1)

    const other = await asCara(() => api.getRecord('jobs', ids.otherJob))
    expect(other.body.answer).toBeNull()
  })

  test('a change to another crew’s job is not found, through the service and the record layer alike', async () => {
    const service = await asCara(() =>
      api.updateRecord('jobs', ids.otherJob, { stage: 'done' }, null),
    )

    expect(service.body.answer).toBeNull()

    const raw = await asCara(() =>
      api.runServer(records.changeRecord('jobs', ids.otherJob, { stage: 'done' })),
    )

    expect(raw.body.answer).toBeNull()

    // The app's Effect code reaching the store itself changes and holds nothing out of reach.
    const store = await asCara(() =>
      api.runServer(
        Effect.gen(function* () {
          const db = yield* Store
          return yield* db.update(
            objectTable('jobs'),
            { where: { id: ids.otherJob } },
            { stage: 'done' },
          )
        }),
      ),
    )

    expect(store.body.answer).toBe(0)
    const job = await run(asSystem(records.getRecord('jobs', ids.otherJob)))
    expect(job?.['stage']).not.toBe('done')
  })

  test('an upload to, or a link into, another crew’s job is not found', async () => {
    const upload = await asCara(() =>
      api.startPortalUpload(
        {
          objectKey: 'jobs',
          recordId: ids.otherJob,
          folder: 'Photos',
          name: 'site.jpg',
          sizeBytes: 10,
          sha256: 'a'.repeat(64),
          contentType: 'image/jpeg',
        },
        { accept: ['image/jpeg'], maxBytes: 1000 },
      ),
    )

    expect(upload).toEqual({ status: 404, body: { error: 'not_found' } })

    const link = await asCara(() =>
      api.portalFileLink({
        objectKey: 'jobs',
        recordId: ids.otherJob,
        folder: 'Photos',
        fileId: '00000000-0000-4000-8000-999999999999',
      }),
    )

    expect(link).toEqual({ status: 404, body: { error: 'not_found' } })
  })

  test('a change signal of another crew’s job says nothing', async () => {
    const keys = [recordKey('jobs', ids.job), recordKey('jobs', ids.otherJob)]
    const { body } = await asCara(() => api.changedSince(keys))
    const [mine, theirs] = (body.answer.token as string).split('.')
    expect(mine).not.toBe('-')
    expect(theirs).toBe('-')
  })

  test('a related record out of reach comes back as its id only', async () => {
    const { body } = await asCara(() => api.getRecord('logs', strayLog))
    expect(body.answer.jobId).toBe(ids.otherJob)
    expect(body.answer.job ?? null).toBeNull()
    expect(JSON.stringify(body)).not.toContain('Bathroom')
  })

  test('a condition through a relation is about the records in reach at its other end', async () => {
    const { body } = await asCara(() =>
      api.runServer(
        Effect.gen(function* () {
          const db = yield* Store
          return yield* db.find(objectTable('clients'), {
            filter: some(backRelation('jobs', 'client'), eq('title', 'Bathroom refit')),
            select: ['id'],
          })
        }),
      ),
    )

    expect(body.answer).toEqual([])
  })

  test('through a relation: notices of their own jobs only', async () => {
    const { body } = await asCara(() => api.listRecords({ objectKey: 'notices', limit: 50 }))
    const found = body.answer.map((n: { id: string }) => n.id)
    expect(found).toContain(notices.mine)
    expect(found).not.toContain(notices.theirs)
    expect(body.answer.every((n: { jobId: string }) => n.jobId === ids.job)).toBe(true)
    expect(secretsIn(body)).toEqual([])
  })
})

describe('a record a member makes is in their reach', () => {
  test('the member field is set to them when they leave it out', async () => {
    const { status, body } = await asCara(() =>
      api.createRecord('logs', { note: 'On my way', jobId: ids.job }, null),
    )

    expect(status).toBe(200)
    const made = await run(asSystem(records.getRecord('logs', body.answer.id)))
    expect(made?.['crewId']).toBe(ids.cara)
  })

  test('naming another member is refused, and nothing is made', async () => {
    const before = await run(asSystem(records.countMatching({ objectKey: 'logs' })))

    const { status } = await asCara(() =>
      api.createRecord('logs', { note: 'As Eve', jobId: ids.job, crewId: ids.eve }, null),
    )

    expect(status).toBe(403)
    expect(await run(asSystem(records.countMatching({ objectKey: 'logs' })))).toBe(before)
  })

  test('through a relation: a notice on another crew’s job is not found', async () => {
    const mine = await asCara(() =>
      api.createRecord('notices', { text: 'Gate is open', jobId: ids.job }, null),
    )

    expect(mine.status).toBe(200)

    const theirs = await asCara(() =>
      api.createRecord('notices', { text: 'Gate is shut', jobId: ids.otherJob }, null),
    )

    expect(theirs.status).toBe(404)
  })
})

describe('a relation a member sets leads to a record they reach', () => {
  const NOWHERE = '00000000-0000-4000-8000-000000000000'

  test('a record on another crew’s job, or on a job that isn’t there, is the same not found, and nothing is made', async () => {
    const count = async () =>
      (await run(asSystem(records.countMatching({ objectKey: 'logs' })))) +
      (await run(asSystem(records.countMatching({ objectKey: 'checkins' }))))

    const before = await count()

    const tries = [
      () => api.createRecord('logs', { note: 'on Eve’s job', jobId: ids.otherJob }, null),
      () => api.createRecord('logs', { note: 'on no job', jobId: NOWHERE }, null),
      () => api.createRecord('checkins', { code: `X-${Date.now()}`, jobId: ids.otherJob }, null),
      () => api.createRecord('checkins', { code: `Y-${Date.now()}`, jobId: NOWHERE }, null),
    ]

    const answers = []

    for (const attempt of tries) {
      answers.push(await asCara(attempt))
    }

    expect(answers).toEqual(answers.map(() => ({ status: 404, body: { error: 'not_found' } })))
    expect(await count()).toBe(before)
  })

  test('a change that points a relation at a record out of reach is not found, and changes nothing', async () => {
    const rules = spool().config.portals?.['crew']?.objects['checkins']

    if (!rules?.update) {
      throw new Error('the fixture’s crew portal changes check-ins')
    }

    const was = rules.update
    rules.update = [...was, 'job']

    // One open check-in per crew and job (the fixture's uniqueness rule): end any left open.
    const open = await run(
      asSystem(records.listRecords({ objectKey: 'checkins', where: { out: null }, limit: 500 })),
    )

    for (const row of open) {
      await run(
        asSystem(records.updateRecord('checkins', row.id, { out: new Date().toISOString() })),
      )
    }

    try {
      const made = await asCara(() =>
        api.createRecord('checkins', { code: `M-${Date.now()}`, jobId: ids.job }, null),
      )

      const id = made.body.answer.id

      for (const jobId of [ids.otherJob, NOWHERE]) {
        const moved = await asCara(() => api.updateRecord('checkins', id, { jobId }, null))
        expect(moved).toEqual({ status: 404, body: { error: 'not_found' } })
      }

      // The app's Effect code reaching the store itself is held the same way.
      const raw = await asCara(() =>
        api.runServer(
          Effect.gen(function* () {
            const db = yield* Store
            return yield* db.update(
              objectTable('checkins'),
              { where: { id } },
              { jobId: ids.otherJob },
            )
          }),
        ),
      )

      expect(raw.status).toBe(403)
      const stored = await run(asSystem(records.getRecord('checkins', id)))
      expect(stored?.['jobId']).toBe(ids.job)
    } finally {
      rules.update = was
    }
  })
})

describe('a condition in `rows`', () => {
  test('keeps records that meet it from members, and a new one must not meet it', async () => {
    const portal = spool().config.portals?.['crew']?.objects['jobs']

    if (!portal) {
      throw new Error('the fixture has a crew portal that reads jobs')
    }

    const was = portal.rows
    portal.rows = { member: 'crew', unless: { field: 'stage', equals: 'done' } }

    try {
      await run(asSystem(records.updateRecord('jobs', ids.job, { stage: 'done' })))
      const done = await asCara(() => api.getRecord('jobs', ids.job))
      expect(done.body.answer).toBeNull()

      await run(asSystem(records.updateRecord('jobs', ids.job, { stage: 'onSite' })))
      const open = await asCara(() => api.getRecord('jobs', ids.job))
      expect(open.body.answer).toMatchObject({ id: ids.job, stage: 'onSite' })
    } finally {
      portal.rows = was
      await run(asSystem(records.updateRecord('jobs', ids.job, { stage: 'booked' })))
    }
  })
})
