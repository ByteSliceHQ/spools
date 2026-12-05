import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PGlite } from '@electric-sql/pglite'
import { Effect, Exit, Layer } from 'effect'

import { pglite } from '../../src/adapters/database/pglite/server'
import { connection } from '../../src/adapters/database/postgres/server'
import { spoolConfigSchema } from '../../src/core/config-schema'
import { httpLayer } from '../../src/server/runtime/http'
import { objectTables } from '../../src/server/store/objects'
import {
  asc,
  contains,
  desc,
  neq,
  oneOf,
  or,
  type OrderBy,
  type Predicate,
  type Query,
  search,
  some,
} from '../../src/server/store/query'
import { allTables, schemaSql } from '../../src/server/store/schema-sql'
import { placeholders, relatedOrderText, selectSql, updateSql } from '../../src/server/store/sql'
import { type Backend, makeStore, Store, type StoreShape } from '../../src/server/store/store'
import { createdAt, defineTable, id, optional, text, updatedAt } from '../../src/server/store/table'
import { Integration, Note, SequenceRun, Task, TeamRole } from '../../src/server/store/tables'
import { testRuntime } from '../../src/testing/run'
import example from '../fixtures/example.config.json' with { type: 'json' }

// The store's promises, on Postgres in this process. The integration tests put
// every adapter through the same server code (TEST_STORE); these are the parts
// that are easiest to get wrong in a new one.

const config = spoolConfigSchema.parse(example)
const tables = objectTables(config)

const object = (key: string) => {
  const table = tables[key]

  if (!table) {
    throw new Error(`The example config has no ${key}`)
  }

  return table
}

const client = await PGlite.create()

for (const statement of schemaSql(allTables(config))) {
  await client.exec(statement)
}

const rt = testRuntime(pglite({ client }).layer.pipe(Layer.provide(httpLayer())))

const use = <A, E>(work: (store: StoreShape) => Effect.Effect<A, E>) =>
  rt.runPromise(Store.use(work))

afterAll(async () => {
  await rt.dispose()
  await client.close()
})

describe('a store', () => {
  test('fills in ids, times, defaults and empty columns, and gives back what the table describes', async () => {
    const task = await use((s) => s.insert(Task, { title: 'Call back', dueDate: '2026-02-28' }))
    expect(task.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(task.createdAt).toBeInstanceOf(Date)
    expect(task.updatedAt).toBeInstanceOf(Date)
    expect(task.completedAt).toBeNull()
    // A day stays the day it is, wherever the server is.
    expect(task.dueDate).toBe('2026-02-28')

    const run = await use((s) =>
      s.insert(SequenceRun, {
        campaignKey: 'c',
        objectKey: 'contacts',
        recordId: 'r',
        status: 'active',
      }),
    )

    expect(run.attempts).toBe(0)
  })

  test('money keeps its cents, as text', async () => {
    const deal = await use((s) =>
      s.insert(object('deals'), { title: 'Cents', value: '90071992547.10' }),
    )

    expect(deal['value']).toBe('90071992547.10')
  })

  test('a change says how many rows it made, and moves the time they changed', async () => {
    const note = await use((s) => s.insert(Note, { title: 'Before', body: '' }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(await use((s) => s.update(Note, { where: { id: note.id } }, { title: 'After' }))).toBe(1)
    const after = await use((s) => s.first(Note, { where: { id: note.id } }))
    expect(after?.title).toBe('After')
    expect(after?.updatedAt.getTime()).toBeGreaterThan(note.updatedAt.getTime())

    expect(await use((s) => s.update(Note, { where: { id: 'nobody' } }, { title: 'After' }))).toBe(
      0,
    )
  })

  test('of two callers making the same change to a row, exactly one is told it did', async () => {
    const dueAt = new Date('2026-05-01T12:00:00.123Z')

    const run = await use((s) =>
      s.insert(SequenceRun, {
        campaignKey: 'c2',
        objectKey: 'contacts',
        recordId: 'r',
        status: 'active',
        dueAt,
      }),
    )

    const hold = use((s) =>
      Effect.all(
        [1, 2, 3].map((n) =>
          s.update(
            SequenceRun,
            { where: { id: run.id, status: 'active', dueAt } },
            { dueAt: new Date(dueAt.getTime() + n * 1000) },
          ),
        ),
        { concurrency: 'unbounded' },
      ),
    )

    expect((await hold).sort()).toEqual([0, 0, 1])
  })

  test('breaking a uniqueness rule is a DatabaseError', async () => {
    const row = { email: 'u@example.com', role: 'manager' }
    await use((s) => s.insert(TeamRole, row))
    const error = await use((s) => Effect.flip(s.insert(TeamRole, row)))
    expect(error._tag).toBe('DatabaseError')
    expect(error.message).toContain('duplicate key')
  })

  test('a change or a delete with no condition is refused: it would reach every row', async () => {
    const exits = await use((s) =>
      Effect.all([
        Effect.exit(s.remove(Task, {})),
        Effect.exit(s.update(Task, { where: {} }, { title: 'x' })),
      ]),
    )

    expect(exits.every(Exit.isFailure)).toBe(true)
    expect(await use((s) => s.count(Task))).toBeGreaterThan(0)
  })

  test('null in `where` means empty', async () => {
    const before = await use((s) => s.count(Task, { where: { completedAt: null } }))
    const done = await use((s) => s.insert(Task, { title: 'Done', completedAt: new Date() }))
    expect(await use((s) => s.count(Task, { where: { completedAt: null } }))).toBe(before)
    await use((s) => s.remove(Task, { where: { id: done.id } }))
  })

  test('related records come back with the rows, whole or in part, and empty when there are none', async () => {
    const company = await use((s) => s.insert(object('companies'), { name: 'Initech' }))

    const deal = await use((s) =>
      s.insert(object('deals'), { title: 'Linked', companyId: company.id }),
    )

    const alone = await use((s) => s.insert(object('deals'), { title: 'Alone' }))

    const rows = await use((s) =>
      s.find(object('deals'), {
        select: ['id', 'title'],
        include: { company: ['name'], contact: 'all' },
        filter: oneOf('id', [deal.id, alone.id]),
        order: [desc('title')],
      }),
    )

    expect(rows.map((r) => [r['title'], r['company'], r['contact']])).toEqual([
      ['Linked', { id: company.id, name: 'Initech' }, null],
      ['Alone', null, null],
    ])

    // Both ways along a relation.
    expect(
      (
        await use((s) =>
          s.find(object('companies'), {
            filter: some('dealsViaCompany', contains('title', 'LINK')),
          }),
        )
      ).length,
    ).toBe(1)
  })

  test('text is searched by stemmed words, with the last one unfinished, and never as an operator', async () => {
    await use((s) =>
      s.insert(Note, { title: 'Cabinets', body: 'The quartz backsplash arrives Tuesday' }),
    )

    const find = (text: string) => use((s) => s.count(Note, { filter: search(text) }))
    expect(await find('cabinet quartz backs')).toBe(1)
    expect(await find('quartz granite')).toBe(0)

    for (const odd of ["'", "a' | b:*", '\\', '!', '& |', "''':*", "it's (", "quartz \\'"]) {
      expect(typeof (await find(odd))).toBe('number')
    }
  })

  test('what someone typed is a value, whatever is in it', async () => {
    const typed = `'; DROP TABLE "notes"; --`
    const note = await use((s) => s.insert(Note, { title: typed, body: '' }))

    expect(
      (await use((s) => s.find(Note, { filter: contains('title', typed) }))).map((n) => n.id),
    ).toEqual([note.id])

    // % and _ are themselves, not wildcards.
    expect(await use((s) => s.count(Note, { filter: contains('title', '%') }))).toBe(0)
  })

  test('an order by a related record’s column can carry a condition: a record that fails it sorts as none', async () => {
    const deals = object('deals')

    const [zed, acme] = await Promise.all(
      ['Zed order co', 'Acme order co'].map((name) =>
        use((s) => s.insert(object('companies'), { name })),
      ),
    )

    const made = await Promise.all(
      [
        ['Order 3', zed?.id],
        ['Order 2', acme?.id],
        ['Order 1', null],
      ].map(([title, companyId]) => use((s) => s.insert(deals, { title, companyId }))),
    )

    const titles = (by: OrderBy) =>
      use((s) =>
        s.find(deals, {
          filter: oneOf(
            'id',
            made.map((deal) => deal.id),
          ),
          order: [desc(by, 'last'), desc('title')],
        }),
      ).then((rows) => rows.map((row) => row['title']))

    expect(await titles(['company', 'name'])).toEqual(['Order 3', 'Order 2', 'Order 1'])

    // Zed fails the condition, so its deal sorts with the one that has no company.
    expect(
      await titles({ related: ['company', 'name'], where: oneOf('name', ['Acme order co']) }),
    ).toEqual(['Order 2', 'Order 3', 'Order 1'])
  })
})

describe('the first rows of each group', () => {
  // Nine tasks of three people, one of them nobody, each due a day after the one before.
  const batch = 'per-group'
  const due = ['A1', 'B1', 'N1', 'A2', 'B2', 'N2', 'A3', 'N3', 'A4']
  const assignee = { A: 'ann', B: 'bob', N: null }

  beforeAll(async () => {
    for (const [day, title] of due.entries()) {
      await use((s) =>
        s.insert(Task, {
          title,
          createdBy: batch,
          dueDate: `2026-03-0${day + 1}`,
          assigneeId: title.startsWith('A')
            ? assignee.A
            : title.startsWith('B')
              ? assignee.B
              : assignee.N,
        }),
      )
    }
  })

  const titles = async (query: Query<NonNullable<typeof Task.row>>) =>
    (
      await use((s) =>
        s.find(Task, {
          where: { createdBy: batch },
          order: [asc('dueDate'), asc('id')],
          ...query,
        }),
      )
    ).map((task) => task.title)

  test('no more than the limit for each value of the column, and a row with none is in a group too', async () => {
    // Two of each of the three, in the order asked for and not group by group.
    expect(await titles({ perGroup: { by: 'assigneeId', limit: 2 } })).toEqual([
      'A1',
      'B1',
      'N1',
      'A2',
      'B2',
      'N2',
    ])

    // A group with fewer than the limit gives what it has.
    expect(await titles({ perGroup: { by: 'assigneeId', limit: 3 } })).toEqual([
      'A1',
      'B1',
      'N1',
      'A2',
      'B2',
      'N2',
      'A3',
      'N3',
    ])

    expect(await titles({ perGroup: { by: 'assigneeId', limit: 0 } })).toEqual([])
  })

  test("which rows are a group's first follows the order", async () => {
    expect(
      await titles({
        order: [desc('dueDate'), asc('id')],
        perGroup: { by: 'assigneeId', limit: 1 },
      }),
    ).toEqual(['A4', 'N3', 'B2'])
  })

  test('conditions choose the rows before the first of each group are taken', async () => {
    expect(
      await titles({ filter: neq('title', 'A1'), perGroup: { by: 'assigneeId', limit: 1 } }),
    ).toEqual(['B1', 'N1', 'A2'])
  })

  test('limit and offset count the rows that are left, all groups together', async () => {
    expect(await titles({ perGroup: { by: 'assigneeId', limit: 2 }, limit: 3, offset: 1 })).toEqual(
      ['B1', 'N1', 'A2'],
    )
  })

  test('the rows are as the table describes them, with the columns and related records asked for', async () => {
    const company = await use((s) => s.insert(object('companies'), { name: 'Grouped Co' }))

    for (const title of ['Grouped 1', 'Grouped 2', 'Grouped 3']) {
      await use((s) =>
        s.insert(object('deals'), { title, companyId: company.id, value: '1250.50' }),
      )
    }

    const rows = await use((s) =>
      s.find(object('deals'), {
        select: ['title', 'value', 'createdAt'],
        include: { company: ['name'] },
        filter: contains('title', 'Grouped '),
        order: [asc('title')],
        perGroup: { by: 'companyId', limit: 2 },
      }),
    )

    expect(rows.map((r) => [r['title'], r['value'], r['company']])).toEqual([
      ['Grouped 1', '1250.50', { id: company.id, name: 'Grouped Co' }],
      ['Grouped 2', '1250.50', { id: company.id, name: 'Grouped Co' }],
    ])

    expect(rows[0]?.createdAt).toBeInstanceOf(Date)
  })

  test("a backend that ignores it is stopped: more rows than the limit for one group is the adapter's bug", async () => {
    const unused = Effect.die(new Error('Not used by this test'))

    // Every row of the group, as a backend written before `perGroup` would answer.
    const deaf: Backend<never> = {
      find: () =>
        Effect.succeed([
          { id: '1', assigneeId: 'ann' },
          { id: '2', assigneeId: 'ann' },
          { id: '3', assigneeId: 'bob' },
        ]),
      count: () => unused,
      countValues: () => unused,
      insert: () => unused,
      update: () => unused,
      remove: () => unused,
      refreshDates: () => unused,
      lock: () => unused,
      transaction: (program) => program,
      ping: unused,
    }

    const store = makeStore(deaf)

    expect(
      Effect.runPromise(store.find(Task, { perGroup: { by: 'assigneeId', limit: 1 } })),
    ).rejects.toThrow(
      'ignored "perGroup" on tasks: it gave back more rows for one "assigneeId" than the limit of 1',
    )

    // Within the limit, the rows are the backend's.
    expect(
      await Effect.runPromise(store.find(Task, { perGroup: { by: 'assigneeId', limit: 2 } })),
    ).toHaveLength(3)
  })
})

describe('a transaction', () => {
  const titled = (title: string) => use((s) => s.count(Note, { where: { title } }))

  test('keeps everything the program wrote, and its reads see its own writes', async () => {
    const seen = await use((s) =>
      s.transaction(
        Effect.gen(function* () {
          yield* s.insert(Note, { title: 'Kept one', body: '' })
          yield* s.insert(Note, { title: 'Kept two', body: '' })
          return yield* s.count(Note, { where: { title: 'Kept one' } })
        }),
      ),
    )

    expect(seen).toBe(1)
    expect(await titled('Kept one')).toBe(1)
    expect(await titled('Kept two')).toBe(1)
  })

  test('undoes everything when the program fails, and fails the way the program did', async () => {
    const failure = await rt.runPromise(
      Effect.flip(
        Store.use((s) =>
          s.transaction(
            Effect.gen(function* () {
              yield* s.insert(Note, { title: 'Undone by a failure', body: '' })
              return yield* Effect.fail('refused' as const)
            }),
          ),
        ),
      ),
    )

    expect(failure).toBe('refused')
    expect(await titled('Undone by a failure')).toBe(0)
  })

  test('undoes everything when the program has a bug', async () => {
    const exit = await rt.runPromiseExit(
      Store.use((s) =>
        s.transaction(
          Effect.gen(function* () {
            yield* s.insert(Note, { title: 'Undone by a bug', body: '' })
            return yield* Effect.die(new Error('a bug'))
          }),
        ),
      ),
    )

    expect(Exit.isFailure(exit)).toBe(true)
    expect(await titled('Undone by a bug')).toBe(0)
  })

  test('one inside another is part of the outer one', async () => {
    const failure = await rt.runPromise(
      Effect.flip(
        Store.use((s) =>
          s.transaction(
            Effect.gen(function* () {
              yield* s.transaction(s.insert(Note, { title: 'Inner', body: '' }))
              return yield* Effect.fail('outer refused' as const)
            }),
          ),
        ),
      ),
    )

    expect(failure).toBe('outer refused')
    expect(await titled('Inner')).toBe(0)
  })

  test('a statement the database refuses undoes what came before it', async () => {
    const first = await use((s) =>
      s.insert(TeamRole, { email: 'u-tx@example.com', role: 'manager' }),
    )

    const exit = await rt.runPromiseExit(
      Store.use((s) =>
        s.transaction(
          Effect.gen(function* () {
            yield* s.insert(Note, { title: 'Before the refusal', body: '' })
            // One row for a person and a role: a second is refused.

            yield* s.insert(TeamRole, { email: first.email, role: first.role })
          }),
        ),
      ),
    )

    expect(Exit.isFailure(exit)).toBe(true)
    expect(await titled('Before the refusal')).toBe(0)
  })

  test('holding rows says how many are held', async () => {
    const note = await use((s) => s.insert(Note, { title: 'Held', body: '' }))

    const held = await use((s) =>
      s.transaction(
        Effect.all([
          s.lock(Note, { where: { id: note.id } }),
          s.lock(Note, { where: { id: '00000000-0000-4000-8000-000000000000' } }),
        ]),
      ),
    )

    expect(held).toEqual([1, 0])
  })
})

describe('SQL', () => {
  const query = (predicate: Predicate) =>
    selectSql(Task, {
      predicate,
      order: undefined,
      limit: undefined,
      offset: undefined,
      perGroup: undefined,
      select: ['id'],
      include: undefined,
    })

  test('every value is a parameter', () => {
    const { text, params } = placeholders(
      query(or(contains('title', '50%'), oneOf('id', ['a', 'b']))),
    )

    expect(text).toBe(
      'SELECT t0."id" AS "id" FROM "public"."tasks" t0 WHERE (t0."title" ILIKE $1::text OR t0."id" IN ($2::text, $3::text))',
    )

    expect(params).toEqual(['%50\\%%', 'a', 'b'])
  })

  test("a column or relation the table doesn't have is refused, not written", () => {
    expect(() => query({ op: 'eq', column: 'id" = \'\' OR "1', value: 'x' })).toThrow('No column')
    expect(() => query(some('secrets'))).toThrow('No relation')
    expect(() => updateSql(Task, { op: 'null', column: 'id' }, { nope: 1 })).toThrow('No column')
  })

  test('an empty list of values matches nothing', () => {
    expect(query(oneOf('id', [])).parts.join('')).toContain('WHERE FALSE')
  })

  test('an order by a related record under a condition keeps the condition, with or without parameters', () => {
    const by = { related: ['company', 'name'], where: oneOf('name', ["O'Hara", 'Acme']) } as const

    const { text, params } = placeholders(
      selectSql(object('deals'), {
        predicate: undefined,
        order: [desc(by)],
        limit: undefined,
        offset: undefined,
        perGroup: undefined,
        select: ['id'],
        include: undefined,
      }),
    )

    expect(text).toBe(
      'SELECT t0."id" AS "id" FROM "public"."deals" t0 ORDER BY (SELECT t1."name" FROM "public"."companies" t1 WHERE t1."id" = t0."company_id" AND t1."name" IN ($1::text, $2::text)) DESC',
    )

    expect(params).toEqual(["O'Hara", 'Acme'])

    // For a driver whose ordering takes no parameters: the same subselect, the values written out.
    expect(relatedOrderText(object('deals'), by)).toEqual({
      parts: [
        '(SELECT spools_related."name" FROM "public"."companies" spools_related WHERE spools_related."id" = ',
        ` AND spools_related."name" IN ('O''Hara', 'Acme'))`,
      ],
      key: 'companyId',
      kind: 'text',
    })

    // A condition that can't be written out is refused, never dropped.
    expect(() =>
      relatedOrderText(object('deals'), { ...by, where: contains('name', 'a') }),
    ).toThrow('cannot be written out')

    expect(() =>
      relatedOrderText(object('deals'), { ...by, where: oneOf('name', ['a\\b']) }),
    ).toThrow('cannot be written out')

    expect(relatedOrderText(object('deals'), { ...by, where: oneOf('name', []) }).parts[1]).toBe(
      ' AND FALSE)',
    )
  })

  test('the first rows of each group are one statement: the rows numbered within their group, then cut', () => {
    const { text, params } = placeholders(
      selectSql(Task, {
        predicate: oneOf('assigneeId', ['ann', 'bob']),
        order: [asc('dueDate', 'last'), asc('id')],
        limit: 50,
        offset: undefined,
        perGroup: { by: 'assigneeId', limit: 2 },
        select: ['id', 'title'],
        include: undefined,
      }),
    )

    expect(text).toBe(
      'SELECT t0."id" AS "id", t0."title" AS "title" FROM ' +
        '(SELECT t1.*, row_number() OVER (PARTITION BY t1."assignee_id" ORDER BY t1."due_date" ASC NULLS LAST, t1."id" ASC) AS "place_in_group" ' +
        'FROM "public"."tasks" t1 WHERE t1."assignee_id" IN ($1::text, $2::text)) t0 ' +
        'WHERE t0."place_in_group" <= 2 ORDER BY t0."due_date" ASC NULLS LAST, t0."id" ASC LIMIT 50',
    )

    expect(params).toEqual(['ann', 'bob'])

    expect(() =>
      selectSql(Task, {
        predicate: undefined,
        order: undefined,
        limit: undefined,
        offset: undefined,
        perGroup: { by: 'nope', limit: 1 },
        select: undefined,
        include: undefined,
      }),
    ).toThrow('No column')
  })
})

describe('the schema a store makes for itself', () => {
  let db: PGlite

  beforeAll(async () => {
    db = await PGlite.create()
  })

  afterAll(() => db.close())

  const apply = async (cfg: typeof config) => {
    for (const statement of schemaSql(allTables(cfg))) {
      await db.exec(statement)
    }
  }

  test('can be applied again, and only adds', async () => {
    await apply(config)

    await db.exec(
      `INSERT INTO companies (id, name, created_at, updated_at) VALUES ('00000000-0000-4000-8000-000000000001', 'Kept', now(), now())`,
    )

    await apply(config)
    const companies = config.objects['companies']

    if (!companies) {
      throw new Error('The example config has no companies')
    }

    const grown = spoolConfigSchema.parse({
      ...example,
      objects: {
        ...example.objects,
        companies: {
          ...example.objects.companies,
          fields: { ...example.objects.companies.fields, tier: { type: 'text', required: true } },
        },
      },
    })

    await apply(grown)

    const { rows } = await db.query<{ name: string; tier: string | null }>(
      'SELECT name, tier FROM companies',
    )

    // A required field added later has no value for the records already there; they are kept all the same.
    expect(rows).toEqual([{ name: 'Kept', tier: null }])
  })
})

describe('a data directory made by an earlier version', () => {
  // `integrations` as `main` describes it: no `shared`, `groupKey` or `ownerKey`, and one
  // row per person, provider and account. The plain index stands for any index a table drops.
  const before = defineTable({
    model: 'Integration',
    name: 'integrations',
    columns: {
      id: id(),
      createdAt: createdAt(),
      updatedAt: updatedAt(),
      userId: text(),
      provider: text(),
      account: text(),
      credentials: text(),
      scopes: text(),
      status: text(),
      lastError: optional(text()),
    },
    unique: [['userId', 'provider', 'account']],
    indexes: [['provider']],
  })

  const indexNames = async (db: PGlite) => {
    const { rows } = await db.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'integrations' ORDER BY indexname`,
    )

    return rows.map((row) => row.indexname)
  }

  test('keeps a column its table no longer describes, and stops requiring it', async () => {
    const db = await PGlite.create()

    try {
      // A table from before an update that took `type` away: required, with no default.
      await db.exec(
        `CREATE TABLE "public"."saved_views" (id text PRIMARY KEY, type text NOT NULL, kept text NOT NULL DEFAULT 'x')`,
      )

      await db.exec(`INSERT INTO saved_views (id, type) VALUES ('old', 'board')`)

      const SavedView = allTables(config).find((table) => table.name === 'saved_views')

      for (const statement of schemaSql(SavedView ? [SavedView] : [])) {
        await db.exec(statement)
      }

      const { rows: columns } = await db.query<{ name: string; required: boolean }>(
        `SELECT attname AS name, attnotnull AS required FROM pg_attribute
         WHERE attrelid = '"public"."saved_views"'::regclass AND attname IN ('type', 'kept', 'id') ORDER BY attname`,
      )

      // The primary key and a column with a default are left as they were.
      expect(columns).toEqual([
        { name: 'id', required: true },
        { name: 'kept', required: true },
        { name: 'type', required: false },
      ])

      // What it held is still there.
      const { rows } = await db.query<{ type: string }>(`SELECT type FROM saved_views`)
      expect(rows).toEqual([{ type: 'board' }])
    } finally {
      await db.close()
    }
  })

  test('loses the indexes its tables no longer declare, and nothing else', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'spools-pglite-'))

    try {
      const old = await PGlite.create(dataDir)

      for (const statement of schemaSql([before])) {
        await old.exec(statement)
      }

      await old.exec(
        `INSERT INTO integrations (id, user_id, provider, account, credentials, scopes, status, created_at, updated_at)
         VALUES ('row-1', 'ada', 'books', 'acme', 'sealed', '', 'connected', now(), now())`,
      )

      expect(await indexNames(old)).toEqual([
        'integrations_pkey',
        'integrations_provider_idx',
        'integrations_user_id_provider_account_key',
      ])

      await old.close()

      // The server starts again on the same directory, with the tables as they are now.
      const db = await PGlite.create(dataDir)

      try {
        for (const statement of schemaSql([Integration])) {
          await db.exec(statement)
        }

        // The retired unique index and the index nothing declares are gone; the primary key stays.
        expect(await indexNames(db)).toEqual([
          'integrations_owner_key_key',
          'integrations_pkey',
          'integrations_user_id_provider_account_shared_group_key_key',
        ])

        const { rows } = await db.query<{ id: string; shared: string }>(
          'SELECT id, shared FROM integrations',
        )

        expect(rows).toEqual([{ id: 'row-1', shared: '' }])

        // What the old index refused: the same person holding an account as their own and for the team.
        await db.exec(
          `INSERT INTO integrations (id, user_id, provider, account, credentials, scopes, status, shared, owner_key, created_at, updated_at)
           VALUES ('row-2', 'ada', 'books', 'acme', 'sealed', '', 'connected', 'team', 'books acme team', now(), now())`,
        )

        // Applying it again changes nothing.
        for (const statement of schemaSql([Integration])) {
          await db.exec(statement)
        }

        expect(await indexNames(db)).toHaveLength(3)
      } finally {
        await db.close()
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
})

describe('reaching a Postgres', () => {
  test('a transaction pooler gets no prepared statements; TLS follows sslmode', () => {
    expect(connection('postgresql://u:p@pooler.example:6543/db?sslmode=no-verify&supa=x')).toEqual({
      url: 'postgresql://u:p@pooler.example:6543/db',
      ssl: { rejectUnauthorized: false },
      prepare: false,
    })

    expect(connection('postgresql://u:p@db.example:5432/db?sslmode=require')).toMatchObject({
      ssl: true,
      prepare: true,
    })

    expect(connection('postgresql://u:p@127.0.0.1:5432/db').ssl).toBeUndefined()
  })
})
