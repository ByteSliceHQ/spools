import { afterAll, beforeAll, expect } from 'bun:test'

import { spool } from '../../src/server/spool'
import { objectTables } from '../../src/server/store/objects'
import { asc, contains, desc, neq, type Query } from '../../src/server/store/query'
import { Task } from '../../src/server/store/tables'
import { db } from '../../src/testing/run'
import { exampleTest } from './example-app'

// What the store promises about the first rows of each group (`perGroup`), on whichever
// database TEST_STORE names. Each adapter reads them its own way: the SQL stores as one
// of their statements, Prisma through its raw SQL.

const batch = `pg${Date.now()}`
const due = ['A1', 'B1', 'N1', 'A2', 'B2', 'N2', 'A3', 'N3', 'A4']

const table = (key: string) => {
  const found = objectTables(spool().config)[key]

  if (!found) {
    throw new Error(`The starter has no ${key}`)
  }

  return found
}

// Nine tasks of three people, one of them nobody, each due a day after the one before.
beforeAll(async () => {
  for (const [day, title] of due.entries()) {
    await db.insert(Task, {
      title,
      createdBy: batch,
      dueDate: `2026-03-0${day + 1}`,
      assigneeId: title.startsWith('N') ? null : `${batch}-${title.charAt(0)}`,
    })
  }
})

afterAll(async () => {
  await db.remove(Task, { where: { createdBy: batch } })
  await db.remove(table('deals'), { filter: contains('title', batch) })
  await db.remove(table('companies'), { filter: contains('name', batch) })
})

const titles = async (query: Query<NonNullable<typeof Task.row>>) =>
  (
    await db.find(Task, {
      where: { createdBy: batch },
      order: [asc('dueDate'), asc('id')],
      ...query,
    })
  ).map((task) => task.title)

exampleTest(
  'no more than the limit for each value of the column, in the order asked for',
  async () => {
    expect(await titles({ perGroup: { by: 'assigneeId', limit: 2 } })).toEqual([
      'A1',
      'B1',
      'N1',
      'A2',
      'B2',
      'N2',
    ])

    expect(
      await titles({
        order: [desc('dueDate'), asc('id')],
        perGroup: { by: 'assigneeId', limit: 1 },
      }),
    ).toEqual(['A4', 'N3', 'B2'])

    expect(await titles({ perGroup: { by: 'assigneeId', limit: 0 } })).toEqual([])
  },
)

exampleTest('conditions come before the cut, and limit and offset after it', async () => {
  expect(
    await titles({ filter: neq('title', 'A1'), perGroup: { by: 'assigneeId', limit: 1 } }),
  ).toEqual(['B1', 'N1', 'A2'])

  expect(await titles({ perGroup: { by: 'assigneeId', limit: 2 }, limit: 3, offset: 1 })).toEqual([
    'B1',
    'N1',
    'A2',
  ])
})

exampleTest('the rows are as the table describes them, whichever way they were read', async () => {
  const all = await db.find(Task, {
    where: { createdBy: batch },
    order: [asc('dueDate')],
    perGroup: { by: 'assigneeId', limit: 1 },
  })

  // A moment is a Date, a day is the day it was given as, and an empty column is null.
  expect(all.map((task) => [task.title, task.dueDate, task.assigneeId, task.completedAt])).toEqual([
    ['A1', '2026-03-01', `${batch}-A`, null],
    ['B1', '2026-03-02', `${batch}-B`, null],
    ['N1', '2026-03-03', null, null],
  ])

  expect(all[0]?.createdAt).toBeInstanceOf(Date)

  const company = await db.insert(table('companies'), { name: `Grouped ${batch}` })

  for (const n of [1, 2, 3]) {
    await db.insert(table('deals'), {
      title: `Deal ${n} ${batch}`,
      companyId: company.id,
      value: '1250.50',
    })
  }

  const deals = await db.find(table('deals'), {
    select: ['title', 'value'],
    include: { company: ['name'] },
    filter: contains('title', batch),
    order: [asc('title')],
    perGroup: { by: 'companyId', limit: 2 },
  })

  // Money keeps its cents, as text, and a related record comes with its row.
  expect(deals.map((deal) => [deal['title'], deal['value'], deal['company']])).toEqual([
    [`Deal 1 ${batch}`, '1250.50', { id: company.id, name: `Grouped ${batch}` }],
    [`Deal 2 ${batch}`, '1250.50', { id: company.id, name: `Grouped ${batch}` }],
  ])
})
