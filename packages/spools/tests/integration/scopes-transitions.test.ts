import { expect, test } from 'bun:test'

import { Effect, Layer } from 'effect'

import { sequencesHandlers } from '../../src/api/sequences'
import { crmConfigSchema } from '../../src/crm/config-schema'
import { enroll } from '../../src/server/campaigns'
import * as files from '../../src/server/files'
import * as records from '../../src/server/records'
import { httpLayer } from '../../src/server/runtime/http'
import {
  backfillScopes,
  reportScopesWaiting,
  scopesWaiting,
  waitingNotices,
} from '../../src/server/scope-backfill'
import { scopeOnly, withAccess } from '../../src/server/scopes'
import { deepSearch } from '../../src/server/search'
import { defineSpool, objectTable, spool } from '../../src/server/spool'
import { oneOf } from '../../src/server/store/query'
import { Store } from '../../src/server/store/store'
import {
  Activity,
  Favorite,
  FileUpload,
  Note,
  RecordFolder,
  SequenceRun,
  Task,
} from '../../src/server/store/tables'
import * as workspace from '../../src/server/workspace'
import { run } from '../../src/testing/run'
import fixture from '../fixtures/scoped.config.json' with { type: 'json' }
import {
  as,
  column,
  CRON_TOKEN,
  drive,
  ids,
  installWorld,
  people,
  scopedWorld,
  sent,
  sys,
  unattended,
} from './scopes-world'

// What a row that hangs off a record does when `scopes.objects` changes under
// it: an object that was shared is scoped, or one that was scoped is shared.
// The row's copy of its record's scope was true when it was written, and the
// guard must not take it at its word afterwards.

scopedWorld()

const { nora, sam, bo } = people

/**
 * Runs `work` in the same Spool with these objects taken out of
 * `scopes.objects`: as the config was before they were scoped, or as it is
 * once they are shared again. The database and everything in it stay as they are.
 */
const withShared = async <A>(objectKeys: readonly string[], work: () => Promise<A>): Promise<A> => {
  const now = spool()
  const parsed = crmConfigSchema.parse(structuredClone(fixture))

  if (parsed.scopes) {
    parsed.scopes.objects = Object.fromEntries(
      Object.entries(parsed.scopes.objects).filter(([key]) => !objectKeys.includes(key)),
    )
  }

  defineSpool({ ...now, crm: parsed })

  try {
    return await work()
  } finally {
    defineSpool({ ...now, crm: now.config })
  }
}

/** The scope a row carries, as the database has it. */
const stampOf = {
  note: async (id: string) =>
    (await sys(Store.use((store) => store.first(Note, { where: { id } }))))?.scope,
  task: async (id: string) =>
    (await sys(Store.use((store) => store.first(Task, { where: { id } }))))?.scope,
  line: async (id: string) =>
    (await sys(Store.use((store) => store.first(Activity, { where: { id } }))))?.scope,
  favourite: async (id: string) =>
    (await sys(Store.use((store) => store.first(Favorite, { where: { id } }))))?.scope,
  upload: async (id: string) =>
    (await sys(Store.use((store) => store.first(FileUpload, { where: { id } }))))?.scope,
  run: async (id: string) =>
    (await sys(Store.use((store) => store.first(SequenceRun, { where: { id } }))))?.scope,
}

const titles = (rows: readonly { title: string }[]) => column(rows, 'title')

/** What the start-up check says when no row is waiting for the backfill. */
const SETTLED = { unsettled: [], astray: [] }

test('rows written on a record while its object was shared are not everyone’s once the object is scoped', async () => {
  const on = { objectKey: 'deals', recordId: ids.north.deal }
  const made = { note: '', task: '', line: '', company: '', folder: '', fileId: '' }

  try {
    // Before deals and companies were named in `scopes.objects`: their records were everyone's.
    await withShared(['deals', 'companies'], async () => {
      const note = await as(
        'nora',
        workspace.createNote(
          { title: 'Alder era note', body: 'northsecret era terms', ...on },
          nora,
        ),
      )

      const task = await as(
        'nora',
        workspace.createTask({ title: 'Alder era task', ...on }, nora.id),
      )

      const line = await as(
        'nora',
        records.addActivity({ ...on, kind: 'note', summary: 'Alder era line', actor: nora.name }),
      )

      await as('bo', workspace.toggleFavorite(bo.id, 'deals', ids.north.deal), null)

      const company = await as(
        'nora',
        records.createRecord('companies', { name: 'Alder Era Works', branch: 'north' }, nora.id),
      )

      const folder = await as('nora', files.recordFolder('companies', company.id))

      const ticket = await as(
        'nora',
        files.startUpload(
          {
            folderId: folder.folderId,
            name: 'Alder era.txt',
            sizeBytes: 5,
            sha256: 'b'.repeat(64),
          },
          nora,
        ),
      )

      await drive.handle(ticket.url, {
        method: 'PUT',
        body: new TextEncoder().encode('hello').buffer,
      })

      await as('nora', files.finishUpload(ticket.id, nora))
      const listed = await as('nora', files.listFolder(folder.folderId))

      Object.assign(made, {
        note: note.id,
        task: task.id,
        line: line.id,
        company: company.id,
        folder: folder.folderId,
        fileId: listed.files.find((f) => f.name === 'Alder era.txt')?.id ?? '',
      })
    })

    // Each was stamped as everyone's, which was true of a shared object's record.
    expect(await stampOf.note(made.note)).toBe('*')
    expect(await stampOf.task(made.task)).toBe('*')
    expect(await stampOf.line(made.line)).toBe('*')

    const folderRow = () =>
      sys(Store.use((store) => store.first(RecordFolder, { where: { recordId: made.company } })))

    expect((await folderRow())?.scope).toBe('*')

    // Deals and companies are scoped again. Sam holds South, Otto holds nothing: neither is
    // given a thing that hangs off a North record, whatever its row says of itself.
    for (const who of ['sam', 'otto'] as const) {
      expect(titles(await as(who, workspace.listNotes(on)))).toEqual([])
      expect(JSON.stringify(await as(who, workspace.listNotes()))).not.toContain('era')
      expect(JSON.stringify(await as(who, workspace.listTasks(on)))).not.toContain('era')
      expect(JSON.stringify(await as(who, workspace.listTasks({})))).not.toContain('era')
      expect(JSON.stringify(await as(who, deepSearch('era')))).not.toContain('era')
      expect(JSON.stringify(await as(who, records.recentActivities(500)))).not.toContain('era')
      await expect(as(who, files.listFolder(made.folder))).rejects.toThrow()
      await expect(as(who, files.openFile(made.fileId, made.folder))).rejects.toThrow()
      expect(JSON.stringify(await as(who, files.searchFiles('era')))).not.toContain('era')
    }

    // And Sam, who may write South, changes none of it.
    const rename = Store.use((store) =>
      store.update(Note, { where: { id: made.note } }, { title: 'Birch took it' }),
    )

    expect(await as('sam', rename)).toBe(0)
    await as('sam', workspace.deleteNote(made.note)).catch(() => undefined)
    await as('sam', workspace.deleteTask(made.task)).catch(() => undefined)

    expect(
      (await sys(Store.use((store) => store.first(Note, { where: { id: made.note } }))))?.title,
    ).toBe('Alder era note')

    expect(await stampOf.task(made.task)).toBe('*')
    await expect(as('sam', files.deleteFile(made.fileId, made.folder))).rejects.toThrow()

    // Until the backfill has run nobody is given them on the stale stamp, their own branch
    // included: only a role that reaches every scope.
    expect(titles(await as('nora', workspace.listNotes(on)))).toEqual([])
    expect(titles(await as('hana', workspace.listNotes(on), null))).toEqual(['Alder era note'])

    // The server knows they are waiting, and says which tables.
    const waiting = await sys(scopesWaiting())

    expect(waiting.unsettled).toEqual(
      expect.arrayContaining(['activities', 'tasks', 'notes', 'favorites', 'record_folders']),
    )

    expect(waitingNotices(waiting).join(' ')).toContain('spools scopes backfill')
    // What the server does as it starts: it asks as the system itself, with nobody signed in.
    await unattended(reportScopesWaiting())

    // The backfill gives each its record's scope.
    const results = await sys(backfillScopes())
    expect(results.find((r) => r.table === 'notes')?.stamped).toBe(1)
    expect(await stampOf.note(made.note)).toBe('north')
    expect(await stampOf.task(made.task)).toBe('north')
    expect(await stampOf.line(made.line)).toBe('north')
    expect((await folderRow())?.scope).toBe('north')

    const favourite = await sys(
      Store.use((store) =>
        store.first(Favorite, {
          where: { userId: bo.id, objectKey: 'deals', recordId: ids.north.deal },
        }),
      ),
    )

    expect(favourite?.scope).toBe('north')
    expect(await sys(scopesWaiting())).toEqual(SETTLED)
    expect(waitingNotices(SETTLED)).toEqual([])

    // Now North has them, and South still has not.
    expect(titles(await as('nora', workspace.listNotes(on)))).toEqual(['Alder era note'])

    expect((await as('nora', files.listFolder(made.folder))).files.map((f) => f.name)).toEqual([
      'Alder era.txt',
    ])

    expect(titles(await as('sam', workspace.listNotes(on)))).toEqual([])
    await expect(as('sam', files.listFolder(made.folder))).rejects.toThrow()

    // Running it again changes nothing.
    expect((await sys(backfillScopes())).every((r) => r.stamped === 0)).toBe(true)
  } finally {
    // The folder itself goes too: the other tests count what "Companies" holds.
    if (made.folder) {
      await sys(files.deleteFolder(made.folder)).catch(() => undefined)
    }

    await sys(
      Effect.gen(function* () {
        const store = yield* Store
        yield* store.remove(Note, { where: { id: made.note } })
        yield* store.remove(Task, { where: { id: made.task } })
        yield* store.remove(Activity, { where: { id: made.line } })
        yield* store.remove(Favorite, { where: { userId: bo.id, objectKey: 'deals' } })
        yield* store.remove(FileUpload, { where: { name: 'Alder era.txt' } })
        yield* store.remove(RecordFolder, { where: { recordId: made.company } })
      }),
    )

    if (made.company) {
      await sys(records.deleteRecord('companies', made.company))
    }
  }
})

test('an object taken out of `scopes.objects`: its rows keep their scope until the backfill gives them to everyone, and take their record’s back when it is scoped again', async () => {
  const on = { objectKey: 'contacts', recordId: ids.north.contact }

  const noteScope = async () =>
    (await sys(Store.use((store) => store.first(Note, { where: { title: 'Alder pricing' } }))))
      ?.scope

  try {
    await withShared(['contacts'], async () => {
      // The contact is everyone's now, by the config's own word. What hangs off it is not yet:
      // each row still carries North, and is read by whoever holds North.
      expect(await as('sam', records.getRecord('contacts', ids.north.contact))).not.toBeNull()
      expect(titles(await as('sam', workspace.listNotes(on)))).toEqual([])
      expect(titles(await as('nora', workspace.listNotes(on)))).toEqual(['Alder pricing'])

      expect((await sys(scopesWaiting())).unsettled).toEqual(
        expect.arrayContaining(['notes', 'tasks', 'activities']),
      )

      const results = await sys(backfillScopes())
      expect(results.find((r) => r.table === 'notes')?.stamped).toBeGreaterThan(0)
      expect(await noteScope()).toBe('*')
      // As a new note on a shared object's record is: everyone's.
      expect(titles(await as('sam', workspace.listNotes(on)))).toEqual(['Alder pricing'])
      expect(await sys(scopesWaiting())).toEqual(SETTLED)
    })

    // Contacts are scoped again, and the rows the backfill gave to everyone are stale at once.
    expect(await noteScope()).toBe('*')
    expect(titles(await as('sam', workspace.listNotes(on)))).toEqual([])
    expect(JSON.stringify(await as('sam', deepSearch('northsecret')))).not.toContain('northsecret')
  } finally {
    await sys(backfillScopes())
  }

  // The backfill puts each back with its record.
  expect(await noteScope()).toBe('north')
  expect(titles(await as('nora', workspace.listNotes(on)))).toEqual(['Alder pricing'])
  expect(titles(await as('sam', workspace.listNotes(on)))).toEqual([])

  expect(
    titles(
      await as('sam', workspace.listNotes({ objectKey: 'contacts', recordId: ids.south.contact })),
    ),
  ).toEqual(['Birch pricing'])

  expect(await sys(scopesWaiting())).toEqual(SETTLED)
})

test('favourites, uploads and sequence runs are re-stamped with the rest', async () => {
  const on = { objectKey: 'contacts', recordId: ids.south.contact }
  const planted = { favourite: '', upload: '', run: '' }

  const counts = (who: 'sam' | 'nora') =>
    as(
      who,
      Effect.gen(function* () {
        const store = yield* Store

        return [
          yield* store.count(Favorite, { where: { userId: 'user_planted' } }),
          yield* store.count(FileUpload, { where: { uploadId: 'planted' } }),
          yield* store.count(SequenceRun, { where: { campaignKey: 'planted' } }),
        ]
      }),
    )

  const stamps = async () => [
    await stampOf.favourite(planted.favourite),
    await stampOf.upload(planted.upload),
    await stampOf.run(planted.run),
  ]

  try {
    await sys(
      Effect.gen(function* () {
        const store = yield* Store
        const favourite = yield* store.insert(Favorite, { userId: 'user_planted', ...on })

        const upload = yield* store.insert(FileUpload, {
          driveId: 'drive',
          uploadId: 'planted',
          folderId: null,
          name: 'Birch planted.txt',
          sizeBytes: 1,
          transport: 'direct',
          uploadedBy: sam.id,
          uploadedByName: sam.name,
          ...on,
        })

        const enrolment = yield* store.insert(SequenceRun, {
          campaignKey: 'planted',
          status: 'stopped',
          ...on,
        })

        Object.assign(planted, { favourite: favourite.id, upload: upload.id, run: enrolment.id })

        // As each was stamped while contacts were a shared object.
        const stale = { scope: '*' }
        yield* store.update(Favorite, { where: { id: favourite.id } }, stale)
        yield* store.update(FileUpload, { where: { id: upload.id } }, stale)
        yield* store.update(SequenceRun, { where: { id: enrolment.id } }, stale)
      }),
    )

    expect(await stamps()).toEqual(['*', '*', '*'])
    // Out of reach of the scope they belong to, and of every other, until the backfill.
    expect(await counts('sam')).toEqual([0, 0, 0])
    expect(await counts('nora')).toEqual([0, 0, 0])

    expect((await sys(scopesWaiting())).unsettled).toEqual([
      'favorites',
      'file_uploads',
      'sequence_runs',
    ])

    await sys(backfillScopes())
    expect(await stamps()).toEqual(['south', 'south', 'south'])
    expect(await counts('sam')).toEqual([1, 1, 1])
    expect(await counts('nora')).toEqual([0, 0, 0])
  } finally {
    await sys(
      Effect.gen(function* () {
        const store = yield* Store
        yield* store.remove(Favorite, { where: { id: planted.favourite } })
        yield* store.remove(FileUpload, { where: { id: planted.upload } })
        yield* store.remove(SequenceRun, { where: { id: planted.run } })
      }),
    )
  }
})

/** A contact with one note on it, the note carrying `stamp` whatever the contact holds. */
const noteOn = async (name: string, branch: string, stamp: string | null) => {
  const id = (await sys(records.createRecord('contacts', { name, branch }, 'seed'))).id

  const note = await sys(
    Store.use((store) =>
      store.insert(Note, { title: `${name} note`, body: '', objectKey: 'contacts', recordId: id }),
    ),
  )

  await sys(Store.use((store) => store.update(Note, { where: { id: note.id } }, { scope: stamp })))

  return {
    id,
    note: note.id,
    branch: async () => (await sys(records.getRecord('contacts', id)))?.branch,
    remove: async () => {
      await sys(Store.use((store) => store.remove(Note, { where: { id: note.id } })))
      await sys(Store.use((store) => store.remove(Activity, { where: { recordId: id } })))
      await sys(Store.use((store) => store.remove(objectTable('contacts'), { where: { id } })))
    },
  }
}

/** The world's store with something done the first time `when` holds of a call, for a test of two things at once. */
const tapped = (
  when: (call: 'find' | 'update', table: string) => boolean,
  then: (real: Store['Service']) => Effect.Effect<unknown, unknown>,
) => {
  let done = false

  const once = (call: 'find' | 'update', table: string, real: Store['Service']) =>
    Effect.suspend(() => {
      if (done || !when(call, table)) {
        return Effect.void
      }

      done = true
      return Effect.orDie(then(real))
    })

  return Layer.effect(
    Store,
    Effect.gen(function* () {
      const real = yield* Store

      return Store.of({
        ...real,
        find: (table, query) =>
          real.find(table, query).pipe(Effect.tap(() => once('find', table.name, real))),
        update: (table, which, changes) =>
          real
            .update(table, which, changes)
            .pipe(Effect.tap(() => once('update', table.name, real))),
      })
    }),
  ).pipe(
    Layer.provide(spool().database.layer),
    Layer.provide(httpLayer((url, init) => drive.handle(url, init))),
  )
}

test('a row that carries another scope than its record’s: the server says who still reads it, and the backfill gives it its record’s', async () => {
  // What a change of the field an object's scope is kept in leaves: the record belongs to South
  // by the new field, and the note on it still carries North from the old one.
  const made = await noteOn('Birch astray', 'south', 'north')
  const on = { objectKey: 'contacts', recordId: made.id }

  try {
    // The guard has only the row's own copy to go by, and North is a scope Nora holds. This is
    // what is exposed until the backfill has run, and the server says exactly that.
    expect(await as('nora', records.getRecord('contacts', made.id))).toBeNull()
    expect(titles(await as('nora', workspace.listNotes(on)))).toEqual(['Birch astray note'])

    const waiting = await sys(scopesWaiting())
    expect(waiting.astray).toContain('notes')
    const said = waitingNotices(waiting).join(' ')
    expect(said).toContain("another scope than their record's")
    expect(said).toContain('whoever holds the scope a row still carries reads and changes that row')

    expect((await sys(backfillScopes())).find((r) => r.table === 'notes')?.stamped).toBe(1)
    expect(await stampOf.note(made.note)).toBe('south')
    expect(titles(await as('nora', workspace.listNotes(on)))).toEqual([])
    expect(titles(await as('sam', workspace.listNotes(on)))).toEqual(['Birch astray note'])
    expect(await sys(scopesWaiting())).toEqual(SETTLED)
    expect((await sys(backfillScopes())).every((r) => r.stamped === 0)).toBe(true)
  } finally {
    await made.remove()
  }
})

test('a row on a record that has no scope is given none, and a row whose record is gone is left as it is', async () => {
  const made = await noteOn('Alder unfiled', 'north', 'north')
  const gone = await noteOn('Alder gone', 'north', 'north')

  try {
    // The record loses its scope, as when the field its scope is now kept in is empty.
    const config = spool().config
    const { scopes } = config
    config.scopes = undefined

    try {
      await run(
        Store.use((store) =>
          store.update(objectTable('contacts'), { where: { id: made.id } }, { branch: null }),
        ),
      )

      await run(
        Store.use((store) => store.remove(objectTable('contacts'), { where: { id: gone.id } })),
      )
    } finally {
      config.scopes = scopes
    }

    await sys(backfillScopes())
    // Only head office sees a record with no scope: so with its note.
    expect(await stampOf.note(made.note)).toBeNull()
    // A deleted record's rows stay its scope's: nothing says they should be anyone else's.
    expect(await stampOf.note(gone.note)).toBe('north')
  } finally {
    await made.remove()
    await gone.remove()
  }
})

test('a record that moves between the backfill’s reading it and writing its rows keeps them: the backfill holds it and reads again', async () => {
  // Two notes that carry what their record doesn't: one stale "*", one another scope's. The
  // record is North, and moves South the moment the backfill has read that it is North.
  const star = await noteOn('Alder restamped', 'north', '*')
  const astray = await noteOn('Alder turned', 'north', 'south')
  const contacts = objectTable('contacts')
  const ids = [star.id, astray.id]

  const movedMeanwhile = tapped(
    (call, table) => call === 'find' && table === contacts.name,
    (real) => real.update(contacts, { filter: oneOf('id', ids) }, { branch: 'south' }),
  )

  try {
    await installWorld({ store: movedMeanwhile })
    await sys(backfillScopes())

    // Had it written what it first read, both notes would be North's, on South's records.
    expect([await star.branch(), await astray.branch()]).toEqual(['south', 'south'])
    expect(await stampOf.note(star.note)).toBe('south')
    expect(await stampOf.note(astray.note)).toBe('south')
  } finally {
    await installWorld()
    await star.remove()
    await astray.remove()
  }
})

test('a record that is asked to move while the backfill holds it waits, and takes its rows on', async () => {
  const made = await noteOn('Alder waiting', 'north', 'south')
  const contacts = objectTable('contacts')

  try {
    // The backfill is stopped in the middle of its change, with the record held, until the
    // move has been asked for. On a Postgres the move waits on the hold; on PGlite, which has
    // one connection, for the transaction.
    const asked = Promise.withResolvers<void>()

    const heldMidway = tapped(
      (call, table) => call === 'update' && table === Note.name,
      () =>
        Effect.andThen(
          Effect.promise(() => asked.promise),
          Effect.sleep('150 millis'),
        ),
    )

    await installWorld({ store: heldMidway })
    const filling = sys(backfillScopes())

    const moving = as(
      'bo',
      Store.use((store) => store.update(contacts, { where: { id: made.id } }, { branch: 'south' })),
      null,
    )

    asked.resolve()
    await filling
    expect(await moving).toBe(1)

    // The backfill wrote North, which was true while it held the record. The move came after,
    // and took the note South with the record.
    expect(await made.branch()).toBe('south')
    expect(await stampOf.note(made.note)).toBe('south')
  } finally {
    await installWorld()
    await made.remove()
  }
})

test('a record that really moves takes its stale rows with it', async () => {
  const id = (
    await sys(records.createRecord('contacts', { name: 'Alder mover', branch: 'north' }, 'seed'))
  ).id

  const note = await sys(
    Store.use((store) =>
      store.insert(Note, {
        title: 'Alder moving note',
        body: '',
        objectKey: 'contacts',
        recordId: id,
      }),
    ),
  )

  try {
    await sys(Store.use((store) => store.update(Note, { where: { id: note.id } }, { scope: '*' })))
    await as('bo', records.updateRecord('contacts', id, { branch: 'south' }), null)

    expect(
      (await sys(Store.use((store) => store.first(Note, { where: { id: note.id } }))))?.scope,
    ).toBe('south')
  } finally {
    await sys(Store.use((store) => store.remove(Note, { where: { id: note.id } })))
    await sys(records.deleteRecord('contacts', id))
  }
})

test('a sequence run stamped "*" on a record of a scoped object is held until the backfill, not sent', async () => {
  const values = { name: 'Birch stale run', email: 'stale@birch.test', branch: 'south' }
  const id = (await sys(records.createRecord('contacts', values, 'seed'))).id
  const found = await sys(records.getRecord('contacts', id))

  if (!found) {
    throw new Error('The contact was not made')
  }

  try {
    await as('sam', enroll('welcome', 'contacts', found, sam))
    // As a run enrolled while contacts were a shared object is.
    const due = { dueAt: new Date(Date.now() - 60_000), scope: '*' }
    await sys(Store.use((store) => store.update(SequenceRun, { where: { recordId: id } }, due)))
    sent.length = 0

    const tick = async () => {
      const request = new Request('http://crm.test/api/cron/sequences', {
        headers: { authorization: `Bearer ${CRON_TOKEN}` },
      })

      return (await sequencesHandlers.GET({ request })).json()
    }

    expect(await tick()).toMatchObject({ sent: 0, held: 1 })
    expect(sent).toEqual([])

    // Still active: it was held, not stopped for a record its stamp could not reach.
    const still = await sys(
      Store.use((store) => store.first(SequenceRun, { where: { recordId: id } })),
    )

    expect(still?.status).toBe('active')

    await sys(backfillScopes())
    expect(await tick()).toMatchObject({ sent: 1 })
    expect(sent.map((e) => e.to)).toEqual(['stale@birch.test'])
  } finally {
    await sys(Store.use((store) => store.remove(SequenceRun, { where: { recordId: id } })))
    await sys(records.deleteRecord('contacts', id))
  }
})

test('"*" in a record’s own scope field is no scope: the record and what hangs off it are head office’s alone', async () => {
  const id = (
    await sys(records.createRecord('contacts', { name: 'Alder starred', branch: 'north' }, 'seed'))
  ).id

  const on = { objectKey: 'contacts', recordId: id }
  let noteId = ''

  try {
    // Text typed into the field before scopes were turned on. Nothing lets it be written since.
    const config = spool().config
    const { scopes } = config
    config.scopes = undefined

    try {
      await run(
        Store.use((store) =>
          store.update(objectTable('contacts'), { where: { id } }, { branch: '*' }),
        ),
      )
    } finally {
      config.scopes = scopes
    }

    // Nobody who holds a scope has it, and neither does work done for "everyone's" rows.
    expect(await as('nora', records.getRecord('contacts', id))).toBeNull()
    expect(await as('sam', records.getRecord('contacts', id))).toBeNull()
    expect(await run(withAccess(scopeOnly('*'))(records.getRecord('contacts', id)))).toBeNull()
    expect(await as('hana', records.getRecord('contacts', id), null)).not.toBeNull()

    // A note on it is not stamped as everyone's: it has no scope, as its record has none.
    const note = await as(
      'hana',
      workspace.createNote(
        { title: 'Alder starred note', body: 'northsecret star', ...on },
        people.hana,
      ),
      null,
    )

    noteId = note.id
    expect(await stampOf.note(note.id)).toBeNull()
    expect(JSON.stringify(await as('sam', workspace.listNotes()))).not.toContain('starred')
    expect(JSON.stringify(await as('otto', workspace.listNotes()))).not.toContain('starred')

    // And the backfill does not take "*" for the record's scope either.
    await sys(Store.use((store) => store.update(Note, { where: { id: note.id } }, { scope: null })))
    await sys(backfillScopes())
    expect(await stampOf.note(note.id)).toBeNull()
  } finally {
    await sys(Store.use((store) => store.remove(Note, { where: { id: noteId } })))
    await sys(Store.use((store) => store.remove(Activity, { where: { recordId: id } })))
    await sys(Store.use((store) => store.remove(objectTable('contacts'), { where: { id } })))
  }
})

test('a row on an object the config doesn’t have is nobody’s, never everyone’s', async () => {
  const on = { objectKey: 'ghosts', recordId: crypto.randomUUID() }
  const plant = Store.use((store) => store.insert(Note, { title: 'Ghost note', body: '', ...on }))

  try {
    // A person can't hang a row on a record nothing can show they reach.
    await expect(as('nora', plant)).rejects.toThrow('Record not found')
    await expect(as('otto', plant)).rejects.toThrow()

    // The system's is kept with no scope, not stamped "*".
    const note = await sys(plant)
    expect(note.scope).toBeNull()

    // And one that carries "*" from an older version is not taken at its word.
    await sys(Store.use((store) => store.update(Note, { where: { id: note.id } }, { scope: '*' })))
    expect(JSON.stringify(await as('nora', workspace.listNotes()))).not.toContain('Ghost')
    expect(JSON.stringify(await as('otto', workspace.listNotes()))).not.toContain('Ghost')
    expect(JSON.stringify(await as('hana', workspace.listNotes(), null))).toContain('Ghost')
  } finally {
    await sys(Store.use((store) => store.remove(Note, { where: { title: 'Ghost note' } })))
  }
})

test('rows on a shared object’s record, and on no record, are still everyone’s', async () => {
  const on = { objectKey: 'products', recordId: ids.product }

  const note = await as(
    'nora',
    workspace.createNote({ title: 'Crate note', body: '', ...on }, nora),
  )

  try {
    expect(await stampOf.note(note.id)).toBe('*')

    for (const who of ['sam', 'otto', 'ned'] as const) {
      expect(titles(await as(who, workspace.listNotes(on)))).toEqual(['Crate note'])
    }

    // Sam writes South, and so may change what is everyone's.
    await as('sam', workspace.updateNote(note.id, { title: 'Crate note', body: 'seen' }))
    expect(await sys(scopesWaiting())).toEqual(SETTLED)
  } finally {
    await sys(Store.use((store) => store.remove(Note, { where: { id: note.id } })))
  }
})
