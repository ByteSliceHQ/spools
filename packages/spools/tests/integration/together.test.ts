import { describe, expect, test } from 'bun:test'

import { Effect } from 'effect'

import * as records from '../../src/server/records'
import { Conflict, Invalid } from '../../src/server/runtime/errors'
import * as service from '../../src/server/service'
import { failure, run } from '../../src/testing/run'
import { useRulesSpool } from '../support/rules-spool'

// Several writes as one (`service.writeTogether`) and a record by its key
// (`service.upsertRecord`), on the rules Spool: jobs are unique by job number,
// visits point at a job and hold crews.

const person = { id: 'user_pat', email: 'pat@example.com', name: 'Pat Office' }

/** What the app's hooks were called with, in order. */
const calls: string[] = []

const extensions = {
  hooks: {
    beforeCreate: ({
      objectKey,
      values,
    }: {
      objectKey: string
      values: Record<string, unknown>
    }) => {
      calls.push(`before ${objectKey} ${String(values['name'] ?? values['member'])}`)
      return undefined
    },
    afterCreate: ({
      objectKey,
      record,
    }: {
      objectKey: string
      record: Record<string, unknown>
    }) => {
      calls.push(`after ${objectKey} ${String(record['name'] ?? record['member'])}`)
    },
  },
}

useRulesSpool(extensions)

const jobsNamed = async (name: string) =>
  await run(records.listRecords({ objectKey: 'jobs', where: { name }, relations: 'none' }))

const visitsOf = async (jobId: string) =>
  await run(records.listRecords({ objectKey: 'visits', where: { job: jobId } }))

describe('several writes as one', () => {
  test('every write is kept, and a later one points at a record an earlier one makes', async () => {
    calls.length = 0

    const [job, crew, first, second] = await run(
      service.writeTogether(
        [
          { create: 'jobs', as: 'job', values: { name: 'Roof', jobNumber: 'T-1' } },
          { create: 'crews', as: 'crew', values: { name: 'Day crew' } },
          {
            create: 'visits',
            values: { member: 'Ada', jobId: { ref: 'job' }, crewIds: [{ ref: 'crew' }] },
          },
          { create: 'visits', values: { member: 'Bo', jobId: { ref: 'job' }, hours: 2 } },
        ],
        person,
      ),
    )

    expect(job?.['name']).toBe('Roof')
    expect(first?.['jobId']).toBe(job?.id)
    expect(second?.['jobId']).toBe(job?.id)

    const visits = await visitsOf(job?.id ?? '')
    expect(visits.map((visit) => visit['member']).toSorted()).toEqual(['Ada', 'Bo'])

    // The link to the crew made in the same list is there.
    const read = await run(records.getRecord('visits', first?.id ?? ''))
    expect(JSON.stringify(read?.['crew'])).toContain(crew?.id ?? 'no crew')

    // Each has its line on the timeline, put down to whoever wrote.
    const lines = await run(records.listActivities('jobs', job?.id ?? ''))
    expect(lines.map((line) => line.summary)).toEqual(['created this job'])
    expect(lines[0]?.actorId).toBe(person.id)

    // Every `before` hook, then (the writes kept) every `after` hook, in the list's order.
    expect(calls).toEqual([
      'before jobs Roof',
      'before crews Day crew',
      'before visits Ada',
      'before visits Bo',
      'after jobs Roof',
      'after crews Day crew',
      'after visits Ada',
      'after visits Bo',
    ])
  })

  test('a write the Spool refuses keeps none of them, and says which it was', async () => {
    const error = await failure(
      service.writeTogether(
        [
          { create: 'jobs', as: 'job', values: { name: 'Half kept' } },
          // `member` is required.
          { create: 'visits', values: { jobId: { ref: 'job' } } },
        ],
        person,
      ),
    )

    expect(error).toBeInstanceOf(Invalid)
    expect(error.message).toStartWith('Write 2 (visits): ')
    expect(await jobsNamed('Half kept')).toEqual([])
  })

  test('a uniqueness rule broken by a later write keeps none of them, as a Conflict', async () => {
    await run(service.createRecord('jobs', { name: 'Taken', jobNumber: 'T-2' }, person))

    const error = await failure(
      service.writeTogether(
        [
          { create: 'jobs', values: { name: 'Before the clash' } },
          { create: 'jobs', values: { name: 'Clash', jobNumber: 'T-2' } },
        ],
        person,
      ),
    )

    expect(error).toBeInstanceOf(Conflict)
    expect(error).toMatchObject({ rule: 'oneJobPerNumber' })
    expect(await jobsNamed('Before the clash')).toEqual([])
  })

  test('two writes of one list that break a rule between them keep neither', async () => {
    const error = await failure(
      service.writeTogether(
        [
          { create: 'jobs', values: { name: 'Twin A', jobNumber: 'T-3' } },
          { create: 'jobs', values: { name: 'Twin B', jobNumber: 'T-3' } },
        ],
        person,
      ),
    )

    expect(error).toBeInstanceOf(Conflict)
    expect(await jobsNamed('Twin A')).toEqual([])
  })

  test('changes and deletes go with the rest, and a record that is not there keeps none', async () => {
    const job = await run(service.createRecord('jobs', { name: 'Old name' }, person))
    const gone = await run(service.createRecord('crews', { name: 'Going' }, person))

    const [changed, deleted, visit] = await run(
      service.writeTogether(
        [
          { update: 'jobs', id: job.id, values: { name: 'New name' } },
          { delete: 'crews', id: gone.id },
          { create: 'visits', values: { member: 'Cy', jobId: job.id } },
        ],
        person,
      ),
    )

    expect(changed?.['name']).toBe('New name')
    expect(deleted).toBeNull()
    expect(visit?.['jobId']).toBe(job.id)
    expect(await run(records.getRecord('crews', gone.id))).toBeNull()

    const error = await failure(
      service.writeTogether(
        [
          { update: 'jobs', id: job.id, values: { name: 'Never' } },
          { delete: 'crews', id: gone.id },
        ],
        person,
      ),
    )

    expect(error).toBeInstanceOf(Invalid)
    expect(error.message).toStartWith('Write 2 (crews): no such record')
    expect((await run(records.getRecord('jobs', job.id)))?.['name']).toBe('New name')
  })

  test('a name no earlier write has, or one used twice, is refused before anything is written', async () => {
    const unknown = await failure(
      service.writeTogether(
        [{ create: 'visits', values: { member: 'Di', jobId: { ref: 'nobody' } } }],
        person,
      ),
    )

    expect(unknown.message).toContain('points at "nobody"')

    const twice = await failure(
      service.writeTogether(
        [
          { create: 'jobs', as: 'job', values: { name: 'Named once' } },
          { create: 'jobs', as: 'job', values: { name: 'Named twice' } },
        ],
        person,
      ),
    )

    expect(twice.message).toContain('named "job" already')
    expect(await jobsNamed('Named once')).toEqual([])
  })

  test('an upsert in the list changes the record its key names, or makes it', async () => {
    const write = (name: string) =>
      service.writeTogether(
        [
          { upsert: 'jobs', by: ['jobNumber'], as: 'job', values: { name, jobNumber: 'T-4' } },
          { create: 'visits', values: { member: name, jobId: { ref: 'job' } } },
        ],
        person,
      )

    const [made] = await run(write('Made'))
    const [changed] = await run(write('Changed'))

    expect(changed?.id).toBe(made?.id)
    expect(changed?.['name']).toBe('Changed')
    // Both lists' visits point at the one job.
    expect((await visitsOf(made?.id ?? '')).length).toBe(2)
  })
})

describe('a record by its key', () => {
  test('makes the record the first time and changes it after', async () => {
    const first = await run(
      service.upsertRecord('jobs', ['jobNumber'], { name: 'Keyed', jobNumber: 'K-1' }, person),
    )

    const second = await run(
      service.upsertRecord(
        'jobs',
        ['jobNumber'],
        { name: 'Keyed again', jobNumber: 'K-1' },
        person,
      ),
    )

    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.record.id).toBe(first.record.id)
    expect(second.record['name']).toBe('Keyed again')
  })

  test('two at once leave one record', async () => {
    const both = await run(
      Effect.all(
        ['Racer A', 'Racer B'].map((name) =>
          service.upsertRecord('jobs', ['jobNumber'], { name, jobNumber: 'K-2' }, person),
        ),
        { concurrency: 'unbounded' },
      ),
    )

    expect(new Set(both.map((each) => each.record.id)).size).toBe(1)

    expect(
      (await run(records.listRecords({ objectKey: 'jobs', where: { jobNumber: 'K-2' } }))).length,
    ).toBe(1)
  })

  test('fields no rule keeps unique for every record are refused', async () => {
    // No rule at all.
    const none = await failure(service.upsertRecord('jobs', ['name'], { name: 'x' }, person))
    expect(none).toBeInstanceOf(Invalid)
    expect(none.message).toContain('no "unique" rule on name alone')

    // A rule with a `where` holds for some records only.
    const partial = await failure(
      service.upsertRecord('visits', ['member', 'job'], { member: 'Ed', jobId: 'x' }, person),
    )

    expect(partial).toBeInstanceOf(Invalid)

    // The key itself has to be given.
    const empty = await failure(
      service.upsertRecord('jobs', ['jobNumber'], { name: 'No number' }, person),
    )

    expect(empty.message).toContain('jobNumber: the record is found by this')
  })
})

test('one conditional writer wins and a stale batch keeps nothing', async () => {
  const job = await run(service.createRecord('jobs', { name: 'Shared' }, person))

  const update = (name: string) =>
    run(
      service.writeTogether(
        [
          {
            update: 'jobs',
            id: job.id,
            expected: { name: 'Shared', notes: null },
            values: { name },
          },
        ],
        person,
      ),
    )

  const results = await Promise.allSettled([update('Left'), update('Right')])
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)

  const stale = service.writeTogether(
    [
      { create: 'jobs', values: { name: 'Rollback conditional' } },
      {
        update: 'jobs',
        id: job.id,
        expected: { updatedAt: job.updatedAt.toISOString() },
        values: { name: 'Stale' },
      },
    ],
    person,
  )

  expect(await failure(stale)).toBeInstanceOf(Conflict)
  expect(await jobsNamed('Rollback conditional')).toEqual([])

  expect(
    await failure(
      service.updateRecord('jobs', job.id, { name: 'Wrong' }, person, { missing: null }),
    ),
  ).toBeInstanceOf(Invalid)
})
