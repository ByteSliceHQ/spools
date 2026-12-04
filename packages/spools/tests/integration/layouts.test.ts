import { beforeAll, expect } from 'bun:test'

import { layoutRecords, layoutSummary, MAX_LAYOUT_ROWS } from '../../src/server/layouts'
import * as records from '../../src/server/records'
import { Invalid } from '../../src/server/runtime/errors'
import { failure, run } from '../../src/testing/run'
import { exampleTest, isExampleApp } from './example-app'

// What a layout's `records` and `summary` tools read (docs/layouts.md#tools), against a real database.
const tag = `lay${Date.now()}`
const me = `user_me_${tag}`
const other = `user_other_${tag}`
const id: Record<string, string> = {}

beforeAll(async () => {
  if (!isExampleApp) {
    return
  }

  const make = async (key: string, objectKey: string, values: Record<string, unknown>) => {
    id[key] = (await run(records.createRecord(objectKey, values, me))).id
  }

  await make('acme', 'companies', { name: `Acme ${tag}` })

  await make('won', 'deals', {
    title: `Won ${tag}`,
    stage: 'won',
    value: 100,
    owner: me,
    companyId: id.acme,
  })

  await make('mine', 'deals', { title: `Mine ${tag}`, stage: 'proposal', value: 300, owner: me })

  await make('theirs', 'deals', {
    title: `Theirs ${tag}`,
    stage: 'proposal',
    value: 200,
    owner: other,
  })
})

const titles = (rows: readonly { [key: string]: unknown }[]) => rows.map((row) => row.title)

exampleTest('where keeps the records whose fields hold the values, and counts them', async () => {
  const page = await run(
    layoutRecords({ objectKey: 'deals', q: tag, where: { stage: 'proposal' }, limit: 50 }, me),
  )

  expect(titles(page.rows).sort()).toEqual([`Mine ${tag}`, `Theirs ${tag}`])
  expect(page.total).toBe(2)
})

exampleTest('"@me" is whoever is signed in', async () => {
  const page = await run(
    layoutRecords({ objectKey: 'deals', q: tag, where: { owner: '@me' }, limit: 50 }, other),
  )

  expect(titles(page.rows)).toEqual([`Theirs ${tag}`])
})

exampleTest('a relation is matched by id, and its title comes with the row', async () => {
  const page = await run(
    layoutRecords({ objectKey: 'deals', where: { company: id.acme ?? '' }, limit: 50 }, me),
  )

  expect(titles(page.rows)).toEqual([`Won ${tag}`])
  expect(page.rows[0]?.company).toMatchObject({ id: id.acme, name: `Acme ${tag}` })
})

exampleTest('sorts, and gives no more than was asked while counting them all', async () => {
  const page = await run(
    layoutRecords(
      { objectKey: 'deals', q: tag, sort: { field: 'value', dir: 'desc' }, limit: 2 },
      me,
    ),
  )

  expect(titles(page.rows)).toEqual([`Mine ${tag}`, `Theirs ${tag}`])
  expect(page.total).toBe(3)
})

exampleTest('never more than the most a layout is given', async () => {
  const page = await run(layoutRecords({ objectKey: 'deals', q: tag, limit: 10_000 }, me))
  expect(page.rows.length).toBeLessThanOrEqual(MAX_LAYOUT_ROWS)
})

exampleTest('a field the object has not is refused, not ignored', async () => {
  const refused = await failure(
    layoutRecords({ objectKey: 'deals', where: { colour: 'red' }, limit: 50 }, me),
  )

  expect(refused).toBeInstanceOf(Invalid)
  expect(refused.message).toBe('"colour" is not a field of deals')
})

exampleTest("where asks more than equality with one of the list filters' questions", async () => {
  const page = await run(
    layoutRecords(
      {
        objectKey: 'deals',
        q: tag,
        where: { value: { op: 'gte', value: 200 }, stage: { op: 'notIn', value: ['won'] } },
        limit: 50,
      },
      me,
    ),
  )

  expect(titles(page.rows).sort()).toEqual([`Mine ${tag}`, `Theirs ${tag}`])
})

exampleTest('a question a field cannot be asked is refused, not ignored', async () => {
  const refused = await failure(
    layoutRecords({ objectKey: 'deals', where: { stage: { op: 'gte', value: 2 } }, limit: 50 }, me),
  )

  expect(refused).toBeInstanceOf(Invalid)
  expect(refused.message).toBe('"stage" of deals can\'t be asked "gte" with that value')
})

// Only this run's deals: nothing else in the database has these owners.
const ours = { owner: [me, other] }

exampleTest('a summary counts and adds up every matching record by a field', async () => {
  const summary = await run(
    layoutSummary({ objectKey: 'deals', by: 'stage', sum: 'value', where: ours, top: 1 }, me),
  )

  const group = (value: string) => summary.groups.find((one) => one.value === value)

  expect(summary).toMatchObject({ count: 3, sum: 600, capped: false })
  expect(group('proposal')).toMatchObject({ label: 'Proposal', count: 2, sum: 500 })
  expect(group('won')).toMatchObject({ count: 1, sum: 100 })
  // Every option keeps its place, the empty ones too.
  expect(group('lost')).toMatchObject({ count: 0, sum: 0, rows: [] })
  // The largest of the group comes with it, with its title.
  expect(titles(group('proposal')?.rows ?? [])).toEqual([`Mine ${tag}`])
})

exampleTest('"@me" keeps a summary to whoever is signed in', async () => {
  const summary = await run(
    layoutSummary({ objectKey: 'deals', sum: 'value', where: { owner: '@me' } }, other),
  )

  expect(summary).toMatchObject({ groups: [], count: 1, sum: 200 })
})

exampleTest('grouped by a teammate or a related record, largest first', async () => {
  const byOwner = await run(
    layoutSummary({ objectKey: 'deals', by: 'owner', sum: 'value', where: ours }, me),
  )

  expect(byOwner.groups.map((one) => [one.value, one.count, one.sum])).toEqual([
    [me, 2, 400],
    [other, 1, 200],
  ])

  const byCompany = await run(
    layoutSummary({ objectKey: 'deals', by: 'company', where: { owner: me } }, me),
  )

  expect(byCompany.groups.map((one) => [one.value, one.label, one.count])).toEqual([
    [id.acme ?? '', `Acme ${tag}`, 1],
    [null, 'None', 1],
  ])
})

exampleTest("only the options `where` names are a summary's groups", async () => {
  const summary = await run(
    layoutSummary(
      { objectKey: 'deals', by: 'stage', where: { ...ours, stage: ['proposal', 'won'] } },
      me,
    ),
  )

  expect(summary.groups.map((one) => [one.value, one.count])).toEqual([
    ['proposal', 2],
    ['won', 1],
  ])
})

exampleTest('a field a summary cannot group or add up by is refused', async () => {
  const refused = await failure(layoutSummary({ objectKey: 'deals', by: 'closeDate' }, me))
  expect(refused).toBeInstanceOf(Invalid)
  expect(refused.message).toContain('`by` takes a select, user, relation, boolean or text field')
})
