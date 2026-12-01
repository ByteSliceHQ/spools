import { beforeEach, expect, test } from 'bun:test'

import { Effect } from 'effect'

import * as api from '../../src/server/extension-api'
import { portalRoute } from '../../src/server/handlers'
import * as records from '../../src/server/records'
import { portalRoute as effectPortalRoute } from '../../src/server/runtime/boundary'
import { asSystem } from '../../src/server/scopes'
import { objectTable } from '../../src/server/spool'
import { Store } from '../../src/server/store/store'
import { Activity } from '../../src/server/store/tables'
import { run } from '../../src/testing/run'
import { describe } from './portal-keys'
import {
  crewRequest,
  ids,
  installWorld,
  portalWorld,
  secretsIn,
  sightings,
  tokens,
} from './portal-world'

// What a crew member's request reaches: the fields their portal names, and
// nothing else, by any read the app's code can make.

portalWorld()

type Probe = (member: { id: string; name: string }) => Promise<unknown>

let probe: Probe = async () => null

/** A route whose code is whatever the test says, answering with what it got. */
const route = portalRoute('crew', 'test.probe', async ({ member }) =>
  Response.json({ answer: (await probe(member)) ?? null }),
)

/** Runs `work` as Cara through a portal route, and gives back the status and what it answered. */
async function asCara(work: Probe, method = 'GET') {
  probe = work

  const request = crewRequest('/probe', {
    token: tokens.cara,
    method,
    body: method === 'GET' ? undefined : {},
  })

  const response = await route({ request, params: {} })
  return { status: response.status, body: await response.json() }
}

beforeEach(async () => {
  await installWorld()
})

describe('reading', () => {
  test('a list brings back only the read fields, and a related record only as its object allows', async () => {
    const { status, body } = await asCara(() => api.listRecords({ objectKey: 'jobs', limit: 50 }))
    expect(status).toBe(200)
    expect(secretsIn(body)).toEqual([])
    const job = body.answer.find((row: { id: string }) => row.id === ids.job)

    expect(Object.keys(job).toSorted()).toEqual(
      [
        'client',
        'clientId',
        'createdAt',
        'crew',
        'crewId',
        'id',
        'siteNotes',
        'stage',
        'title',
        'updatedAt',
      ].toSorted(),
    )

    // The client's readable fields only: no email, no tax number.
    expect(Object.keys(job.client).toSorted()).toEqual(
      ['createdAt', 'id', 'name', 'phone', 'updatedAt'].toSorted(),
    )

    expect(job.crew.name).toBe('Cara Crew')
    expect(job.crew.phone).toBeUndefined()
  })

  test('a relation to an object the portal doesn’t read is its id and nothing more', async () => {
    const { body } = await asCara(() => api.listRecords({ objectKey: 'logs', limit: 50 }))
    // `job` is readable, so the job comes back narrowed; `crew` is not in logs' read list at all.
    const [log] = body.answer
    expect(log.jobId).toBe(ids.job)
    expect(log.job.amount).toBeUndefined()
    expect(log.crewId).toBeUndefined()
    expect(log.billable).toBeUndefined()
  })

  test('asking for fields by name does not reach past the list', async () => {
    const { body } = await asCara(() =>
      api.listRecords({
        objectKey: 'jobs',
        fields: ['title', 'amount', 'officeNotes', 'tags'],
        limit: 50,
      }),
    )

    expect(secretsIn(body)).toEqual([])
    expect(body.answer[0].amount).toBeUndefined()
  })

  test('an object not in the portal is forbidden', async () => {
    const answer = await asCara(() => api.getRecord('payments', ids.payment))
    expect(answer).toEqual({ status: 403, body: { error: 'forbidden' } })
  })

  test('a condition, an order or a search on an unread field is forbidden, so nothing is learned around it', async () => {
    const attempts: Probe[] = [
      () => api.listRecords({ objectKey: 'jobs', where: { amount: '12345.67' } }),
      () =>
        api.listRecords({
          objectKey: 'jobs',
          filters: [[{ field: 'amount', op: 'gt', value: 1000 }]],
        }),
      () => api.listRecords({ objectKey: 'jobs', sort: { field: 'amount', dir: 'desc' } }),
      () => api.listRecords({ objectKey: 'jobs', q: 'margin' }),
      () => api.countMatching({ objectKey: 'jobs', where: { officeNotes: 'x' } }),
      () =>
        api.listRecords({ objectKey: 'jobs', sort: { field: 'client', dir: 'asc' } }).then(() =>
          api.listRecords({
            objectKey: 'clients',
            where: { email: 'SECRET-ada@client.example' },
          }),
        ),
    ]

    for (const attempt of attempts) {
      expect(await asCara(attempt)).toEqual({ status: 403, body: { error: 'forbidden' } })
    }
  })

  test('the app’s Effect code reaching the store itself is held to the same fields', async () => {
    const effectRoute = effectPortalRoute('crew', 'test.effect', () =>
      Effect.gen(function* () {
        const store = yield* Store
        const rows = yield* store.find(objectTable('jobs'), { where: { id: ids.job } })
        return Response.json(rows)
      }),
    )

    const response = await effectRoute({
      request: crewRequest('/e', { token: tokens.cara }),
      params: {},
    })

    const rows = await response.json()
    expect(secretsIn(rows)).toEqual([])
    expect(rows[0].title).toBe('Kitchen fit-out')
    expect(rows[0].amount).toBeUndefined()

    const timeline = effectPortalRoute('crew', 'test.timeline', () =>
      Effect.gen(function* () {
        const store = yield* Store
        return Response.json(yield* store.find(Activity, { limit: 5 }))
      }),
    )

    const refused = await timeline({
      request: crewRequest('/t', { token: tokens.cara }),
      params: {},
    })

    expect(refused.status).toBe(403)
  })

  test('asSystem is the escape, and the only one', async () => {
    const { body } = await asCara(() => api.asSystem(() => api.getRecord('jobs', ids.job)))
    expect(body.answer.amount).toBe('12345.67')
  })
})

/**
 * Every function `@swirls/spools/extensions` exports, and what it does in a
 * portal member's request. A function added there doesn't pass this test until
 * it is put in one of these lists, and each read is tried to see that nothing
 * a portal doesn't name reaches the answer.
 */
const READS: Record<string, Probe> = {
  getRecord: () => api.getRecord('jobs', ids.job),
  getRecordOfAnother: () => api.getRecord('clients', ids.client),
  listRecords: () => api.listRecords({ objectKey: 'jobs', limit: 50 }),
  listRecordsTitles: () => api.listRecords({ objectKey: 'jobs', relations: 'titles' }),
  listRecordsNone: () => api.listRecords({ objectKey: 'jobs', relations: 'none' }),
  listRecordsCrews: () => api.listRecords({ objectKey: 'crews' }),
  listRecordsClients: () => api.listRecords({ objectKey: 'clients' }),
  listRecordsLogs: () => api.listRecords({ objectKey: 'logs' }),
  countMatching: () => api.countMatching({ objectKey: 'jobs' }),
  // Marks only, and "-" for what the portal doesn't read (portal-rules.test.ts).
  changedSince: () => api.changedSince([`jobs:${ids.job}`, 'payments']),
}

/** Refused in a portal member's request: they reach what no portal names. */
const REFUSED: Record<string, Probe> = {
  writeKeptFields: () => api.writeKeptFields('checkins', ids.job, { stampedBy: 'x' }),
  sealText: () => api.sealText('x', 'jobs:1'),
  openText: () => api.openText('x', 'jobs:1'),
  vaultProblem: () => api.vaultProblem(),
  listActivities: () => api.listActivities('jobs', ids.job),
  addActivity: () =>
    api.addActivity({ objectKey: 'jobs', recordId: ids.job, kind: 'note', summary: 'x' }),
  listTasks: () => api.listTasks({ objectKey: 'jobs', recordId: ids.job }),
  createTask: () => api.createTask({ title: 'x', objectKey: 'jobs', recordId: ids.job }, 'x'),
  updateTask: () => api.updateTask('x', { title: 'y' }),
  deleteTask: () => api.deleteTask('x'),
  listNotes: () => api.listNotes({ objectKey: 'jobs', recordId: ids.job }),
  createNote: () =>
    api.createNote(
      { title: 'x', body: 'y', objectKey: 'jobs', recordId: ids.job },
      { id: 'x', name: 'x' },
    ),
  listCrmUsers: () => api.listCrmUsers(),
  getAccessToken: () => api.getAccessToken('x'),
  findConnections: () => api.findConnections({}),
  recordFolder: () => api.recordFolder('jobs', ids.job),
  shareRecordFolder: () =>
    api.shareRecordFolder(
      { objectKey: 'jobs', recordId: ids.job },
      { objectKey: 'jobs', recordId: ids.otherJob },
    ),
  runTarget: () =>
    api.runTarget('local:nothing', {
      objectKey: 'jobs',
      record: { id: ids.job, createdAt: new Date(), updatedAt: new Date() },
      actor: null,
      trigger: 'x',
    }),
  deleteRecord: () => api.deleteRecord('jobs', ids.job, null),
}

/** Writes, files and helpers: tried in their own tests. */
const ELSEWHERE = [
  'hitLimit',
  'consumeLimit',
  'createRecord',
  'updateRecord',
  'startPortalUpload',
  'finishPortalUpload',
  'portalFileLink',
  'listPortalFiles',
  'readPortalFile',
  'asSystem',
  'runServer',
  'filesConfigured',
  // A module's private tables: open to a member's program, as the module's own bookkeeping,
  // never CRM records (docs/portals.md). Tried in portal-modules.test.ts, on a module that has one.
  'moduleTables.find',
  'moduleTables.first',
  'moduleTables.count',
  'moduleTables.insert',
  'moduleTables.update',
  'moduleTables.remove',
]

describe('every extension-api function', () => {
  test('is classified for portals', () => {
    // A function, or each function of an object of them (`moduleTables.find`).
    const exported = Object.entries(api).flatMap(([name, value]): string[] => {
      if (typeof value === 'function') {
        return [name]
      }

      return value !== null && typeof value === 'object'
        ? Object.entries(value)
            .filter(([, member]) => typeof member === 'function')
            .map(([member]) => `${name}.${member}`)
        : []
    })

    const known = new Set([...Object.keys(READS), ...Object.keys(REFUSED), ...ELSEWHERE])
    expect(exported.filter((name) => !known.has(name))).toEqual([])
  })

  test('a read never brings back a field the portal doesn’t name', async () => {
    for (const [name, read] of Object.entries(READS)) {
      const { status, body } = await asCara(read)
      expect({ name, status }).toEqual({ name, status: 200 })
      expect({ name, secrets: secretsIn(body) }).toEqual({ name, secrets: [] })
    }
  })

  test('everything else is refused', async () => {
    for (const [name, call] of Object.entries(REFUSED)) {
      const { status, body } = await asCara(call, 'POST')
      expect({ name, status, body }).toEqual({ name, status: 403, body: { error: 'forbidden' } })
    }
  })
})

describe('writing', () => {
  test('a member makes a record with the create fields, as themself on the timeline', async () => {
    const { status, body } = await asCara(
      (member) =>
        api.createRecord(
          'logs',
          { note: 'Cabinets in', jobId: ids.job, crewId: member.id },
          // Whoever the code names, the change is the member's.
          { id: 'user_olive', email: 'olive@office.example', name: 'Olive Office' },
        ),
      'POST',
    )

    expect(status).toBe(200)
    expect(body.answer.note).toBe('Cabinets in')
    expect(body.answer.crewId).toBeUndefined()

    const made = await run(asSystem(records.getRecord('logs', body.answer.id)))
    expect(made?.createdBy).toBe(`portal:crew:${ids.cara}`)
    expect(made?.crewId).toBe(ids.cara)

    const timeline = await run(asSystem(records.listActivities('logs', body.answer.id)))

    expect(timeline.map((a) => [a.actor, a.actorId])).toEqual([
      ['Cara Crew', `portal:crew:${ids.cara}`],
    ])
  })

  test('a field the portal doesn’t let members set is refused before anything is written', async () => {
    const before = await run(asSystem(records.countMatching({ objectKey: 'logs' })))

    const answer = await asCara(
      () => api.createRecord('logs', { note: 'x', jobId: ids.job, billable: true }, null),
      'POST',
    )

    expect(answer).toEqual({ status: 403, body: { error: 'forbidden' } })
    expect(await run(asSystem(records.countMatching({ objectKey: 'logs' })))).toBe(before)
  })

  test('a member changes only the update fields, and never deletes', async () => {
    const ok = await asCara(
      () => api.updateRecord('jobs', ids.job, { stage: 'onSite' }, null),
      'POST',
    )

    expect(ok.status).toBe(200)
    expect(ok.body.answer.stage).toBe('onSite')
    expect(secretsIn(ok.body)).toEqual([])

    const amount = await asCara(
      () => api.updateRecord('jobs', ids.job, { amount: '1' }, null),
      'POST',
    )

    expect(amount).toEqual({ status: 403, body: { error: 'forbidden' } })

    const clients = await asCara(
      () => api.updateRecord('clients', ids.client, { name: 'x' }, null),
      'POST',
    )

    expect(clients).toEqual({ status: 403, body: { error: 'forbidden' } })

    const job = await run(asSystem(records.getRecord('jobs', ids.job)))
    expect(job?.amount).toBe('12345.67')

    const timeline = await run(asSystem(records.listActivities('jobs', ids.job)))
    expect(timeline[0]?.actorId).toBe(`portal:crew:${ids.cara}`)
  })

  test('the app’s hooks keep the member’s reach, and reach further only through asSystem', async () => {
    sightings.length = 0
    await asCara(() => api.updateRecord('jobs', ids.job, { stage: 'done' }, null), 'POST')
    const [seen] = sightings
    expect(seen?.where).toBe('afterUpdate')
    expect(secretsIn(seen?.jobs)).toEqual([])
    expect(JSON.stringify(seen?.jobs)).toContain('Kitchen fit-out')
    // The hook's own asSystem reached the whole record.
    expect(secretsIn(seen?.system).length).toBeGreaterThan(0)
  })
})
