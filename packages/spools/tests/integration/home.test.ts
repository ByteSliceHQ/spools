import { afterAll, beforeAll, expect } from 'bun:test'

import * as records from '../../src/server/records'
import * as workspace from '../../src/server/workspace'
import { run as go } from '../../src/testing/run'
import { exampleTest, isExampleApp } from './example-app'

// The pipeline Home shows (`home.pipeline` in the starter's config), against a real database.
const tag = `home${Date.now()}`
const designer = `user_${tag}`
const dealIds: string[] = []

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)

beforeAll(async () => {
  if (!isExampleApp) {
    return
  }

  for (const [title, value, stage, closeDate] of [
    [`Kitchen ${tag}`, '1000', 'discovery', null],
    [`Bath ${tag}`, '500', 'proposal', null],
    [`Laundry ${tag}`, '250.50', 'proposal', null],
    [`Won lately ${tag}`, '900', 'won', daysAgo(10)],
    [`Won long ago ${tag}`, '900', 'won', daysAgo(200)],
    [`Lost lately ${tag}`, '100', 'lost', daysAgo(10)],
  ] as const) {
    dealIds.push(
      (
        await go(
          records.createRecord(
            'deals',
            { title, value, stage, closeDate, owner: designer },
            designer,
          ),
        )
      ).id,
    )
  }
})

afterAll(async () => {
  if (!isExampleApp) {
    return
  }

  for (const id of dealIds) {
    await go(records.deleteRecord('deals', id))
  }
})

exampleTest(
  'someone with deals sees their own open ones by stage, and their win rate',
  async () => {
    const summary = (await go(workspace.pipelineSummary(designer)))!

    expect(summary.whose).toBe('mine')

    expect(summary.stages.map((s) => [s.value, s.count, s.total])).toEqual([
      ['discovery', 1, 1000],
      ['proposal', 2, 750.5],
    ])

    expect(summary.count).toBe(3)
    expect(summary.total).toBe(1750.5)
    // Closed in the last 90 days: the deal won 200 days ago is not counted.
    expect([summary.won, summary.lost, summary.days]).toEqual([1, 1, 90])
    expect(summary.truncated).toBe(false)
  },
)

exampleTest('someone no deal names is shown the whole team', async () => {
  const summary = (await go(workspace.pipelineSummary(`nobody_${tag}`)))!

  expect(summary.whose).toBe('everyone')
  expect(summary.count).toBeGreaterThanOrEqual(3)
  expect(summary.stages.find((s) => s.value === 'proposal')!.count).toBeGreaterThanOrEqual(2)
  expect(summary.won).toBeGreaterThanOrEqual(1)
})

exampleTest('Reports show the pipeline per person, named from the team', async () => {
  // A deal that names nobody is counted under Nobody, not under a name made of "null".
  const unowned = await go(
    records.createRecord('deals', { title: `Nobody's ${tag}`, stage: 'discovery' }, designer),
  )

  dealIds.push(unowned.id)

  const { pipeline } = await go(workspace.buildReports([{ id: designer, name: 'Dee Designer' }]))
  // One owner field in the starter, so one table.
  expect(pipeline!.by.map((b) => b.field)).toEqual(['owner'])
  const rows = pipeline!.by[0]!.rows
  const mine = rows.find((r) => r.id === designer)

  expect(pipeline!.days).toBe(90)

  // Three open, and of the three closed, the two closed in the last 90 days.
  expect(mine).toEqual({
    id: designer,
    name: 'Dee Designer',
    open: 3,
    total: 1750.5,
    won: 1,
    lost: 1,
  })

  expect(rows.find((r) => r.id === '')?.name).toBe('Nobody')
  expect(rows.map((r) => r.id)).not.toContain('null')
})
