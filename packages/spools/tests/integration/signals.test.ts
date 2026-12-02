import { describe, expect, test } from 'bun:test'

import { Effect, Exit, Layer } from 'effect'

import { asPerson } from '../../src/server/object-access'
import * as records from '../../src/server/records'
import * as service from '../../src/server/service'
import { changedSince, changedSinceFor, recordKey } from '../../src/server/signals'
import { objectTable } from '../../src/server/spool'
import { oneOf } from '../../src/server/store/query'
import { Store } from '../../src/server/store/store'
import { ChangeSignal, TeamRole } from '../../src/server/store/tables'
import * as workspace from '../../src/server/workspace'
import { db, failure, run } from '../../src/testing/run'
import { rulesDatabase, useRulesSpool } from '../support/rules-spool'

// Change signals (src/server/signals.ts) on the rules fixture: what each kind of
// write touches, that a touch comes only once a change is kept, that a failing
// touch never fails a change, and what a teammate is told about keys they can't read.

useRulesSpool()

const person = { id: 'user_sig', email: 'sig@example.com', name: 'Sig' }

/** A token for these keys now, then a function that says which moved since. */
const watch = async (keys: string[]) => {
  const { token } = await run(changedSince(keys))
  return async () => (await run(changedSince(keys, token))).changed
}

describe('what a write touches', () => {
  test('a new record: its own mark, its object, and what `signals.also` names', async () => {
    const job = await run(service.createRecord('jobs', { name: 'Signal job' }, person))
    const moved = await watch(['jobs', recordKey('jobs', job.id), 'visits'])

    const visit = await run(
      service.createRecord('visits', { member: 'Ann', jobId: job.id }, person),
    )

    expect(await moved()).toEqual([recordKey('jobs', job.id), 'visits'])

    const again = await watch([recordKey('visits', visit.id)])
    await run(service.updateRecord('visits', visit.id, { hours: 3 }, person))
    expect(await again()).toEqual([recordKey('visits', visit.id)])
  })

  test('a change that moves a relation touches the record it left and the one it joined', async () => {
    const a = await run(service.createRecord('jobs', { name: 'A' }, person))
    const b = await run(service.createRecord('jobs', { name: 'B' }, person))
    const visit = await run(service.createRecord('visits', { member: 'Bo', jobId: a.id }, person))
    const moved = await watch([recordKey('jobs', a.id), recordKey('jobs', b.id)])

    await run(service.updateRecord('visits', visit.id, { jobId: b.id }, person))
    expect(await moved()).toEqual([recordKey('jobs', a.id), recordKey('jobs', b.id)])
  })

  test('a delete, an activity, a task and a note, and a write by app code through the data layer', async () => {
    const job = await run(service.createRecord('jobs', { name: 'Busy job' }, person))
    const key = recordKey('jobs', job.id)

    for (const write of [
      () =>
        run(
          records.addActivity({
            objectKey: 'jobs',
            recordId: job.id,
            kind: 'call',
            summary: 'called',
          }),
        ),
      () =>
        run(
          workspace.createTask({ title: 'Do it', objectKey: 'jobs', recordId: job.id }, person.id),
        ),
      () =>
        run(
          workspace.createNote(
            { title: 'N', body: 'b', objectKey: 'jobs', recordId: job.id },
            person,
          ),
        ),
      () => run(records.updateRecord('jobs', job.id, { name: 'Busy job 2' })),
      () => run(service.deleteRecord('jobs', job.id, person)),
    ]) {
      const moved = await watch([key])
      await write()
      expect(await moved()).toEqual([key])
    }
  })

  test('nothing is touched for a change that is undone', async () => {
    await run(service.createRecord('jobs', { name: 'Taken', jobNumber: 'S-1' }, person))
    const moved = await watch(['jobs'])

    await failure(service.createRecord('jobs', { name: 'Again', jobNumber: 'S-1' }, person))
    expect(await moved()).toEqual([])
  })

  test('inside a transaction: told once it is kept, and nothing when it is rolled back', async () => {
    const moved = await watch(['crews'])
    const { token } = await run(changedSince(['crews']))

    const undone = await run(
      Effect.exit(
        Store.use((store) =>
          store.transaction(
            Effect.gen(function* () {
              yield* service.createRecord('crews', { name: 'Rolled back' }, person)
              // Told nothing yet: the change is not kept until the transaction is.
              expect(yield* changedSince(['crews'], token)).toMatchObject({ changed: [] })
              return yield* Effect.fail('undo it')
            }),
          ),
        ),
      ),
    )

    expect(Exit.isFailure(undone)).toBe(true)
    expect(await db.find(objectTable('crews'), { where: { name: 'Rolled back' } })).toEqual([])
    expect(await moved()).toEqual([])

    await run(
      Store.use((store) =>
        store.transaction(service.createRecord('crews', { name: 'Kept' }, person)),
      ),
    )

    expect(await moved()).toEqual(['crews'])
  })
})

describe('a touch never fails a change', () => {
  test('a store that refuses every write to the signals table still saves the record', async () => {
    const refusing = Layer.effect(
      Store,
      Store.use((store) =>
        Effect.succeed(
          Store.of({
            ...store,
            insert: (table, values) =>
              table === ChangeSignal ? Effect.die('no signals today') : store.insert(table, values),
            update: (table, which, changes) =>
              table === ChangeSignal
                ? Effect.die('no signals today')
                : store.update(table, which, changes),
          }),
        ),
      ),
    )

    const made = await run(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this test is the entry point: it swaps the store for one call.
      Effect.provide(service.createRecord('crews', { name: 'Still saved' }, person), refusing),
    )

    expect(made['name']).toBe('Still saved')
  })

  test('the database failing the touch, in a transaction or not, still saves the record', async () => {
    const database = rulesDatabase!
    // A real refusal from the database, not a stand-in's: the signals table is not there.
    await database.exec('ALTER TABLE change_signals RENAME TO change_signals_away')

    try {
      const alone = await run(service.createRecord('crews', { name: 'Saved alone' }, person))

      const inside = await run(
        Store.use((store) =>
          store.transaction(service.createRecord('crews', { name: 'Saved inside' }, person)),
        ),
      )

      expect([alone['name'], inside['name']]).toEqual(['Saved alone', 'Saved inside'])

      const kept = await db.find(objectTable('crews'), {
        filter: oneOf('name', ['Saved alone', 'Saved inside']),
      })

      expect(kept).toHaveLength(2)
    } finally {
      await database.exec('ALTER TABLE change_signals_away RENAME TO change_signals')
    }
  })
})

describe('what a teammate is told', () => {
  test('a key they may not read never says it changed', async () => {
    await db.insert(TeamRole, { email: 'look@example.com', role: 'designer' })
    const designer = { id: 'user_look', email: 'look@example.com', name: 'Look' }
    const entry = await run(service.createRecord('ledger', { path: 'secret.csv' }, person))
    const keys = ['ledger', recordKey('ledger', entry.id), 'crews']

    const first = await run(asPerson(designer)(changedSinceFor({ keys })))
    expect(first.token.split('.').slice(0, 2)).toEqual(['-', '-'])

    await run(service.updateRecord('ledger', entry.id, { path: 'secret-2.csv' }, person))
    await run(service.createRecord('crews', { name: 'New crew' }, person))

    const next = await run(asPerson(designer)(changedSinceFor({ keys, token: first.token })))
    expect(next.changed).toEqual(['crews'])
  })

  test('a record that is not there says nothing either', async () => {
    const missing = recordKey('jobs', '00000000-0000-4000-8000-000000000000')
    const said = await run(changedSinceFor({ keys: [missing] }))
    expect(said.token).toBe('-')
  })
})

describe('date-time filters to the minute', () => {
  test('find records by how many minutes ago a moment was', async () => {
    const now = Date.now()

    const recent = await run(
      service.createRecord(
        'visits',
        { member: 'Recent', checkedOutAt: new Date(now - 10 * 60_000).toISOString() },
        person,
      ),
    )

    const old = await run(
      service.createRecord(
        'visits',
        { member: 'Old', checkedOutAt: new Date(now - 120 * 60_000).toISOString() },
        person,
      ),
    )

    const newer = await run(
      records.listRecords({
        objectKey: 'visits',
        filters: [[{ field: 'checkedOutAt', op: 'newerThanMinutes', value: 30 }]],
      }),
    )

    const older = await run(
      records.listRecords({
        objectKey: 'visits',
        filters: [[{ field: 'checkedOutAt', op: 'olderThanMinutes', value: 60 }]],
      }),
    )

    expect(newer.map((r) => r.id)).toContain(recent.id)
    expect(newer.map((r) => r.id)).not.toContain(old.id)
    expect(older.map((r) => r.id)).toContain(old.id)
    expect(older.map((r) => r.id)).not.toContain(recent.id)
  })
})
