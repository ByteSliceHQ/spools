import { beforeAll, describe, expect, test } from 'bun:test'

import { Effect } from 'effect'

import { objectAccess } from '../../src/core/roles'
import * as access from '../../src/server/access'
import { runTarget } from '../../src/server/actions'
import * as api from '../../src/server/extension-api'
import { accessOfPerson, asPerson, withObjectAccess } from '../../src/server/object-access'
import { getList } from '../../src/server/operations/workspace'
import * as records from '../../src/server/records'
import { CurrentRequest, type AppServices } from '../../src/server/runtime/app'
import { fromHook, Invalid, NotFound } from '../../src/server/runtime/errors'
import { asSystem, changesNothing } from '../../src/server/scopes'
import { deepSearch, quickIndex, suggestValues } from '../../src/server/search'
import * as service from '../../src/server/service'
import { spoolConfig } from '../../src/server/spool'
import { TeamRole } from '../../src/server/store/tables'
import { runTool } from '../../src/server/tools'
import { createView, deleteView, resolveViews, saveView } from '../../src/server/views'
import * as workspace from '../../src/server/workspace'
import { db, failure, run } from '../../src/testing/run'
import { useRulesSpool } from '../support/rules-spool'

// Role access (docs/roles.md#access) on the rules fixture: designers may not see
// the ledger and only read jobs and visits; viewers read everything but the
// ledger; the office (a role without `access`) and someone with no role reach
// everything. Every read path a page or the assistant has is walked for the
// ledger, which must be "not found" and never leak, not even as a relation's title.

/** Every `before` hook the app ran, by object: a change role access refuses must run none. */
const hookCalls: string[] = []

useRulesSpool({
  hooks: {
    beforeCreate: ({ objectKey }) => {
      hookCalls.push(`beforeCreate:${objectKey}`)
    },
    beforeUpdate: ({ objectKey }) => {
      hookCalls.push(`beforeUpdate:${objectKey}`)
    },
    beforeDelete: ({ objectKey }) => {
      hookCalls.push(`beforeDelete:${objectKey}`)
    },
  },
})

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
  test('a module rechecks access when a teammate loses one of two roles', async () => {
    const where = { email: both.email, role: 'office' }

    try {
      const [hidden, readOnly] = await as(both)(
        Effect.gen(function* () {
          // Another request removes the broad grant after this request started.
          yield* Effect.promise(() => db.remove(TeamRole, { where }))
          yield* access.requireAnyRole(['designer'])

          const edit = (objectKey: string, id: string) =>
            Effect.flip(access.requireAccessible({ objectKey, id, action: 'edit' }))

          return yield* Effect.all([edit('ledger', entry), edit('jobs', job)])
        }),
      )

      expect(hidden).toBeInstanceOf(NotFound)
      expect(readOnly).toBeInstanceOf(Invalid)
    } finally {
      await db.insert(TeamRole, where)
    }
  })

  test('is the union of the roles held; no role is full access; a role without access allows everything', () => {
    const cfg = spoolConfig()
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

    expect(await denied(createView('ledger', { label: 'Mine' }, designer.id))).toBeInstanceOf(
      NotFound,
    )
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

    // Refused once, before any row: not one "not found" for each line of the file.
    expect(
      await denied(service.importRecords('ledger', [{ path: 'new.csv' }], designer)),
    ).toBeInstanceOf(NotFound)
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

  test("are refused before the app's `before` hooks run, which run for a change that goes ahead", async () => {
    hookCalls.length = 0

    await refused(designer)(service.createRecord('jobs', { name: 'x' }, designer))
    await refused(designer)(service.updateRecord('jobs', job, { name: 'x' }, designer))
    await refused(designer)(service.deleteRecord('jobs', job, designer))
    await refused(designer)(service.updateRecord('ledger', entry, { path: 'x' }, designer))
    await refused(designer)(service.importRecords('jobs', [{ name: 'Imported' }], designer))
    expect(hookCalls).toEqual([])

    const crew = await as(designer)(service.createRecord('crews', { name: 'Hooked' }, designer))
    expect(hookCalls).toEqual(['beforeCreate:crews'])
    await as(designer)(service.deleteRecord('crews', crew.id, designer))
  })

  const readOnly = 'You can look at jobs but not change them.'

  test('take no note, task, logged call or email from someone who may only read them', async () => {
    const said = async <A, E extends { message: string }>(
      program: Effect.Effect<A, E, AppServices>,
    ) => (await refused(designer)(program)).message

    const jobTask = (await as(office)(workspace.listTasks({ objectKey: 'jobs', recordId: job })))[0]

    const jobNote = await as(office)(
      workspace.createNote(
        { title: 'Office note', body: 'b', objectKey: 'jobs', recordId: job },
        office,
      ),
    )

    expect(
      await said(
        workspace.createNote({ title: 'x', body: 'y', objectKey: 'jobs', recordId: job }, designer),
      ),
    ).toBe(readOnly)

    expect(await said(workspace.updateNote(jobNote.id, { body: 'changed' }))).toBe(readOnly)
    expect(await said(workspace.deleteNote(jobNote.id))).toBe(readOnly)

    expect(
      await said(
        workspace.createTask({ title: 'x', objectKey: 'jobs', recordId: job }, designer.id),
      ),
    ).toBe(readOnly)

    // Even one assigned to them: completing it is a change to what hangs off the job.
    expect(jobTask?.title).toBe('Job task')

    expect(
      await said(workspace.updateTask(String(jobTask?.id), { completed: true }, designer.id)),
    ).toBe(readOnly)

    expect(await said(workspace.deleteTask(String(jobTask?.id)))).toBe(readOnly)

    // Nor moved onto a job from somewhere they may change.
    const own = await as(designer)(workspace.createTask({ title: 'Mine' }, designer.id))

    expect(await said(workspace.updateTask(own.id, { objectKey: 'jobs', recordId: job }))).toBe(
      readOnly,
    )

    expect(
      await said(
        workspace.logActivity({ objectKey: 'jobs', recordId: job, kind: 'call' }, designer),
      ),
    ).toBe(readOnly)

    expect(
      await said(
        workspace.sendRecordEmail(
          { objectKey: 'jobs', recordId: job, field: 'name', subject: 's', body: 'b' },
          designer,
        ),
      ),
    ).toBe(readOnly)

    // What they may change is theirs as before: a task on no record, a note on a crew.
    const crew = await as(office)(service.createRecord('crews', { name: 'Noted' }, office))

    await as(designer)(
      workspace.createNote(
        { title: 'n', body: 'b', objectKey: 'crews', recordId: crew.id },
        designer,
      ),
    )

    await as(designer)(workspace.updateTask(own.id, { completed: true }, designer.id))
    const notes = await as(office)(workspace.listNotes({ objectKey: 'jobs', recordId: job }))
    expect(notes.map((n) => n.body)).toEqual(['b'])
  })

  test("start no action, sequence or app code's timeline line for someone who may only read them", async () => {
    const record = await as(office)(records.getRecord('jobs', job))

    if (!record) {
      throw new Error('The job is gone')
    }

    const ran = await refused(designer)(
      runTarget('local:anything', {
        objectKey: 'jobs',
        record,
        actor: designer,
        trigger: 'action:x',
      }),
    )

    expect(ran.message).toBe(readOnly)

    const line = await failure(
      asPerson(designer)(
        fromHook('test.app', () =>
          api.addActivity({ objectKey: 'jobs', recordId: job, kind: 'system', summary: 'x' }),
        ),
      ),
    )

    expect(line).toBeDefined()
    const timeline = await as(office)(records.listActivities('jobs', job))
    expect(timeline.some((a) => a.summary === 'x')).toBe(false)
  })

  test('their shared views are not changed by someone who may only read them; their own views are', async () => {
    const shared = await refused(designer)(createView('jobs', { label: 'Shared' }, designer.id))

    expect(shared).toBeInstanceOf(Invalid)

    expect(
      await refused(designer)(saveView('jobs', 'all', { label: 'Renamed' }, designer.id)),
    ).toBeInstanceOf(Invalid)

    expect(await refused(designer)(deleteView('jobs', 'all', designer.id))).toBeInstanceOf(Invalid)

    const mine = await as(designer)(
      createView('jobs', { label: 'Mine', private: true }, designer.id),
    )

    await as(designer)(saveView('jobs', mine, { label: 'Still mine' }, designer.id))
    await as(designer)(deleteView('jobs', mine, designer.id))

    // A favourite is a person's own, and changes nothing of the job's.
    expect(await as(designer)(workspace.toggleFavorite(designer.id, 'jobs', job))).toBe(true)
    expect(await as(designer)(workspace.toggleFavorite(designer.id, 'jobs', job))).toBe(false)
  })
})

describe('a role that may change no object (`readOnly: true`)', () => {
  test('changes nothing of the business’s either: no task or note on no record, no shared view, no shared connection', async () => {
    expect(await as(viewer)(changesNothing)).toBe(true)
    expect(await as(designer)(changesNothing)).toBe(false)
    expect(await as(office)(changesNothing)).toBe(false)

    const message = 'You can look at these records, but not change them.'

    expect((await refused(viewer)(workspace.createTask({ title: 'x' }, viewer.id))).message).toBe(
      message,
    )

    expect(
      (await refused(viewer)(workspace.createNote({ title: 'x', body: 'y' }, viewer))).message,
    ).toBe(message)

    expect(
      await refused(viewer)(createView('crews', { label: 'Shared' }, viewer.id)),
    ).toBeInstanceOf(Invalid)

    // Their own is theirs.
    await as(viewer)(createView('crews', { label: 'Mine', private: true }, viewer.id))

    expect(await as(viewer)(workspace.toggleFavorite(viewer.id, 'jobs', job))).toBe(true)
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

    for (const [objectKey, filters] of [
      ['messages', throughRelation],
      ['messages', atLinks],
      ['jobs', back],
      [
        'jobs',
        [[{ field: '~messages.job', op: 'has', where: [{ field: 'source', op: 'notEmpty' }] }]],
      ],
    ] as const) {
      const data = getList.input.parse({ objectKey, filters, strict: true })

      expect(
        await refused(designer)(
          getList.run({ data, user: designer }).pipe(
            Effect.provideService(CurrentRequest, {
              headers: new Headers(),
              signal: undefined,
              session: null,
            }),
          ),
        ),
      ).toBeInstanceOf(Invalid)
    }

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
