import { beforeAll, describe, expect, test } from 'bun:test'

import type { Effect } from 'effect'

import { objectAccess } from '../../src/crm/roles'
import * as api from '../../src/server/extension-api'
import { accessOfPerson, asPerson, withObjectAccess } from '../../src/server/object-access'
import * as records from '../../src/server/records'
import type { AppServices } from '../../src/server/runtime/app'
import { fromHook, Invalid, NotFound } from '../../src/server/runtime/errors'
import { asSystem } from '../../src/server/scopes'
import { deepSearch, quickIndex, suggestValues } from '../../src/server/search'
import * as service from '../../src/server/service'
import { crmConfig } from '../../src/server/spool'
import { TeamRole } from '../../src/server/store/tables'
import { runTool } from '../../src/server/tools'
import { createView, resolveViews } from '../../src/server/views'
import * as workspace from '../../src/server/workspace'
import { db, failure, run } from '../../src/testing/run'
import { useRulesSpool } from '../support/rules-spool'

// Role access (docs/roles.md#access) on the rules fixture: designers may not see
// the ledger and only read jobs and visits; viewers read everything but the
// ledger; the office (a role without `access`) and someone with no role reach
// everything. Every read path a page or the assistant has is walked for the
// ledger, which must be "not found" and never leak, not even as a relation's title.

useRulesSpool()

const office = { id: 'user_office', email: 'office@example.com', name: 'Office' }
const designer = { id: 'user_designer', email: 'designer@example.com', name: 'Dee Signer' }
const viewer = { id: 'user_viewer', email: 'viewer@example.com', name: 'Vi Ewer' }
const both = { id: 'user_both', email: 'both@example.com', name: 'Bo Th' }
const nobody = { id: 'user_none', email: 'none@example.com', name: 'No Role' }

const as =
  (user: typeof office) =>
  <A, E>(program: Effect.Effect<A, E, AppServices>) =>
    run(asPerson(user)(program))

const refused =
  (user: typeof office) =>
  <A, E>(program: Effect.Effect<A, E, AppServices>) =>
    failure(asPerson(user)(program))

let job: string
let entry: string
let message: string

beforeAll(async () => {
  for (const [email, role] of [
    [office.email, 'office'],
    [designer.email, 'designer'],
    [viewer.email, 'viewer'],
    [both.email, 'designer'],
    [both.email, 'office'],
  ] as const) {
    await db.insert(TeamRole, { email, role })
  }

  job = (await run(service.createRecord('jobs', { name: 'Smith kitchen' }, office))).id

  entry = (
    await run(
      service.createRecord('ledger', { path: 'imports/smith-ledger.csv', jobId: job }, office),
    )
  ).id

  message = (
    await run(
      service.createRecord(
        'messages',
        { body: 'Ledger checked', jobId: job, sourceId: entry, entriesIds: [entry] },
        office,
      ),
    )
  ).id

  await run(
    workspace.createNote(
      { title: 'Ledger note smith', body: 'secret smith', objectKey: 'ledger', recordId: entry },
      office,
    ),
  )

  await run(
    workspace.createTask(
      { title: 'Ledger task smith', objectKey: 'ledger', recordId: entry },
      office.id,
    ),
  )

  await run(
    workspace.createTask(
      { title: 'Job task', objectKey: 'jobs', recordId: job, assigneeId: designer.id },
      office.id,
    ),
  )
})

describe('what a role reaches', () => {
  test('is the union of the roles held; no role is full access; a role without access allows everything', () => {
    const cfg = crmConfig()
    const keys = Object.keys(cfg.objects)

    expect(objectAccess(cfg, ['designer'], keys)).toEqual({
      hidden: ['ledger'],
      readOnly: ['jobs', 'visits'],
    })

    expect(objectAccess(cfg, ['viewer'], keys)?.readOnly).toEqual([
      'jobs',
      'visits',
      'closeouts',
      'messages',
      'crews',
    ])

    expect(objectAccess(cfg, ['designer', 'viewer'], keys)).toEqual({
      hidden: ['ledger'],
      readOnly: ['jobs', 'visits'],
    })

    expect(objectAccess(cfg, ['designer', 'office'], keys)).toBeNull()
    expect(objectAccess(cfg, [], keys)).toBeNull()
  })

  test('comes from the roles a person holds', async () => {
    expect(await run(accessOfPerson(designer))).toEqual({
      hidden: ['ledger'],
      readOnly: ['jobs', 'visits'],
    })

    expect(await run(accessOfPerson(both))).toBeNull()
    expect(await run(accessOfPerson(nobody))).toBeNull()
  })
})

describe('a denied object is not found on every read path', () => {
  const denied = refused(designer)

  test('record pages, lists, counts and related lists', async () => {
    expect(await denied(records.getRecord('ledger', entry))).toBeInstanceOf(NotFound)
    expect(await denied(records.listRecords({ objectKey: 'ledger' }))).toBeInstanceOf(NotFound)
    expect(await denied(records.countMatching({ objectKey: 'ledger' }))).toBeInstanceOf(NotFound)
    expect(await denied(records.relatedRecords('ledger', entry))).toBeInstanceOf(NotFound)
    expect(await denied(records.listActivities('ledger', entry))).toBeInstanceOf(NotFound)

    const related = await as(designer)(records.relatedRecords('jobs', job))
    expect(related.map((g) => g.objectKey)).not.toContain('ledger')

    const counts = await as(designer)(records.countRecords())
    expect(Object.keys(counts)).not.toContain('ledger')
  })

  test('relation pickers, titles and CSV matching', async () => {
    expect(await denied(records.searchTitles('ledger', 'smith'))).toBeInstanceOf(NotFound)

    expect(
      await denied(records.matchTitles('ledger', ['imports/smith-ledger.csv'])),
    ).toBeInstanceOf(NotFound)

    expect(await denied(records.linkedAmong('ledger', entry, 'x', [entry]))).toBeInstanceOf(
      NotFound,
    )

    expect((await as(designer)(records.recordTitlesOf('ledger', [entry]))).size).toBe(0)
  })

  test('a relation to a denied object carries no title, on a record or in a list', async () => {
    const seen = await as(designer)(records.getRecord('messages', message))
    expect(seen?.['sourceId']).toBe(entry)
    expect(seen?.['source']).toBeUndefined()
    expect(seen?.['entries']).toBeUndefined()

    const [row] = await as(designer)(
      records.listRecords({ objectKey: 'messages', relations: 'titles' }),
    )

    expect(JSON.stringify(row)).not.toContain('smith-ledger')

    const byOffice = await as(office)(records.getRecord('messages', message))
    expect(byOffice?.['source']).toMatchObject({ path: 'imports/smith-ledger.csv' })
  })

  test('search: the quick index and deep search', async () => {
    const index = await as(designer)(quickIndex())
    expect(Object.keys(index.objects)).not.toContain('ledger')
    expect(JSON.stringify(index)).not.toContain('Ledger note')

    const hits = await as(designer)(deepSearch('smith'))
    expect(hits.some((h) => h.objectKey === 'ledger')).toBe(false)
    expect(JSON.stringify(hits)).not.toContain('smith-ledger')

    expect(await denied(suggestValues('ledger', 'imp'))).toBeInstanceOf(NotFound)

    const officeHits = await as(office)(deepSearch('smith'))
    expect(officeHits.some((h) => h.objectKey === 'ledger')).toBe(true)
  })

  test('saved views', async () => {
    expect(await denied(resolveViews('ledger', designer.id))).toBeInstanceOf(NotFound)

    expect(
      await denied(createView('ledger', { label: 'Mine', type: 'table' }, designer.id)),
    ).toBeInstanceOf(NotFound)
  })

  test('tasks and notes on a record, and the lists that gather them', async () => {
    expect(
      await denied(workspace.listTasks({ objectKey: 'ledger', recordId: entry })),
    ).toBeInstanceOf(NotFound)

    expect(
      await denied(workspace.listNotes({ objectKey: 'ledger', recordId: entry })),
    ).toBeInstanceOf(NotFound)

    expect(
      await denied(
        workspace.createNote(
          { title: 'x', body: 'y', objectKey: 'ledger', recordId: entry },
          designer,
        ),
      ),
    ).toBeInstanceOf(NotFound)

    expect(
      await denied(
        workspace.createTask({ title: 'x', objectKey: 'ledger', recordId: entry }, designer.id),
      ),
    ).toBeInstanceOf(NotFound)

    const tasks = await as(designer)(workspace.listTasks({}))
    expect(tasks.some((t) => t.objectKey === 'ledger')).toBe(false)
    expect(tasks.some((t) => t.title === 'Job task')).toBe(true)

    const notes = await as(designer)(workspace.listNotes({}))
    expect(notes.some((n) => n.objectKey === 'ledger')).toBe(false)

    expect(await denied(workspace.toggleFavorite(designer.id, 'ledger', entry))).toBeInstanceOf(
      NotFound,
    )
  })

  test('reports, exports and imports', async () => {
    const reports = await as(designer)(workspace.buildReports())
    expect(JSON.stringify(reports)).not.toContain('"ledger"')

    expect(await denied(workspace.exportCsv('ledger', {}))).toBeInstanceOf(NotFound)

    const imported = await as(designer)(
      service.importRecords('ledger', [{ path: 'new.csv' }], designer),
    )

    expect(imported).toMatchObject({ created: 0, errors: [{ message: 'Record not found' }] })
  })

  test('the timeline on Home', async () => {
    const recent = await as(designer)(records.recentActivities(50))
    expect(recent.some((a) => a.objectKey === 'ledger')).toBe(false)
  })

  test('changes, deletes and actions', async () => {
    expect(
      await denied(service.updateRecord('ledger', entry, { path: 'x' }, designer)),
    ).toBeInstanceOf(NotFound)

    expect(await denied(service.deleteRecord('ledger', entry, designer))).toBeInstanceOf(NotFound)

    expect(await denied(service.createRecord('ledger', { path: 'x' }, designer))).toBeInstanceOf(
      NotFound,
    )
  })
})

describe('read-only objects', () => {
  test('are read, and refuse every change in words', async () => {
    expect((await as(designer)(records.getRecord('jobs', job)))?.['name']).toBe('Smith kitchen')

    const changed = await refused(designer)(
      service.updateRecord('jobs', job, { name: 'x' }, designer),
    )

    expect(changed).toBeInstanceOf(Invalid)
    expect(changed.message).toBe('You can look at jobs but not change them.')

    expect(
      await refused(designer)(service.createRecord('jobs', { name: 'x' }, designer)),
    ).toBeInstanceOf(Invalid)

    expect(await refused(designer)(service.deleteRecord('jobs', job, designer))).toBeInstanceOf(
      Invalid,
    )

    expect(
      await refused(viewer)(service.createRecord('crews', { name: 'x' }, viewer)),
    ).toBeInstanceOf(Invalid)

    // A role that is not read-only for it may change it.
    await run(
      asPerson(designer)(service.createRecord('crews', { name: 'Designer crew' }, designer)),
    )
  })
})

describe('the tool API', () => {
  test('never reads or writes an object `assistant.deny` names', async () => {
    const got = await run(runTool('get', { objectKey: 'ledger', id: entry }))
    expect(got).toMatchObject({ ok: false, error: expect.stringContaining('Unknown object') })

    const described = await run(runTool('describe', {}))
    expect(described.ok && Object.keys(described.data as object)).not.toContain('ledger')

    // A relation to it carries no title either.
    const msg = await run(runTool('get', { objectKey: 'messages', id: message }))
    expect(JSON.stringify(msg)).not.toContain('smith-ledger')
  })

  test('is unaffected by the roles of whoever is signed in elsewhere', async () => {
    const got = await run(withObjectAccess(null)(runTool('get', { objectKey: 'jobs', id: job })))
    expect(got).toMatchObject({ ok: true })
  })
})

describe('what used to reach a denied object some other way', () => {
  const unfiltered = async (user: typeof office, objectKey: string) =>
    (await as(user)(records.listRecords({ objectKey, limit: 500 }))).map((r) => r.id).toSorted()

  test('a filter through a relation, back from it, or at a relations field is not there for them', async () => {
    const plain = (
      await run(service.createRecord('messages', { body: 'No ledger', jobId: job }, office))
    ).id

    const throughRelation = [[{ field: 'source.path', op: 'contains' as const, value: 'smith' }]]
    const atLinks = [[{ field: 'entries', op: 'anyOf' as const, value: [entry] }]]
    const back = [[{ field: '~ledger.job', op: 'has' as const }]]

    // The office sees what the conditions pick out.
    const officeRows = await as(office)(
      records.listRecords({ objectKey: 'messages', filters: throughRelation }),
    )

    expect(officeRows.map((r) => r.id)).toEqual([message])

    // For the designer there are no such conditions: the list is what it is without them.
    for (const filters of [throughRelation, atLinks]) {
      const rows = await as(designer)(
        records.listRecords({ objectKey: 'messages', filters, limit: 500 }),
      )

      expect(rows.map((r) => r.id).toSorted()).toEqual(await unfiltered(designer, 'messages'))
      expect(rows.map((r) => r.id)).toContain(plain)

      const count = await as(designer)(records.countMatching({ objectKey: 'messages', filters }))
      expect(count).toBe(rows.length)
    }

    const jobs = await as(designer)(
      records.listRecords({ objectKey: 'jobs', filters: back, limit: 500 }),
    )

    expect(jobs.map((r) => r.id).toSorted()).toEqual(await unfiltered(designer, 'jobs'))
  })

  test('a sort by a relation to it is by id, never by its titles', async () => {
    const sorted = await as(designer)(
      records.listRecords({
        objectKey: 'messages',
        sort: { field: 'source', dir: 'asc' },
        limit: 500,
      }),
    )

    expect(JSON.stringify(sorted)).not.toContain('smith-ledger')
    expect(sorted.length).toBe((await unfiltered(designer, 'messages')).length)
  })

  test('the team activity report counts no work on its records', async () => {
    await run(
      records.addActivity({
        objectKey: 'ledger',
        recordId: entry,
        kind: 'call',
        summary: 'called about the ledger',
        actorId: office.id,
        occurredAt: new Date(),
      }),
    )

    const range = { from: new Date(Date.now() - 3_600_000), to: new Date(Date.now() + 3_600_000) }
    const people = [{ id: office.id, name: office.name }]

    const calls = (report: { rows: { id: string; calls: number }[] }) =>
      report.rows.find((row) => row.id === office.id)?.calls ?? 0

    const forOffice = calls(await as(office)(workspace.activityReport(range, people)))
    const forDesigner = calls(await as(designer)(workspace.activityReport(range, people)))
    expect(forOffice).toBe(forDesigner + 1)
  })
})

describe("the app's own code, called for a teammate", () => {
  /** What an app's route, handler or hook does through `@swirls/spools/extensions`, called for `user`. */
  const appCode =
    (user: typeof office) =>
    <A>(work: () => Promise<A>) =>
      run(asPerson(user)(fromHook('test.app', work)))

  const appRefused =
    (user: typeof office) =>
    <A>(work: () => Promise<A>) =>
      failure(asPerson(user)(fromHook('test.app', work)))

  test('keeps to what their roles let them reach, as the framework’s own routes do', async () => {
    expect(await appRefused(designer)(() => api.listRecords({ objectKey: 'ledger' }))).toBeDefined()
    expect(await appRefused(designer)(() => api.getRecord('ledger', entry))).toBeDefined()

    expect(
      await appRefused(designer)(() =>
        api.updateRecord('jobs', job, { name: 'Renamed by a designer' }, designer),
      ),
    ).toBeDefined()

    const signal = await appCode(designer)(() => api.changedSince([`ledger:${entry}`]))
    expect(signal.token).toBe('-')

    // The office, whose role keeps nothing, reads it; and `asSystem` is the server's own work.
    expect((await appCode(office)(() => api.listRecords({ objectKey: 'ledger' }))).length).toBe(1)

    const system = await appCode(designer)(() =>
      api.asSystem(() => api.listRecords({ objectKey: 'ledger' })),
    )

    expect(system.length).toBe(1)
  })

  test('the Effect `asSystem` lifts role access as the promise one does', async () => {
    const effectSystem = await as(designer)(asSystem(records.listRecords({ objectKey: 'ledger' })))
    expect(effectSystem.length).toBe(1)
  })
})
