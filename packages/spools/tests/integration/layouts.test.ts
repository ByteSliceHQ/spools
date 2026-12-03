import { beforeAll, expect } from 'bun:test'

import { layoutRecords, MAX_LAYOUT_ROWS } from '../../src/server/layouts'
import * as records from '../../src/server/records'
import { Invalid } from '../../src/server/runtime/errors'
import { failure, run } from '../../src/testing/run'
import { exampleTest, isExampleApp } from './example-app'

// What a layout's `records` tool reads (docs/layouts.md#tools), against a real database.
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
