import { describe, expect, test } from 'bun:test'

import { Effect } from 'effect'

import { toPublicConfig } from '../../src/core/config'
import { mapCsv, parseCsv, relationCells } from '../../src/core/csv'
import type { Hooks } from '../../src/core/extensions'
import * as records from '../../src/server/records'
import { Invalid } from '../../src/server/runtime/errors'
import { deepSearch, quickIndex, suggestValues } from '../../src/server/search'
import * as service from '../../src/server/service'
import { spoolConfig } from '../../src/server/spool'
import { linkSide, objectTables } from '../../src/server/store/objects'
import { Store } from '../../src/server/store/store'
import { runTool } from '../../src/server/tools'
import { calculate } from '../../src/server/views'
import { buildReports, exportCsv } from '../../src/server/workspace'
import { db, failure, run } from '../../src/testing/run'
import { groupLimits, reads, useRelationsSpool, writes } from '../support/relations-spool'

// Many-to-many relations end to end, on a Spool of its own (PGlite): people
// have tags (which list their people back), are on several teams, and have
// mentors among the other people.

const actor = { id: 'user_test', email: 'tester@example.com', name: 'Test User' }
const seen: { hook: string; ids: unknown; previous?: unknown }[] = []

const hooks: Hooks = {
  afterCreate: ({ objectKey, record }) => {
    if (objectKey === 'people') {
      seen.push({ hook: 'afterCreate', ids: record['tagsIds'] })
    }
  },
  afterUpdate: ({ objectKey, record, previous }) => {
    if (objectKey === 'people') {
      seen.push({ hook: 'afterUpdate', ids: record['tagsIds'], previous: previous['tagsIds'] })
    }
  },
}

useRelationsSpool({ hooks })

const make = async (objectKey: string, values: Record<string, unknown>) =>
  await run(service.createRecord(objectKey, values, actor))

const named = async (objectKey: string, name: string) => (await make(objectKey, { name })).id

const get = async (objectKey: string, id: string) => {
  const record = await run(records.getRecord(objectKey, id))

  if (!record) {
    throw new Error(`No ${objectKey} ${id}`)
  }

  return record
}

const change = async (objectKey: string, id: string, values: Record<string, unknown>) =>
  await run(service.updateRecord(objectKey, id, values, actor))

const timeline = async (objectKey: string, id: string) =>
  (await run(records.listActivities(objectKey, id))).map((a) => a.summary)

const names = async (query: records.ListQuery) =>
  (await run(records.listRecords({ ...query, sort: { field: 'name', dir: 'asc' } }))).map(
    (r) => r['name'],
  )

describe('reading and writing', () => {
  test('a record is created with its related records, and brings back their ids and titles', async () => {
    const vip = await named('tags', 'VIP')
    const partner = await named('tags', 'Partner')

    const ada = await make('people', { name: 'Ada', tagsIds: [vip, partner, vip] })

    // In title order, each once.
    expect(ada['tags']).toEqual([
      { id: partner, name: 'Partner' },
      { id: vip, name: 'VIP' },
    ])

    expect(ada['tagsIds']).toEqual([partner, vip])
    expect(ada['tagsCount']).toBe(2)
    expect(ada['teams']).toEqual([])
    expect(ada['teamsIds']).toEqual([])
    expect(ada['teamsCount']).toBe(0)

    const read = await get('people', ada.id)
    expect(read['tagsIds']).toEqual([partner, vip])

    // The inverse field shows the same links from the other side.
    const tag = await get('tags', vip)
    expect(tag['people']).toEqual([{ id: ada.id, name: 'Ada' }])
    expect(tag['peopleIds']).toEqual([ada.id])

    expect(seen.at(-1)).toEqual({ hook: 'afterCreate', ids: [partner, vip] })
    expect(await timeline('people', ada.id)).toEqual(['created this person'])
  })

  test('an update replaces the set, or adds to it and takes from it', async () => {
    const [a, b, c] = [
      await named('tags', 'Alpha'),
      await named('tags', 'Beta'),
      await named('tags', 'Gamma'),
    ]

    const person = await make('people', { name: 'Grace', tagsIds: [a] })

    const replaced = await change('people', person.id, { tagsIds: [b, c] })
    expect(replaced?.['tagsIds']).toEqual([b, c])
    expect(seen.at(-1)).toEqual({ hook: 'afterUpdate', ids: [b, c], previous: [a] })

    const added = await change('people', person.id, { tagsIds: { add: [a, b], remove: [c] } })
    expect(added?.['tagsIds']).toEqual([a, b])

    // As a form or a CSV row sends it: ids in one string.
    const text = await change('people', person.id, { tagsIds: `${c}, ${a}` })
    expect(text?.['tagsIds']).toEqual([a, c])

    // Fields that aren't mentioned keep their links.
    const renamed = await change('people', person.id, { name: 'Grace H.' })
    expect(renamed?.['tagsIds']).toEqual([a, c])

    const cleared = await change('people', person.id, { tagsIds: '' })
    expect(cleared?.['tagsIds']).toEqual([])
    expect(cleared?.['tags']).toEqual([])

    expect(await timeline('people', person.id)).toEqual(
      expect.arrayContaining([
        'added Tags: Beta, Gamma',
        'removed Tags: Alpha',
        'added Tags: Alpha',
        'removed Tags: Gamma',
        'changed Name to Grace H.',
        'removed Tags: Alpha, Gamma',
      ]),
    )
  })

  test('the inverse field writes the same links', async () => {
    const tag = await named('tags', 'Inverse')
    const person = await named('people', 'Hedy')
    const other = await named('people', 'Joan')

    const changed = await change('tags', tag, { peopleIds: [person, other] })

    expect(changed?.['people']).toEqual([
      { id: person, name: 'Hedy' },
      { id: other, name: 'Joan' },
    ])

    expect((await get('people', person))['tagsIds']).toEqual([tag])

    await change('people', person, { tagsIds: [] })
    expect((await get('tags', tag))['peopleIds']).toEqual([other])
  })

  test('a relation to the same object keeps its direction', async () => {
    const mentor = await named('people', 'Katherine')
    const student = await make('people', { name: 'Mary', mentorsIds: [mentor] })

    expect(student['mentors']).toEqual([{ id: mentor, name: 'Katherine' }])
    expect((await get('people', mentor))['mentorsIds']).toEqual([])

    expect(
      await names({
        objectKey: 'people',
        filters: [[{ field: 'mentors', op: 'anyOf', value: [mentor] }]],
      }),
    ).toEqual(['Mary'])
  })

  test('ids that name nothing are refused, and nothing of the change is kept', async () => {
    const tag = await named('tags', 'Kept')
    const person = await make('people', { name: 'Radia', tagsIds: [tag] })
    const nothing = '99999999-9999-4999-8999-999999999999'

    const refused = await failure(
      service.updateRecord('people', person.id, { name: 'Renamed', tagsIds: [nothing] }, actor),
    )

    expect(refused).toBeInstanceOf(Invalid)
    expect(refused.message).toContain('tagsIds')

    const after = await get('people', person.id)
    expect(after['name']).toBe('Radia')
    expect(after['tagsIds']).toEqual([tag])

    const malformed = await failure(
      service.createRecord('people', { name: 'Nobody', tagsIds: ['not-an-id'] }, actor),
    )

    expect(malformed).toBeInstanceOf(Invalid)
    expect(await names({ objectKey: 'people', q: 'Nobody' })).toEqual([])
  })

  test('a record brings back at most 100, says how many there are, and refuses to replace a set it did not show in full', async () => {
    const tag = await named('tags', 'Crowded')
    const people: string[] = []

    for (let i = 0; i < 101; i++) {
      people.push((await run(records.createRecord('people', { name: `Crowd ${i}` }, 'test'))).id)
    }

    await change('tags', tag, { peopleIds: { add: people.slice(0, 100) } })
    await change('tags', tag, { peopleIds: { add: people.slice(100) } })

    const read = await get('tags', tag)
    expect(read['peopleCount']).toBe(101)
    expect(read['peopleIds']).toHaveLength(100)

    const refused = await failure(
      service.updateRecord('tags', tag, { peopleIds: people.slice(0, 2) }, actor),
    )

    expect(refused).toBeInstanceOf(Invalid)
    expect(refused.message).toContain('peopleIds')

    // The one a read does not show is held all the same, and a picker is told so.
    const [first = '', last = ''] = [people[0], people[100]]
    const stranger = await named('people', 'Not in the crowd')
    expect(read['peopleIds']).not.toContain(last)

    expect(
      (await run(records.linkedAmong('tags', tag, 'people', [last, stranger, first]))).toSorted(),
    ).toEqual([first, last].toSorted())

    expect(await run(records.linkedAmong('tags', tag, 'people', [stranger]))).toEqual([])
    expect(await run(records.linkedAmong('people', last, 'tags', [tag]))).toEqual([tag])
    expect(await run(records.linkedAmong('tags', tag, 'name', [last]))).toEqual([])

    await change('tags', tag, { peopleIds: { remove: people.slice(0, 100) } })
    expect((await get('tags', tag))['peopleIds']).toEqual([people[100]])

    // More than one write takes, as a list and as a change: refused by saying which field and how many.
    const crowd = Array.from({ length: 1001 }, () => crypto.randomUUID())

    for (const sent of [crowd, { add: crowd }]) {
      const tooMany = await failure(service.updateRecord('tags', tag, { peopleIds: sent }, actor))

      expect(tooMany).toBeInstanceOf(Invalid)
      expect(tooMany.message).toStartWith('peopleIds: ')
      expect(tooMany.message).toContain('1,001 records')
      expect(tooMany.message).toContain('at most 1,000')
      expect(tooMany.message).not.toContain('Unrecognized key')
    }
  })

  test('a record is never linked to itself', async () => {
    const person = await named('people', 'Narcissus')
    const other = await named('people', 'Echo')

    for (const sent of [{ add: [other, person] }, [person], person]) {
      const refused = await failure(
        service.updateRecord('people', person, { mentorsIds: sent }, actor),
      )

      expect(refused).toBeInstanceOf(Invalid)
      expect(refused.message).toStartWith("mentorsIds: a person can't be linked to itself")
    }

    // Nothing of a refused change is kept, and taking its own id away is not linking it.
    expect((await get('people', person))['mentorsIds']).toEqual([])
    const fine = await change('people', person, { mentorsIds: { add: [other], remove: [person] } })
    expect(fine?.['mentorsIds']).toEqual([other])

    // A tag that happens to share nothing with the person: only a relation to its own object can name itself.
    const tag = await named('tags', 'Not itself')
    expect((await change('people', person, { tagsIds: [tag] }))?.['tagsIds']).toEqual([tag])
  })
})

describe('lists, filters and search', () => {
  test('lists bring titles, boards only the fields they ask for', async () => {
    const tag = await named('tags', 'Listed')
    const team = await named('teams', 'Support')
    const person = await make('people', { name: 'Listed Lin', tagsIds: [tag], teamsIds: [team] })

    const [row] = await run(
      records.listRecords({ objectKey: 'people', q: 'Listed Lin', relations: 'titles' }),
    )

    expect(row?.id).toBe(person.id)
    expect(row?.['tags']).toEqual([{ id: tag, name: 'Listed' }])
    expect(row?.['teams']).toEqual([{ id: team, name: 'Support' }])

    const [card] = await run(
      records.listRecords({
        objectKey: 'people',
        q: 'Listed Lin',
        relations: 'titles',
        fields: ['name', 'teams'],
      }),
    )

    expect(card?.['teams']).toEqual([{ id: team, name: 'Support' }])
    expect(card?.['tags']).toBeUndefined()

    const [bare] = await run(
      records.listRecords({ objectKey: 'people', q: 'Listed Lin', relations: 'none' }),
    )

    expect(bare?.['tags']).toBeUndefined()
  })

  test('a page of records that each hold more than is shown reads their links twice, not once for each row', async () => {
    // Linked in this order, which is not the order of their names.
    const crowd = [
      await named('people', 'Paged Cal'),
      await named('people', 'Paged Ann'),
      await named('people', 'Paged Bea'),
    ]

    const side = linkSide(spoolConfig(), 'tags', 'people')

    if (!side) {
      throw new Error('The fixture has no tags.people')
    }

    const started = Date.now()

    for (let i = 0; i < 50; i++) {
      const tag = await named('tags', `Paged tag ${String(i).padStart(2, '0')}`)

      // A moment apart, so which were linked first is not a matter of the clock.
      for (const [at, person] of crowd.entries()) {
        await db.insert(side.link.table, {
          sourceId: person,
          targetId: tag,
          createdAt: new Date(started + at * 1000),
        })
      }
    }

    const page = async (limit: number) => {
      reads.length = 0

      const rows = await run(
        records.listRecords({
          objectKey: 'tags',
          q: 'Paged tag',
          relations: 'titles',
          links: 2,
          limit,
        }),
      )

      return { rows, links: reads.filter((table) => table === side.link.table.name).length }
    }

    const full = await page(50)
    expect(full.rows).toHaveLength(50)

    for (const row of full.rows) {
      // The two linked first, in the order of their names, and how many there are.
      expect(row['peopleIds']).toEqual([crowd[1], crowd[0]])
      expect(row['peopleCount']).toBe(3)
    }

    // How many each row has, then the first of each row's: two reads of the links, for 50 rows as for 5.
    expect(full.links).toBe(2)
    expect((await page(5)).links).toBe(2)
  })

  test('has any of, has all of, has none of, is empty, is not empty', async () => {
    const [red, blue] = [await named('tags', 'Flt Red'), await named('tags', 'Flt Blue')]
    const acme = await make('companies', { name: 'Flt Acme', tagsIds: [red] })

    await make('people', { name: 'Flt both', tagsIds: [red, blue], companyId: acme.id })
    await make('people', { name: 'Flt red', tagsIds: [red] })
    await make('people', { name: 'Flt blue', tagsIds: [blue] })
    await make('people', { name: 'Flt none' })

    const list = (field: string, op: string, value?: string[]) =>
      names({
        objectKey: 'people',
        q: 'Flt',
        filters: [[{ field, op, ...(value ? { value } : {}) }]] as records.ListQuery['filters'],
      })

    expect(await list('tags', 'anyOf', [red, blue])).toEqual(['Flt blue', 'Flt both', 'Flt red'])
    expect(await list('tags', 'allOf', [red, blue])).toEqual(['Flt both'])
    expect(await list('tags', 'noneOf', [red])).toEqual(['Flt blue', 'Flt none'])
    expect(await list('tags', 'empty')).toEqual(['Flt none'])
    expect(await list('tags', 'notEmpty')).toEqual(['Flt blue', 'Flt both', 'Flt red'])
    // Through the person's company, and with no company at all.
    expect(await list('company.tags', 'anyOf', [red])).toEqual(['Flt both'])
    expect(await list('company.tags', 'noneOf', [red])).toEqual(['Flt blue', 'Flt none', 'Flt red'])

    expect(
      await run(
        records.countMatching({
          objectKey: 'people',
          q: 'Flt',
          filters: [[{ field: 'tags', op: 'anyOf', value: [red] }]],
        }),
      ),
    ).toBe(2)

    // From the inverse side, and inside "has".
    expect(
      await names({
        objectKey: 'tags',
        filters: [
          [{ field: 'people', op: 'empty' }],
          [{ field: 'name', op: 'is', value: 'Flt Red' }],
        ],
        q: 'Flt',
      }),
    ).toEqual(['Flt Red'])

    expect(
      await names({
        objectKey: 'companies',
        filters: [
          [
            {
              field: '~people.company',
              op: 'has',
              where: [{ field: 'tags', op: 'allOf', value: [red, blue] }],
            },
          ],
        ],
      }),
    ).toEqual(['Flt Acme'])
  })

  test('a relations field is not sorted by, nor matched exactly', async () => {
    const tag = await named('tags', 'Sorted')
    await make('people', { name: 'Sorted Sam', tagsIds: [tag] })

    const rows = await run(
      records.listRecords({
        objectKey: 'people',
        q: 'Sorted Sam',
        sort: { field: 'tags', dir: 'asc' },
      }),
    )

    expect(rows).toHaveLength(1)

    const refused = await failure(
      records.listRecords({ objectKey: 'people', where: { tags: tag } }),
    )

    expect(refused).toBeInstanceOf(Invalid)
    expect(refused.message).toContain('filters')
  })

  test('search and the picker go on working beside them', async () => {
    const tag = await named('tags', 'Searchable Tag')
    const person = await make('people', { name: 'Searchable Sal', tagsIds: [tag] })

    expect((await run(records.searchTitles('tags', 'searchable'))).options).toEqual([
      { id: tag, title: 'Searchable Tag' },
    ])

    const index = await run(quickIndex())
    expect(index.objects['people']?.rows.map((r) => r[0])).toContain(person.id)

    const hits = await run(deepSearch('Searchable Sal'))
    expect(hits.map((h) => h.id)).toContain(person.id)

    // Linking a record is a change to it: the index picks it up.
    const before = new Date()
    await new Promise((resolve) => setTimeout(resolve, 5))
    await change('people', person.id, { tagsIds: [] })
    const fresh = await run(quickIndex(before))
    expect(fresh.objects['people']?.rows.map((r) => r[0])).toEqual([person.id])
  })
})

describe('the rest of a list page', () => {
  test('footer counts, typed suggestions and reports work on an object with relations fields', async () => {
    const tag = await named('tags', 'Rest Tag')
    await make('people', { name: 'Rest Rae', tagsIds: [tag] })
    await make('people', { name: 'Rest Roy' })

    // An empty list is empty, not filled.
    expect(
      await run(
        calculate('people', { q: 'Rest' }, { tags: 'filled', teams: 'empty', name: 'filled' }),
      ),
    ).toEqual({ tags: 1, teams: 2, name: 2 })

    // A calculation reads the links of the fields it is over, and of no other.
    const linksRead = async (calculations: Parameters<typeof calculate>[2]) => {
      reads.length = 0
      await run(calculate('people', { q: 'Rest' }, calculations))
      return [...new Set(reads.filter((table) => table.startsWith('people_')))]
    }

    expect(await linksRead({ name: 'filled', createdAt: 'filled' })).toEqual([])
    expect(await linksRead({ tags: 'filled' })).toEqual(['people_tags'])

    // Whether a row holds anything is all a count of filled or empty asks: one link of each is read.
    groupLimits.length = 0
    await run(calculate('people', { q: 'Rest' }, { tags: 'filled', teams: 'empty' }))
    expect(groupLimits).toEqual([1])

    expect(await run(calculate('people', { q: 'Rest' }, { nextTaskDue: 'empty' }))).toEqual({
      nextTaskDue: 2,
    })

    // Nothing to offer here; what matters is that it reads only fields that have a column.
    expect(await run(suggestValues('people', 'Rest'))).toBeArray()

    const reports = await run(buildReports())
    expect(reports.breakdowns.map((b) => `${b.objectKey}.${b.field}`)).toEqual(['people.status'])

    expect(reports.created.map((c) => c.objectKey)).toEqual([
      'companies',
      'people',
      'tags',
      'teams',
    ])
  })
})

describe('a record page', () => {
  test('lists the records that hold it in a relations field with no inverse here', async () => {
    const team = await named('teams', 'Page Team')
    const tag = await named('tags', 'Page Tag')
    const member = await make('people', { name: 'Page Pat', teamsIds: [team], tagsIds: [tag] })

    const onTeam = await run(records.relatedRecords('teams', team))

    expect(onTeam.map((g) => [g.objectKey, g.field, g.rows.map((r) => r.id)])).toEqual([
      ['people', 'teams', [member.id]],
    ])

    // A tag shows its people in its own `people` field, so only the companies' side is listed here.
    expect(
      (await run(records.relatedRecords('tags', tag))).map((g) => [g.objectKey, g.field, g.rows]),
    ).toEqual([['companies', 'tags', []]])
  })
})

describe('CSV', () => {
  test('export writes the titles in one cell, and import finds them again', async () => {
    const [x, y] = [await named('tags', 'Csv Xylo'), await named('tags', 'Csv Yarn')]
    const team = await named('teams', 'Csv Team')
    await make('people', { name: 'Csv Cy', tagsIds: [y, x], teamsIds: [team] })
    await make('people', { name: 'Csv Dee' })

    const csv = await run(exportCsv('people', { q: 'Csv', sort: [{ field: 'name', dir: 'asc' }] }))
    const table = parseCsv(csv)
    const header = table[0] ?? []
    const cell = (row: number, key: string) => table[row]?.[header.indexOf(key)]

    expect(cell(1, 'name')).toBe('Csv Cy')
    expect(cell(1, 'tags')).toBe('Csv Xylo; Csv Yarn')
    expect(cell(1, 'teams')).toBe('Csv Team')
    expect(cell(2, 'tags')).toBe('')

    // Back in under other names: what the import dialog does with the file.
    const people = toPublicConfig(spoolConfig()).objects['people']!

    const renamed = table.map((row, i) =>
      i === 0 ? row : row.map((c) => c.replace('Csv C', 'Csv2 C')),
    )

    const asked = relationCells(people, renamed)
    expect(asked['tags']).toEqual(['Csv Xylo', 'Csv Yarn'])

    const known = Object.fromEntries(
      await Promise.all(
        Object.entries(asked).map(
          async ([objectKey, values]) =>
            [objectKey, await run(records.matchTitles(objectKey, values))] as const,
        ),
      ),
    )

    const { rows } = mapCsv(people, known, renamed)
    const result = await run(service.importRecords('people', rows.slice(0, 1), actor))
    expect(result).toEqual({ created: 1, failed: 0, errors: [] })

    const [imported] = await run(records.listRecords({ objectKey: 'people', q: 'Csv2 Cy' }))
    expect(imported?.['tagsIds']).toEqual([x, y])
    expect(imported?.['teamsIds']).toEqual([team])
  })

  test('a record with more related records than a page shows exports and imports again whole', async () => {
    const tags: string[] = []

    for (let i = 0; i < 130; i++) {
      tags.push((await run(records.createRecord('tags', { name: `Trip ${i}` }, 'test'))).id)
    }

    const person = await make('people', { name: 'Trip Tess', tagsIds: tags })
    expect(person['tagsCount']).toBe(130)

    const table = parseCsv(await run(exportCsv('people', { q: 'Trip Tess' })))
    const people = toPublicConfig(spoolConfig()).objects['people']

    if (!people) {
      throw new Error('The fixture has no people')
    }

    const renamed = table.map((row, i) =>
      i === 0 ? row : row.map((c) => c.replace('Tess', 'Two')),
    )

    const asked = relationCells(people, renamed)
    expect(asked['tags']).toHaveLength(130)

    const known = { tags: await run(records.matchTitles('tags', asked['tags'] ?? [])) }
    const { rows } = mapCsv(people, known, renamed)

    expect(await run(service.importRecords('people', rows, actor))).toEqual({
      created: 1,
      failed: 0,
      errors: [],
    })

    const [imported] = await run(
      records.listRecords({ objectKey: 'people', q: 'Trip Two', links: 1000 }),
    )

    expect(imported?.['tagsCount']).toBe(130)
    expect(imported?.['tagsIds']).toEqual(expect.arrayContaining(tags))
    expect(imported?.['tagsIds']).toHaveLength(tags.length)
  })
})

describe('the tool API', () => {
  const data = async (name: string, body: Record<string, unknown>) => {
    const result = await run(runTool(name, body as Parameters<typeof runTool>[1]))

    if (!result.ok) {
      throw new Error(result.error)
    }

    return result.data as Record<string, any>
  }

  test('describes the field, writes <field>Ids, reads and searches', async () => {
    const tag = await named('tags', 'Tool Tag')
    const other = await named('tags', 'Tool Other')

    const described = await data('describe', { objectKey: 'people' })

    expect(described['people'].fields.tags).toEqual({
      type: 'relations',
      required: false,
      to: 'tags',
      writeAs: 'tagsIds',
    })

    const created = await data('create', {
      objectKey: 'people',
      values: { name: 'Tool Tess', tagsIds: [tag] },
    })

    expect(created['tagsIds']).toEqual([tag])

    const updated = await data('update', {
      objectKey: 'people',
      id: created['id'],
      values: { tagsIds: { add: [other] } },
    })

    expect(updated['tags']).toEqual([
      { id: other, name: 'Tool Other' },
      { id: tag, name: 'Tool Tag' },
    ])

    const got = await data('get', { objectKey: 'people', id: created['id'] })
    expect(got['record'].tagsIds).toEqual([other, tag])

    const found = (await data('search', {
      objectKey: 'people',
      filters: [{ field: 'tags', op: 'allOf', value: [tag, other] }],
    })) as unknown as Record<string, unknown>[]

    expect(found.map((r) => r['name'])).toEqual(['Tool Tess'])
    expect(await timeline('people', created['id'])).toContain('added Tags: Tool Other')

    const refused = await run(
      runTool('search', {
        objectKey: 'people',
        filters: [{ field: 'tags', op: 'contains', value: 'x' }],
      }),
    )

    expect(refused.ok).toBe(false)
  })
})

describe('deleting', () => {
  test('a deleted record leaves no links behind, on either side', async () => {
    const [keep, gone] = [await named('tags', 'Del Keep'), await named('tags', 'Del Gone')]
    const person = await make('people', { name: 'Del Dan', tagsIds: [keep, gone] })
    const other = await make('people', { name: 'Del Eve', tagsIds: [keep] })

    expect(await run(service.deleteRecord('tags', gone, actor))).toBe(true)
    expect((await get('people', person.id))['tagsIds']).toEqual([keep])

    expect(await run(service.deleteRecord('people', person.id, actor))).toBe(true)
    const tag = await get('tags', keep)
    expect(tag['peopleIds']).toEqual([other.id])
    expect(tag['peopleCount']).toBe(1)

    expect(
      await names({
        objectKey: 'tags',
        q: 'Del',
        filters: [[{ field: 'people', op: 'anyOf', value: [person.id] }]],
      }),
    ).toEqual([])
  })
})

describe('what a write to links holds', () => {
  // Two changes that hold the same records in different orders can each wait for the other
  // for ever. These say the order; "two changes at once" below runs them against each other.
  const written = async (work: () => Promise<unknown>) => {
    writes.length = 0
    await work()
    // Change signals are written once the change is kept, outside what it holds (signals.ts).
    return writes.filter((write) => !/ (activities|record_folders|change_signals)$/.test(write))
  }

  test('a new record holds the records it names, table by table, before it is made', async () => {
    const [tag, other] = [await named('tags', 'Held tag'), await named('tags', 'Held other')]
    const team = await named('teams', 'Held team')
    const mentor = await named('people', 'Held mentor')

    expect(
      await written(() =>
        make('people', {
          name: 'Held new',
          teamsIds: [team],
          tagsIds: [tag, other],
          mentorsIds: [mentor],
        }),
      ),
    ).toEqual([
      'hold people',
      'hold tags',
      'hold teams',
      'insert people',
      'insert people_tags',
      'insert people_tags',
      'insert people_teams',
      'insert people_mentors',
    ])
  })

  test('a set that replaces holds the links of every field it replaces, in one order, before it writes any', async () => {
    const [tag, other] = [await named('tags', 'Held set'), await named('tags', 'Held set other')]

    const person = await make('people', {
      name: 'Held replacing',
      tagsIds: [tag],
      interestsIds: [tag],
    })

    // The person's fields are tags then interests; the links tables are held by name.
    expect(
      await written(() => change('people', person.id, { tagsIds: [other], interestsIds: [] })),
    ).toEqual([
      'hold people',
      'hold tags',
      'hold people',
      'hold people_interests',
      'hold people_tags',
      'remove people_tags',
      'insert people_tags',
      'remove people_interests',
    ])

    await change('people', person.id, { tagsIds: [tag], interestsIds: [tag] })

    // A tag has the two fields the other way round, and holds the same tables the same way round.
    expect(await written(() => change('tags', tag, { interestedIds: [], peopleIds: [] }))).toEqual([
      'hold tags',
      'hold tags',
      'hold people_interests',
      'hold people_tags',
      'remove people_interests',
      'remove people_tags',
    ])

    await change('people', person.id, { tagsIds: { add: [tag] } })

    // Records that are added or taken away by name are held themselves: their links need no hold.
    expect(
      await written(() =>
        change('people', person.id, { tagsIds: { add: [other], remove: [tag] } }),
      ),
    ).toEqual([
      'hold people',
      'hold tags',
      'hold people',
      'remove people_tags',
      'insert people_tags',
    ])
  })

  test('a deleted record is held before its links, and all its links before any is removed', async () => {
    const tag = await named('tags', 'Held to delete')
    const person = await make('people', { name: 'Held gone', tagsIds: [tag] })

    expect(await written(() => run(service.deleteRecord('people', person.id, actor)))).toEqual([
      'hold people',
      'hold people_interests',
      'hold people_mentors',
      'hold people_tags',
      'hold people_teams',
      'remove people_tags',
      'remove people_teams',
      'remove people_mentors',
      'remove people_interests',
      'remove people',
    ])

    // A tag is an end of three links tables: the companies', and the people's two.
    expect(await written(() => run(service.deleteRecord('tags', tag, actor)))).toEqual([
      'hold tags',
      'hold companies_tags',
      'hold people_interests',
      'hold people_tags',
      'remove companies_tags',
      'remove people_tags',
      'remove people_interests',
      'remove tags',
    ])
  })
})

describe('two changes at once', () => {
  // On a store with one connection (PGlite) the two take turns; on Postgres they really meet.
  test('linking the same pair from both sides at once keeps one link, and neither change fails', async () => {
    for (let round = 0; round < 8; round++) {
      const tag = await named('tags', `Both sides ${round}`)
      const person = await named('people', `Met ${round}`)

      const [mine, theirs] = await Promise.all([
        change('people', person, { tagsIds: { add: [tag] } }),
        change('tags', tag, { peopleIds: { add: [person] } }),
      ])

      expect(mine?.id).toBe(person)
      expect(theirs?.id).toBe(tag)
      expect((await get('people', person))['tagsIds']).toEqual([tag])
      expect((await get('tags', tag))['peopleCount']).toBe(1)

      // One of them linked the two, and the timeline says so once.
      const lines = [...(await timeline('people', person)), ...(await timeline('tags', tag))]
      expect(lines.filter((line) => line.startsWith('added '))).toHaveLength(1)
    }
  })

  test('a record deleted while its link is let go from the other side: both happen, and neither waits for the other for ever', async () => {
    for (let round = 0; round < 8; round++) {
      const tag = await named('tags', `Let go ${round}`)
      const person = await make('people', { name: `Deleted ${round}`, tagsIds: [tag] })

      const [deleted, changed] = await Promise.all([
        run(service.deleteRecord('people', person.id, actor)),
        change('tags', tag, { peopleIds: { remove: [person.id] } }),
      ])

      expect(deleted).toBe(true)
      expect(changed?.id).toBe(tag)
      expect(await run(records.getRecord('people', person.id))).toBeNull()
      expect((await get('tags', tag))['peopleCount']).toBe(0)
    }
  })

  test('two records that hold each other, deleted at once, are both deleted', async () => {
    for (let round = 0; round < 8; round++) {
      const one = await named('people', `Mutual one ${round}`)
      const two = await make('people', { name: `Mutual two ${round}`, mentorsIds: [one] })
      await change('people', one, { mentorsIds: [two.id] })

      const deleted = await Promise.all([
        run(service.deleteRecord('people', one, actor)),
        run(service.deleteRecord('people', two.id, actor)),
      ])

      expect(deleted).toEqual([true, true])
      expect(await names({ objectKey: 'people', q: `Mutual` })).toEqual([])
    }
  })

  test('a record created with links while another change holds the same records: both are kept', async () => {
    const tags: string[] = []

    for (let i = 0; i < 40; i++) {
      tags.push(await named('tags', `Shared ${i}`))
    }

    // The new record names them from the last to the first, the other change holds them from the first.
    const backwards = tags.toSorted().toReversed()

    for (let round = 0; round < 6; round++) {
      const other = await named('people', `Holder ${round}`)

      const [made, held] = await Promise.all([
        make('people', { name: `Made ${round}`, tagsIds: backwards }),
        change('people', other, { tagsIds: { add: tags } }),
      ])

      expect(made['tagsCount']).toBe(tags.length)
      expect(held?.['tagsCount']).toBe(tags.length)
    }
  })

  /**
   * A change as `service.updateRecord` makes it, without the reads around it: two of them,
   * or one and a delete (which has no reads), are then still taking what they hold when
   * they meet.
   */
  const bare = (objectKey: string, id: string, values: Record<string, unknown>) =>
    run(
      Store.use((store) =>
        store.transaction(
          Effect.gen(function* () {
            yield* records.holdRecord(objectKey, id, values)
            return yield* records.changeRecord(objectKey, id, values)
          }),
        ),
      ),
    )

  // People and tags are joined twice (tags and interests), and the two objects have the two
  // fields in opposite orders. A change that went field by field would take the two links
  // tables one way round from a person and the other way round from a tag.
  test('a pair joined by two fields, with both emptied from both sides at once: both changes are kept', async () => {
    for (let round = 0; round < 12; round++) {
      const tag = await named('tags', `Twice joined ${round}`)

      const person = await make('people', {
        name: `Joined twice ${round}`,
        tagsIds: [tag],
        interestsIds: [tag],
      })

      const [mine, theirs] = await Promise.all([
        bare('people', person.id, { tagsIds: [], interestsIds: [] }),
        bare('tags', tag, { interestedIds: [], peopleIds: [] }),
      ])

      expect(mine?.record.id).toBe(person.id)
      expect(theirs?.record.id).toBe(tag)

      const after = await get('people', person.id)
      expect([after['tagsCount'], after['interestsCount']]).toEqual([0, 0])
    }
  })

  test('a record with thousands of links deleted while links of it are emptied from their other ends: all of it happens', async () => {
    const mentors = linkSide(spoolConfig(), 'people', 'mentors')
    const people = objectTables(spoolConfig())['people']

    if (!mentors || !people) {
      throw new Error('The fixture has no people.mentors')
    }

    const several = <A>(work: Effect.Effect<A, unknown, Store>) =>
      run(Store.use((store) => store.transaction(work)))

    // People to be mentored: whoever mentors them all has many links to hold.
    const crowd = await several(
      Effect.forEach(
        Array.from({ length: 3000 }, (_, i) => `Mentored ${i}`),
        (name) =>
          Effect.map(
            Store.use((s) => s.insert(people, { name })),
            (made) => made.id,
          ),
      ),
    )

    for (let round = 0; round < 3; round++) {
      const busy = (await db.insert(people, { name: `Busy mentor ${round}` })).id
      const other = (await db.insert(people, { name: `Mentored back ${round}` })).id
      const tag = await named('tags', `Emptied ${round}`)

      // The two people mentor each other. The link one way is written first and has the last
      // id; the link back is written last and has the first id. As they lie in the table and
      // by id, the two come opposite ways round, with the crowd's between them. Written in one
      // transaction, and so on one connection, they lie in the table in this order.
      await several(
        Effect.forEach(
          [
            { id: `ffffffff-ffff-4fff-8fff-00000000000${round}`, sourceId: other, targetId: busy },
            ...crowd.map((id) => ({ sourceId: id, targetId: busy })),
            { id: `00000000-0000-4000-8000-00000000000${round}`, sourceId: busy, targetId: other },
          ],
          (link) => Store.use((s) => s.insert(mentors.link.table, link)),
          { discard: true },
        ),
      )

      await change('people', busy, { tagsIds: [tag], interestsIds: [tag] })

      // The delete holds all its links before it removes any: the links tables by name, as a
      // change does, and a table's rows by id. Removing them as it came to them, it would be
      // on its way through the crowd's, with one link of each pair, when the change from the
      // other end of that pair took the second and asked for the first.
      const [, mentored, tagged] = await Promise.all([
        run(records.deleteRecord('people', busy)),
        bare('people', other, { mentorsIds: [], menteesIds: [] }),
        bare('tags', tag, { interestedIds: [], peopleIds: [] }),
      ])

      expect(mentored?.record.id).toBe(other)
      expect(tagged?.record.id).toBe(tag)
      expect(await run(records.getRecord('people', busy))).toBeNull()

      const [person, emptied] = [await get('people', other), await get('tags', tag)]
      expect([person['mentorsCount'], person['menteesCount']]).toEqual([0, 0])
      expect([emptied['peopleCount'], emptied['interestedCount']]).toEqual([0, 0])
    }
    // Thousands of rows are written first, one statement each.
  }, 120_000)

  test('linking the same pair twice from one side, and a record to itself from both of its fields', async () => {
    const tag = await named('tags', 'Twice')
    const person = await named('people', 'Twice over')
    const other = await named('people', 'Mentor at once')

    await Promise.all([
      change('people', person, { tagsIds: { add: [tag] } }),
      change('people', person, { tagsIds: [tag] }),
      change('people', person, { mentorsIds: { add: [other] } }),
      change('people', other, { mentorsIds: { add: [person] } }),
    ])

    expect((await get('people', person))['tagsIds']).toEqual([tag])
    expect((await get('people', person))['mentorsIds']).toEqual([other])
    expect((await get('people', other))['mentorsIds']).toEqual([person])
  })
})
