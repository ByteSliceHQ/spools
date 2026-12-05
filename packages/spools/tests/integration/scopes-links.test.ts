import { afterAll, beforeAll, expect, test } from 'bun:test'

import type { Transaction } from '@electric-sql/pglite'
import { Effect, Exit, Layer } from 'effect'

import { toolsHandlers } from '../../src/api/tools'
import { spoolConfigSchema } from '../../src/core/config-schema'
import type { Filters } from '../../src/core/filters'
import * as records from '../../src/server/records'
import type { AppServices } from '../../src/server/runtime/app'
import { DatabaseError } from '../../src/server/runtime/errors'
import { GRANT_HEADER, grantFor, withGrant } from '../../src/server/scopes'
import * as search from '../../src/server/search'
import * as service from '../../src/server/service'
import { spoolConfig, objectTable, spool } from '../../src/server/spool'
import { inHoldOrder } from '../../src/server/store/hold'
import { type LinkTable, linkSide, linkTables } from '../../src/server/store/objects'
import { asc, desc, eq, oneOf, or } from '../../src/server/store/query'
import { placeholders } from '../../src/server/store/sql'
import { type DriverRow, sqlBackend } from '../../src/server/store/sql-store'
import { callbackTransaction, makeStore, Store } from '../../src/server/store/store'
import { Activity } from '../../src/server/store/tables'
import * as views from '../../src/server/views'
import * as workspace from '../../src/server/workspace'
import { run } from '../../src/testing/run'
import fixture from '../fixtures/scoped.config.json' with { type: 'json' }
import {
  as,
  column,
  database,
  ids,
  installWorld,
  MANY_CONNECTIONS,
  northIn,
  people,
  scopedWorld,
  southIn,
  STORE,
  sys,
  TOOL_TOKEN,
  unattended,
  type Who,
} from './scopes-world'

// Many-to-many relations under record scopes. A link is a row of a links table
// and has no scope of its own: it belongs to the scope of each scoped record it
// joins. These tests hold the guard to that for every way a link is read,
// written, moved and removed.
//
//   contacts.tags      a scoped object's records, linked to a shared object's (tags.contacts is its inverse)
//   contacts.partners  two scoped objects (companies.partnerContacts is its inverse)
//   kits.stockists     a shared object's records, linked to a scoped object's, with no inverse
//   products.labels    two shared objects
//
// One link crosses on purpose, as one made before scopes were turned on
// could: the North contact "Alder Linker" has the South company "Birch
// Partner" among its partners.

// Tidied before the world is put away: hooks run in the order they are registered (see below).
const tidy: (() => Promise<void>)[] = []

afterAll(async () => {
  for (const step of tidy) {
    await step()
  }
})

scopedWorld()

const { nora, sam, bo, hana } = people

const own = {
  north: { contact: '', second: '', company: '' },
  south: { contact: '', company: '' },
  gold: '',
  silver: '',
  kit: '',
}

const made: { objectKey: string; id: string }[] = []

const make = async (objectKey: string, values: Record<string, unknown>) => {
  const { id } = await sys(records.createRecord(objectKey, values, 'seed'))
  made.push({ objectKey, id })
  return id
}

/** Runs a program as the Spool was before scopes were turned on. */
const beforeScopes = async <A>(work: () => Promise<A>): Promise<A> => {
  const config = spool().config
  const { scopes } = config
  config.scopes = undefined

  try {
    return await work()
  } finally {
    config.scopes = scopes
  }
}

const table = (objectKey: string, field: string): LinkTable => {
  const side = linkSide(spoolConfig(), objectKey, field)

  if (!side) {
    throw new Error(`${objectKey}.${field} is not a relations field`)
  }

  return side.link.table
}

/** Every link of a links table, as the server itself sees it. */
const linksOf = (objectKey: string, field: string) =>
  sys(Store.use((store) => store.find(table(objectKey, field))))

const pairs = async (objectKey: string, field: string) =>
  (await linksOf(objectKey, field)).map((l) => `${l.sourceId}>${l.targetId}`).toSorted()

/** A program for what it does, not what it answers. */
const quiet = <A, E>(program: Effect.Effect<A, E, AppServices>) => Effect.asVoid(program)

/** What a failed program failed with. */
const refusal = <A, E>(
  who: Who,
  program: Effect.Effect<A, E, AppServices>,
  wanted?: string | null,
) => as(who, Effect.flip(program), wanted)

type Linked = { id: string; name?: string }

const linkedOf = async (who: Who | 'sys', objectKey: string, id: string, field: string) => {
  const get = records.getRecord(objectKey, id)
  const record = who === 'sys' ? await sys(get) : await as(who, get, null)
  const held: Linked[] = JSON.parse(JSON.stringify(record?.[field] ?? []))

  return {
    names: held.map((r) => r.name ?? '').toSorted(),
    ids: record?.[`${field}Ids`],
    count: record?.[`${field}Count`],
  }
}

beforeAll(async () => {
  own.north.company = await make('companies', { name: 'Alder Partner', branch: 'north' })
  own.south.company = await make('companies', { name: 'Birch Partner', branch: 'south' })
  own.gold = await make('tags', { name: 'Gold' })
  own.silver = await make('tags', { name: 'Silver' })

  own.north.contact = await make('contacts', {
    name: 'Alder Linker',
    branch: 'north',
    tagsIds: [own.gold],
    partnersIds: [own.north.company],
  })

  own.north.second = await make('contacts', { name: 'Alder Second', branch: 'north' })

  own.south.contact = await make('contacts', {
    name: 'Birch Linker',
    branch: 'south',
    tagsIds: [own.gold, own.silver],
    partnersIds: [own.south.company],
  })

  own.kit = await make('kits', {
    name: 'Bundle',
    stockistsIds: [own.north.company, own.south.company],
  })

  await sys(records.updateRecord('products', ids.product, { labelsIds: [own.gold] }))

  // The link that crosses: a North contact with a South partner.
  await beforeScopes(() =>
    run(
      records.updateRecord('contacts', own.north.contact, {
        partnersIds: { add: [own.south.company], remove: [] },
      }),
    ),
  )
})

tidy.push(async () => {
  await sys(records.updateRecord('products', ids.product, { labelsIds: [] }))

  for (const { objectKey, id } of made.toReversed()) {
    await sys(records.deleteRecord(objectKey, id))
    await sys(Store.use((store) => store.remove(Activity, { where: { objectKey, recordId: id } })))
  }
})

test('the links are there, the crossing one included, as the server itself sees them', async () => {
  expect((await linkedOf('sys', 'contacts', own.north.contact, 'partners')).names).toEqual([
    'Alder Partner',
    'Birch Partner',
  ])

  expect((await linkedOf('sys', 'tags', own.gold, 'contacts')).names).toEqual([
    'Alder Linker',
    'Birch Linker',
  ])

  expect((await linkedOf('sys', 'kits', own.kit, 'stockists')).count).toBe(2)
})

test('a links table with a scoped record at either end is scoped, and one between shared objects is not', () => {
  const marked = Object.fromEntries(
    linkTables(spoolConfig()).map((link) => [link.table.name, link.table.scope?.kind]),
  )

  expect(marked).toEqual({
    contacts_tags: 'link',
    contacts_partners: 'link',
    kits_stockists: 'link',
    products_labels: undefined,
  })
})

test('without scopes in the config, no links table is marked: links are as they were', () => {
  const { scopes: _, ...rest } = fixture
  const config = spoolConfigSchema.parse(rest)

  expect(linkTables(config).map((link) => link.table.scope)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ])
})

// ── Reading ─────────────────────────────────────────────────────────────────

test('read: a record page shows only the linked records its reader reaches, with their count and ids', async () => {
  // From the scoped side: Nora reads her contact without its South partner.
  expect(await linkedOf('nora', 'contacts', own.north.contact, 'partners')).toEqual({
    names: ['Alder Partner'],
    ids: [own.north.company],
    count: 1,
  })

  expect(await linkedOf('hana', 'contacts', own.north.contact, 'partners')).toMatchObject({
    names: ['Alder Partner', 'Birch Partner'],
    count: 2,
  })

  // From the other end of the crossing link: Sam is not shown the North contact.
  expect(await linkedOf('sam', 'companies', own.south.company, 'partnerContacts')).toEqual({
    names: ['Birch Linker'],
    ids: [own.south.contact],
    count: 1,
  })

  // From a shared record: each person is given the contacts of their own scope.
  expect(await linkedOf('nora', 'tags', own.gold, 'contacts')).toEqual({
    names: ['Alder Linker'],
    ids: [own.north.contact],
    count: 1,
  })

  expect(await linkedOf('sam', 'tags', own.gold, 'contacts')).toMatchObject({
    names: ['Birch Linker'],
    count: 1,
  })

  expect(await linkedOf('bo', 'tags', own.gold, 'contacts')).toMatchObject({ count: 2 })

  expect(await linkedOf('otto', 'tags', own.gold, 'contacts')).toEqual({
    names: [],
    ids: [],
    count: 0,
  })

  // A shared object's field with no inverse.
  expect(await linkedOf('nora', 'kits', own.kit, 'stockists')).toEqual({
    names: ['Alder Partner'],
    ids: [own.north.company],
    count: 1,
  })

  // Two shared objects: everyone's.
  expect((await linkedOf('otto', 'products', ids.product, 'labels')).names).toEqual(['Gold'])
})

test('read: lists, linkedAmong and the links table itself say nothing of a record out of reach', async () => {
  for (const objectKey of ['tags', 'kits', 'contacts', 'companies']) {
    for (const relations of ['full', 'titles'] as const) {
      const rows = await as('nora', records.listRecords({ objectKey, relations, limit: 500 }))
      expect(southIn(rows)).toEqual([])
      expect(JSON.stringify(rows)).not.toContain(own.south.contact)
      expect(JSON.stringify(rows)).not.toContain(own.south.company)
    }
  }

  expect(northIn(await as('sam', records.listRecords({ objectKey: 'tags', limit: 500 })))).toEqual(
    [],
  )

  const both = [own.north.contact, own.south.contact]

  expect(await as('nora', records.linkedAmong('tags', own.gold, 'contacts', both))).toEqual([
    own.north.contact,
  ])

  expect(
    await as(
      'nora',
      records.linkedAmong('contacts', own.north.contact, 'partners', [
        own.north.company,
        own.south.company,
      ]),
    ),
  ).toEqual([own.north.company])

  expect(await as('otto', records.linkedAmong('tags', own.gold, 'contacts', both))).toEqual([])

  // Code that reaches the links table through the store.
  const reads = (who: Who, objectKey: string, field: string) =>
    as(
      who,
      Store.use((store) =>
        Effect.all({
          rows: store.find(table(objectKey, field)),
          count: store.count(table(objectKey, field)),
          byTarget: store.countValues(table(objectKey, field), 'targetId', { atLeast: 1 }),
        }),
      ),
      null,
    )

  const tags = await reads('nora', 'contacts', 'tags')
  expect(tags.rows.map((l) => l.sourceId)).toEqual([own.north.contact])
  expect(tags.count).toBe(1)
  expect(tags.byTarget).toEqual([{ value: own.gold, count: 1 }])

  const partners = await reads('nora', 'contacts', 'partners')
  expect(partners.rows.map((l) => l.targetId)).toEqual([own.north.company])

  expect((await reads('sam', 'contacts', 'partners')).rows.map((l) => l.sourceId)).toEqual([
    own.south.contact,
  ])

  expect((await reads('bo', 'contacts', 'partners')).count).toBe(3)
  expect((await reads('otto', 'kits', 'stockists')).count).toBe(0)
})

test('read: a filter through links can’t ask about a record out of reach, from either side', async () => {
  const names = async (who: Who, objectKey: string, filters: Filters) =>
    column(await as(who, records.listRecords({ objectKey, filters, limit: 500 }), null), 'name')

  const has = (field: string, op: 'anyOf' | 'allOf' | 'noneOf', value: string[]): Filters => [
    [{ field, op, value }],
  ]

  // Tags that hold the South contact: to Nora, none does.
  expect(await names('nora', 'tags', has('contacts', 'anyOf', [own.south.contact]))).toEqual([])

  expect(await names('sam', 'tags', has('contacts', 'anyOf', [own.south.contact]))).toEqual([
    'Gold',
    'Silver',
  ])

  // "Has none of" reads it as a tag that doesn't hold it.
  expect(await names('nora', 'tags', has('contacts', 'noneOf', [own.south.contact]))).toEqual([
    'Gold',
    'Silver',
  ])

  // Both of them: only someone who reaches both is told so.
  const all = has('contacts', 'allOf', [own.north.contact, own.south.contact])
  expect(await names('nora', 'tags', all)).toEqual([])
  expect(await names('bo', 'tags', all)).toEqual(['Gold'])

  // Silver is only on a South contact: to Nora it is empty.
  expect(await names('nora', 'tags', [[{ field: 'contacts', op: 'notEmpty' }]])).toEqual(['Gold'])
  expect(await names('nora', 'tags', [[{ field: 'contacts', op: 'empty' }]])).toEqual(['Silver'])

  // From the scoped side, across the crossing link.
  const crossing = has('partners', 'anyOf', [own.south.company])
  expect(await names('nora', 'contacts', crossing)).toEqual([])
  expect(await names('hana', 'contacts', crossing)).toEqual(['Alder Linker', 'Birch Linker'])

  expect(
    await as('nora', records.countMatching({ objectKey: 'contacts', filters: crossing })),
  ).toBe(0)

  // And through a relation to a record that holds links: a kit's stockists.
  expect(await names('nora', 'kits', has('stockists', 'anyOf', [own.south.company]))).toEqual([])

  expect(await names('nora', 'kits', has('stockists', 'anyOf', [own.north.company]))).toEqual([
    'Bundle',
  ])
})

test('read: footer counts, the CSV export, the search index and related records keep to the scope', async () => {
  const filled = (who: Who) =>
    as(who, views.calculate('tags', {}, { contacts: 'filled' }), null).then((c) => c['contacts'])

  // Gold and Silver both hold a contact for Sam; for Nora only Gold does.
  expect(await filled('sam')).toBe(2)
  expect(await filled('nora')).toBe(1)
  expect(await filled('otto')).toBe(0)

  for (const objectKey of ['tags', 'kits', 'contacts']) {
    const csv = await as('nora', workspace.exportCsv(objectKey, {}))
    expect(southIn(csv)).toEqual([])
  }

  expect(await as('nora', workspace.exportCsv('tags', {}))).toContain('Alder Linker')
  expect(southIn(await as('nora', search.quickIndex(undefined, nora.id)))).toEqual([])
  expect(northIn(await as('sam', search.quickIndex(undefined, sam.id)))).toEqual([])

  // The record page's "related" lists: kits that stock a company.
  const related = (who: Who, id: string) =>
    as(who, records.relatedRecords('companies', id), null).then((groups) =>
      groups.flatMap((group) => group.rows.map((row) => `${group.objectKey}:${String(row.name)}`)),
    )

  expect(await related('nora', own.north.company)).toEqual(['kits:Bundle'])
  expect(await related('nora', own.south.company)).toEqual([])
})

test('read: the first links of each record are the first its reader reaches, and the count is of those, though another scope’s were linked first', async () => {
  // A tag linked to the South contact first, then to two North ones. A read brings back the
  // first few links of each record (`perGroup`): cut before the scope was looked at, Nora's
  // one would be the South contact's, which she is then not shown, with a count of three.
  const zinc = await make('tags', { name: 'Zinc' })
  const links = table('contacts', 'tags')

  for (const contact of [own.south.contact, own.north.contact, own.north.second]) {
    await sys(records.updateRecord('tags', zinc, { contactsIds: { add: [contact] } }))
    await Bun.sleep(15)
  }

  const first = async (who: Who | 'sys') => {
    const list = records.listRecords({ objectKey: 'tags', q: 'Zinc', links: 1, limit: 5 })
    const [tag] = who === 'sys' ? await sys(list) : await as(who, list, null)
    return { ids: tag?.['contactsIds'], count: tag?.['contactsCount'] }
  }

  try {
    expect(await first('sys')).toEqual({ ids: [own.south.contact], count: 3 })
    expect(await first('nora')).toEqual({ ids: [own.north.contact], count: 2 })
    expect(await first('ned')).toEqual({ ids: [own.north.contact], count: 2 })
    expect(await first('sam')).toEqual({ ids: [own.south.contact], count: 1 })
    expect(await first('bo')).toEqual({ ids: [own.south.contact], count: 3 })
    expect(await first('otto')).toEqual({ ids: [], count: 0 })

    // The store itself, for code that reads a links table through it.
    const firstOfEach = (who: Who, limit: number) =>
      as(
        who,
        Store.use((store) =>
          store.find(links, {
            filter: oneOf('targetId', [zinc, own.gold]),
            order: [asc('createdAt'), asc('id')],
            perGroup: { by: 'targetId', limit },
          }),
        ),
        null,
      ).then((rows) => rows.map((row) => `${row.targetId}>${row.sourceId}`).toSorted())

    expect(await firstOfEach('nora', 1)).toEqual(
      [`${zinc}>${own.north.contact}`, `${own.gold}>${own.north.contact}`].toSorted(),
    )

    expect(await firstOfEach('nora', 5)).toEqual(
      [
        `${zinc}>${own.north.contact}`,
        `${zinc}>${own.north.second}`,
        `${own.gold}>${own.north.contact}`,
      ].toSorted(),
    )

    expect(await firstOfEach('sam', 1)).toEqual(
      [`${zinc}>${own.south.contact}`, `${own.gold}>${own.south.contact}`].toSorted(),
    )

    // And a scoped object's own table: the first contact of each status, by name from the end.
    // "Sofia Birch" is the first of hers for the server, and no South name is anyone's for Nora.
    const firstByStatus = { order: [desc('name')], perGroup: { by: 'status', limit: 1 } } as const
    const contacts = objectTable('contacts')
    const all = await sys(Store.use((store) => store.find(contacts, firstByStatus)))

    const hers = await as(
      'nora',
      Store.use((store) => store.find(contacts, firstByStatus)),
      null,
    )

    expect(all.map((row) => row['name'])).toContain('Sofia Birch')
    expect(hers.length).toBeGreaterThan(0)
    expect(hers.every((row) => row['branch'] === 'north')).toBe(true)
    expect(southIn(hers)).toEqual([])
  } finally {
    await sys(records.updateRecord('tags', zinc, { contactsIds: [] }))
  }
})

test('read: a shared record’s timeline counts the scoped records it gained and lost, and never names them', async () => {
  const lines = async (objectKey: string, id: string) =>
    (await sys(records.listActivities(objectKey, id))).map((a) => a.summary)

  await as(
    'nora',
    service.updateRecord('tags', own.silver, { contactsIds: { add: [own.north.second] } }, nora),
  )

  await as('nora', service.updateRecord('kits', own.kit, { makerId: own.north.company }, nora))

  try {
    // Everyone reads a tag's timeline, and a kit's: Sam among them.
    const seen = [
      ...(await as('sam', records.listActivities('tags', own.silver))),
      ...(await as('sam', records.listActivities('kits', own.kit))),
    ]

    expect(seen.map((a) => a.summary)).toEqual(
      expect.arrayContaining(['added Contacts: 1', 'updated Maker']),
    )

    expect(northIn(seen)).toEqual([])

    // A scoped record's timeline is its scope's, and names what it was given.
    await as(
      'nora',
      service.updateRecord('contacts', own.north.second, { tagsIds: { add: [own.gold] } }, nora),
    )

    expect(await lines('contacts', own.north.second)).toContain('added Tags: Gold')
  } finally {
    await sys(records.updateRecord('contacts', own.north.second, { tagsIds: [] }))
    await sys(records.updateRecord('kits', own.kit, { makerId: null }))
  }
})

// ── Writing ─────────────────────────────────────────────────────────────────

test('write: a link never joins two scopes, whoever asks and from whichever side', async () => {
  const before = await pairs('contacts', 'partners')

  // Head office reaches both, and is told why.
  const crossed = await refusal(
    'hana',
    service.updateRecord(
      'contacts',
      own.north.second,
      { partnersIds: { add: [own.south.company] } },
      hana,
    ),
    null,
  )

  expect(crossed).toMatchObject({ _tag: 'ScopeRefused' })

  expect(crossed.message).toBe(
    "These two records don't belong to the same branch, so they can't be linked.",
  )

  // From the inverse field, on the other record.
  expect(
    await refusal(
      'bo',
      service.updateRecord(
        'companies',
        own.south.company,
        { partnerContactsIds: { add: [own.north.second] } },
        bo,
      ),
      null,
    ),
  ).toMatchObject({ _tag: 'ScopeRefused' })

  // A new record with a link out of its scope is not made at all.
  expect(
    await refusal(
      'hana',
      service.createRecord(
        'contacts',
        { name: 'Alder crossing link', branch: 'north', partnersIds: [own.south.company] },
        hana,
      ),
      null,
    ),
  ).toMatchObject({ _tag: 'ScopeRefused' })

  expect(await sys(records.countMatching({ objectKey: 'contacts', q: 'crossing link' }))).toBe(0)

  // Someone who holds one of the two scopes is told the other record isn't there.
  const unseen = await refusal(
    'nora',
    service.updateRecord(
      'contacts',
      own.north.second,
      { partnersIds: { add: [own.south.company] } },
      nora,
    ),
  )

  expect(unseen.message).toContain('no company with id')
  expect(southIn(unseen)).toEqual([])

  // And the store itself refuses the row, for code that reaches it directly.
  for (const who of ['hana', 'bo', 'nora'] as const) {
    expect(
      await refusal(
        who,
        Store.use((store) =>
          store.insert(table('contacts', 'partners'), {
            sourceId: own.north.second,
            targetId: own.south.company,
          }),
        ),
        null,
      ),
    ).toMatchObject({ _tag: 'ScopeRefused' })
  }

  // A link's records are never changed: that would be another link, unchecked.
  const [link] = (await linksOf('contacts', 'partners')).filter(
    (l) => l.sourceId === own.south.contact,
  )

  expect(
    await refusal(
      'bo',
      Store.use((store) =>
        store.update(
          table('contacts', 'partners'),
          { where: { id: link?.id ?? '' } },
          { sourceId: own.north.second },
        ),
      ),
      null,
    ),
  ).toMatchObject({ _tag: 'ScopeRefused' })

  expect(await pairs('contacts', 'partners')).toEqual(before)
})

test('write: a link to a shared record is its scoped record’s: it takes the right to change that record', async () => {
  const before = await pairs('contacts', 'tags')

  // Sam writes South. He can't tag a North contact from the tag's side: to him it isn't there.
  const unseen = await refusal(
    'sam',
    service.updateRecord('tags', own.silver, { contactsIds: { add: [own.north.second] } }, sam),
  )

  expect(unseen.message).toContain('no contact with id')

  // Nor through the store.
  expect(
    await refusal(
      'sam',
      Store.use((store) =>
        store.insert(table('contacts', 'tags'), {
          sourceId: own.north.second,
          targetId: own.silver,
        }),
      ),
    ),
  ).toMatchObject({ _tag: 'ScopeRefused', message: 'Record not found' })

  // Removing a North contact's tag changes nothing for him: he holds no such link.
  await as(
    'sam',
    service.updateRecord('tags', own.gold, { contactsIds: { remove: [own.north.contact] } }, sam),
  )

  expect(
    await as(
      'sam',
      Store.use((store) =>
        store.remove(table('contacts', 'tags'), { filter: eq('sourceId', own.north.contact) }),
      ),
    ),
  ).toBe(0)

  expect(await pairs('contacts', 'tags')).toEqual(before)
})

test('write: read-only people change no links, on scoped records or shared ones', async () => {
  const before = {
    tags: await pairs('contacts', 'tags'),
    stockists: await pairs('kits', 'stockists'),
    labels: await pairs('products', 'labels'),
  }

  for (const who of ['ned', 'otto'] as const) {
    for (const [objectKey, id, values] of [
      ['contacts', own.north.second, { tagsIds: [own.gold] }],
      ['tags', own.gold, { contactsIds: [] }],
      ['kits', own.kit, { stockistsIds: [] }],
      ['products', ids.product, { labelsIds: [] }],
    ] as const) {
      // Refused, or about a record that isn't there for them: never a change.
      for (const change of [
        service.updateRecord(objectKey, id, values, people[who]),
        records.updateRecord(objectKey, id, values),
      ]) {
        const exit = await as(who, Effect.exit(change))
        expect(Exit.isFailure(exit) || exit.value === null).toBe(true)
      }
    }

    for (const [objectKey, field, sourceId, targetId] of [
      ['contacts', 'tags', own.north.second, own.gold],
      ['kits', 'stockists', own.kit, own.north.company],
      ['products', 'labels', ids.product, own.silver],
    ] as const) {
      const links = table(objectKey, field)

      expect(
        await refusal(
          who,
          Store.use((store) => store.insert(links, { sourceId, targetId })),
        ),
      ).toMatchObject({ _tag: 'ScopeRefused' })

      expect(
        await refusal(
          who,
          Store.use((store) => store.remove(links, { filter: eq('targetId', targetId) })),
        ),
      ).toMatchObject({ _tag: 'ScopeRefused' })
    }
  }

  expect({
    tags: await pairs('contacts', 'tags'),
    stockists: await pairs('kits', 'stockists'),
    labels: await pairs('products', 'labels'),
  }).toEqual(before)
})

test('write: a set that replaces removes only the links its writer was shown', async () => {
  const tags = await pairs('contacts', 'tags')
  const stockists = await pairs('kits', 'stockists')
  const partners = await pairs('contacts', 'partners')

  try {
    // Nora replaces Gold's contacts. She was shown one of its two.
    const changed = await as(
      'nora',
      records.changeRecord('tags', own.gold, { contactsIds: [own.north.second] }),
    )

    expect(changed?.links).toEqual([
      {
        field: 'contacts',
        added: [{ id: own.north.second, title: 'Alder Second' }],
        removed: [{ id: own.north.contact, title: 'Alder Linker' }],
      },
    ])

    expect((await linkedOf('sys', 'tags', own.gold, 'contacts')).names).toEqual([
      'Alder Second',
      'Birch Linker',
    ])

    // She empties a kit's stockists, and her contact's partners: what is South's stays.
    await as('nora', service.updateRecord('kits', own.kit, { stockistsIds: [] }, nora))
    await as('nora', service.updateRecord('contacts', own.north.contact, { partnersIds: [] }, nora))

    expect((await linkedOf('sys', 'kits', own.kit, 'stockists')).names).toEqual(['Birch Partner'])

    expect((await linkedOf('sys', 'contacts', own.north.contact, 'partners')).names).toEqual([
      'Birch Partner',
    ])
  } finally {
    await sys(
      records.updateRecord('tags', own.gold, {
        contactsIds: [own.north.contact, own.south.contact],
      }),
    )

    await sys(
      records.updateRecord('kits', own.kit, {
        stockistsIds: [own.north.company, own.south.company],
      }),
    )

    await sys(
      records.updateRecord('contacts', own.north.contact, {
        partnersIds: { add: [own.north.company] },
      }),
    )
  }

  expect(await pairs('contacts', 'tags')).toEqual(tags)
  expect(await pairs('kits', 'stockists')).toEqual(stockists)
  expect(await pairs('contacts', 'partners')).toEqual(partners)
})

type ToolAnswer = { ok: boolean; data?: unknown; error?: string }

const call = async (tool: string, body: unknown, grant: string): Promise<ToolAnswer> => {
  const request = new Request(`http://crm.test/api/swirls/tools/${tool}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${TOOL_TOKEN}`,
      'content-type': 'application/json',
      [GRANT_HEADER]: grant,
    },
    body: JSON.stringify(body),
  })

  return (await toolsHandlers.POST({ request, params: { tool } })).json()
}

test('write: under a grant the tool API reads and writes the links of its one record, inside its scope', async () => {
  const record = await sys(records.getRecord('contacts', own.north.contact))

  if (!record) {
    throw new Error('The contact is gone')
  }

  const grant = (await as('nora', grantFor('contacts', record))) ?? ''
  const mine = { objectKey: 'contacts', id: own.north.contact }
  const before = await pairs('contacts', 'partners')

  try {
    const got = await call('get', mine, grant)
    expect(got.ok).toBe(true)
    expect(southIn(got)).toEqual([])
    expect(JSON.stringify(got)).toContain('Alder Partner')

    // A link out of the grant's scope: the record isn't there for it.
    const crossing = await call(
      'update',
      { ...mine, values: { partnersIds: { add: [own.south.company] } } },
      grant,
    )

    expect(crossing.ok).toBe(false)
    expect(southIn(crossing)).toEqual([])

    // A link inside it is made.
    const tagged = await call(
      'update',
      { ...mine, values: { tagsIds: { add: [own.silver] } } },
      grant,
    )

    expect(tagged.ok).toBe(true)

    expect((await linkedOf('sys', 'contacts', own.north.contact, 'tags')).names).toEqual([
      'Gold',
      'Silver',
    ])

    // The grant is for that record. Work that carries it writes no other record's links, though
    // they are of the same scope.
    const stated = {
      access: { read: ['north'], write: ['north'], active: 'north' },
      userId: nora.id,
      record: { objectKey: 'contacts', recordId: own.north.contact },
      trigger: null,
    }

    const links = table('contacts', 'tags')

    expect(
      await run(
        withGrant(stated)(
          Effect.flip(
            Store.use((store) =>
              store.insert(links, { sourceId: own.north.second, targetId: own.gold }),
            ),
          ),
        ),
      ),
    ).toMatchObject({ _tag: 'ScopeRefused' })

    await sys(records.updateRecord('contacts', own.north.second, { tagsIds: [own.gold] }))

    expect(
      await run(
        withGrant(stated)(
          Store.use((store) => store.remove(links, { filter: eq('targetId', own.gold) })),
        ),
      ),
    ).toBe(1)

    // Its own link to Gold went. The other North contact's stayed.
    expect((await linkedOf('sys', 'contacts', own.north.second, 'tags')).names).toEqual(['Gold'])
    expect((await linkedOf('sys', 'contacts', own.north.contact, 'tags')).names).toEqual(['Silver'])
  } finally {
    await sys(records.updateRecord('contacts', own.north.contact, { tagsIds: [own.gold] }))
    await sys(records.updateRecord('contacts', own.north.second, { tagsIds: [] }))
  }

  expect(await pairs('contacts', 'partners')).toEqual(before)
})

// ── Moving and deleting ─────────────────────────────────────────────────────

test('move: a record can’t move scope while a link of its would be left across scopes, and takes its links to shared records along', async () => {
  const id = await make('contacts', {
    name: 'Alder mover with links',
    branch: 'north',
    tagsIds: [own.silver],
    partnersIds: [own.north.company],
  })

  const move = service.updateRecord('contacts', id, { branch: 'south' }, bo)
  const refused = await refusal('bo', move, null)

  expect(refused).toMatchObject({ _tag: 'ScopeRefused' })

  expect(refused.message).toBe(
    "This record can't move to another branch while it is linked to companies of the one it is leaving. Unlink those first.",
  )

  expect((await sys(records.getRecord('contacts', id)))?.branch).toBe('north')

  // The company it is linked to can't leave either, from its side of the link.
  expect(
    await refusal(
      'hana',
      Store.use((store) =>
        store.update(
          objectTable('companies'),
          { where: { id: own.north.company } },
          { branch: 'south' },
        ),
      ),
      null,
    ),
  ).toMatchObject({ _tag: 'ScopeRefused' })

  expect((await sys(records.getRecord('companies', own.north.company)))?.branch).toBe('north')

  // Unlinked, it goes, and its tag goes with it: the link is South's now.
  await as('bo', service.updateRecord('contacts', id, { partnersIds: [] }, bo), null)
  expect((await as('bo', move, null))?.branch).toBe('south')
  expect((await linkedOf('nora', 'tags', own.silver, 'contacts')).names).toEqual([])

  expect((await linkedOf('sam', 'tags', own.silver, 'contacts')).names).toEqual([
    'Alder mover with links',
    'Birch Linker',
  ])
})

test('delete: a record isn’t deleted while that would remove a link from a record its deleter can’t change', async () => {
  const before = {
    tags: await pairs('contacts', 'tags'),
    stockists: await pairs('kits', 'stockists'),
    partners: await pairs('contacts', 'partners'),
  }

  // A shared record, linked to from North: Sam writes only South.
  for (const [objectKey, id] of [
    ['tags', own.gold],
    ['kits', own.kit],
  ] as const) {
    const refused = await refusal('sam', service.deleteRecord(objectKey, id, sam))
    expect(refused).toMatchObject({ _tag: 'ScopeRefused' })
    expect(refused.message).toContain('linked to')
    expect(northIn(refused)).toEqual([])
    expect(await sys(records.getRecord(objectKey, id))).not.toBeNull()
  }

  // A scoped record with a link that crosses: Nora can't take a link off a South company.
  expect(
    await refusal('nora', service.deleteRecord('contacts', own.north.contact, nora)),
  ).toMatchObject({ _tag: 'ScopeRefused' })

  // The data layer underneath keeps the links it had already removed: all of it, or none.
  expect(await refusal('sam', records.deleteRecord('tags', own.gold))).toMatchObject({
    _tag: 'ScopeRefused',
  })

  // With nobody said, a shared record with links into a scoped object is not deleted either.
  await expect(unattended(records.deleteRecord('kits', own.kit))).rejects.toThrow(
    'Nothing said whose work this is',
  )

  expect({
    tags: await pairs('contacts', 'tags'),
    stockists: await pairs('kits', 'stockists'),
    partners: await pairs('contacts', 'partners'),
  }).toEqual(before)

  // Someone who can change every record it is linked to deletes it, and its links go.
  const spare = await make('tags', { name: 'Bronze' })
  await sys(records.updateRecord('tags', spare, { contactsIds: [own.north.contact] }))
  expect(await as('nora', service.deleteRecord('tags', spare, nora))).toBe(true)
  expect(await pairs('contacts', 'tags')).toEqual(before.tags)
})

// ── Nobody said ─────────────────────────────────────────────────────────────

test('with nobody said, a links table with a scoped record at either end refuses every call', async () => {
  for (const [objectKey, field] of [
    ['contacts', 'tags'],
    ['contacts', 'partners'],
    ['kits', 'stockists'],
  ] as const) {
    const links = table(objectKey, field)
    const any = { filter: eq('sourceId', own.north.contact) }

    const calls = {
      find: quiet(Store.use((store) => store.find(links))),
      firstOfEach: quiet(
        Store.use((store) =>
          store.find(links, { order: [asc('id')], perGroup: { by: 'sourceId', limit: 1 } }),
        ),
      ),
      first: quiet(Store.use((store) => store.first(links, any))),
      count: quiet(Store.use((store) => store.count(links))),
      countValues: quiet(
        Store.use((store) => store.countValues(links, 'sourceId', { atLeast: 1 })),
      ),
      insert: quiet(
        Store.use((store) =>
          store.insert(links, { sourceId: own.north.second, targetId: own.gold }),
        ),
      ),
      update: quiet(Store.use((store) => store.update(links, any, { targetId: own.gold }))),
      remove: quiet(Store.use((store) => store.remove(links, any))),
      lock: quiet(Store.use((store) => store.lock(links, any))),
    }

    for (const [name, program] of Object.entries(calls)) {
      const exit = await unattended(Effect.exit(program))
      expect(`${links.name}.${name}: ${Exit.isFailure(exit)}`).toBe(`${links.name}.${name}: true`)
      expect(JSON.stringify(exit)).toContain('Nothing said whose work this is')
    }
  }

  // Reading a record that has such a field is refused with it, and so is a filter through one.
  await expect(unattended(records.getRecord('tags', own.gold))).rejects.toThrow(
    'Nothing said whose work this is',
  )

  await expect(
    unattended(
      records.countMatching({
        objectKey: 'tags',
        filters: [[{ field: 'contacts', op: 'notEmpty' }]],
      }),
    ),
  ).rejects.toThrow('Nothing said whose work this is')

  // The first rows of each group of a scoped object's own table are refused the same way.
  await expect(
    unattended(
      Store.use((store) =>
        store.find(objectTable('contacts'), {
          order: [asc('name')],
          perGroup: { by: 'status', limit: 1 },
        }),
      ),
    ),
  ).rejects.toThrow('Nothing said whose work this is')

  // A links table between two shared objects answers, as a shared object does.
  expect(
    await unattended(Store.use((store) => store.count(table('products', 'labels')))),
  ).toBeGreaterThan(0)
})

// ── Holding ─────────────────────────────────────────────────────────────────

test('rows are held in one order: records by table name and id, then rows of links tables by table name', () => {
  const [companies, contacts, tags] = [
    objectTable('companies'),
    objectTable('contacts'),
    objectTable('tags'),
  ]

  const [contactTags, partners] = [table('contacts', 'tags'), table('contacts', 'partners')]

  expect(
    inHoldOrder([
      { links: contactTags, rows: eq('targetId', 't1') },
      { table: tags, id: 't1' },
      { table: contacts, id: 'c2' },
      { links: partners, rows: eq('sourceId', 'c1') },
      { table: companies, id: 'k1' },
      { table: contacts, id: 'c1' },
      { links: contactTags, rows: eq('sourceId', 'c1') },
      { table: contacts, id: 'c2' },
    ]),
  ).toEqual([
    { table: companies, filter: oneOf('id', ['k1']) },
    { table: contacts, filter: oneOf('id', ['c1', 'c2']) },
    { table: tags, filter: oneOf('id', ['t1']) },
    { table: partners, filter: eq('sourceId', 'c1') },
    { table: contactTags, filter: or(eq('targetId', 't1'), eq('sourceId', 'c1')) },
  ])
})

/** The world's PGlite behind a store that notes each statement that holds rows, with the ids it names. */
function holdsNoted(noted: { table: string; ids: string[] }[]) {
  const client = database()
  const transaction = callbackTransaction<Transaction>((work) => client.transaction(work))
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

  return Layer.succeed(
    Store,
    Store.of(
      makeStore(
        sqlBackend((query) => {
          const { text, params } = placeholders(query)
          const held = / FOR UPDATE/.test(text) ? /FROM "public"\."(\w+)"/.exec(text)?.[1] : null

          if (held) {
            noted.push({
              table: held,
              ids: params.map(String).filter((param) => uuid.test(param)),
            })
          }

          return Effect.flatMap(transaction.current, (tx) =>
            Effect.tryPromise({
              try: async () => (await (tx ?? client).query<DriverRow>(text, [...params])).rows,
              catch: (cause) => new DatabaseError({ cause }),
            }),
          )
        }, transaction.transact),
      ),
    ),
  )
}

test.skipIf(STORE !== 'pglite')(
  'a change that points a record at one record and links it to others holds them all in one order',
  async () => {
    const noted: { table: string; ids: string[] }[] = []
    await installWorld({ store: holdsNoted(noted) })

    /** The records each change held for the first time, in the order it took them. */
    const taken = () => {
      const seen = new Set<string>()

      return noted.flatMap(({ table: name, ids: held }) =>
        held.flatMap((id) => {
          const key = `${name}:${id}`
          const first = !seen.has(key)
          seen.add(key)
          return first ? [key] : []
        }),
      )
    }

    const inOrder = (keys: string[]) =>
      keys.toSorted((a, b) => {
        const [x = '', y = ''] = [a.split(':')[0], b.split(':')[0]]
        return x < y ? -1 : x > y ? 1 : 0
      })

    try {
      // A contact pointed at a company (which the guard holds) and given a tag and a partner.
      await as(
        'nora',
        service.updateRecord(
          'contacts',
          own.north.second,
          {
            companyId: ids.north.company,
            tagsIds: { add: [own.silver] },
            partnersIds: { add: [own.north.company] },
          },
          nora,
        ),
      )

      const change = taken()

      expect(change.toSorted()).toEqual(
        [
          `companies:${ids.north.company}`,
          `companies:${own.north.company}`,
          `contacts:${own.north.second}`,
          `tags:${own.silver}`,
        ].toSorted(),
      )

      expect(change.map((key) => key.split(':')[0])).toEqual(
        inOrder(change).map((key) => key.split(':')[0]),
      )

      // Lists that replace what it holds: every record first, then the links each list may let
      // go of, links table by links table. What the guard holds afterwards is held already.
      noted.length = 0

      await as(
        'nora',
        service.updateRecord(
          'contacts',
          own.north.second,
          { companyId: ids.north.annex, tagsIds: [own.gold], partnersIds: [own.north.company] },
          nora,
        ),
      )

      expect(taken().map((key) => key.split(':')[0])).toEqual([
        'companies',
        'companies',
        'contacts',
        'tags',
        'contacts_partners',
        'contacts_tags',
      ])

      // A new record with the same: nothing it names is taken out of order either.
      noted.length = 0

      const created = await as(
        'nora',
        service.createRecord(
          'contacts',
          {
            name: 'Alder held',
            branch: 'north',
            companyId: ids.north.company,
            tagsIds: [own.silver],
            partnersIds: [own.north.company],
          },
          nora,
        ),
      )

      made.push({ objectKey: 'contacts', id: created.id })
      const creation = taken().filter((key) => key !== `contacts:${created.id}`)

      expect(creation.map((key) => key.split(':')[0])).toEqual(['companies', 'companies', 'tags'])

      // A delete holds the record before it touches its links.
      noted.length = 0
      await as('nora', service.deleteRecord('contacts', created.id, nora))
      expect(noted[0]).toEqual({ table: 'contacts', ids: [created.id] })
    } finally {
      await installWorld()

      await sys(
        records.updateRecord('contacts', own.north.second, {
          companyId: null,
          tagsIds: [],
          partnersIds: [],
        }),
      )
    }
  },
)

/** How long the first of two programs stays in its transaction once the second has been let go. */
const HELD_FOR = '400 millis'

test('changes that hold the same records from different ends all land: none waits on another for ever', async () => {
  // Each round sets three changes going at once, on a Postgres as three connections. One points
  // a contact at a company and links it to a tag and to a second company; one links that company
  // back to the contact from its own side; one links the tag to the contact from its side. Each
  // needs rows the others hold. Taken in any order but one, two of them end up waiting on each other.
  const rounds = MANY_CONNECTIONS ? 12 : 2
  const name = MANY_CONNECTIONS ? 'Alder knot (many connections)' : 'Alder knot (one connection)'
  const contact = await make('contacts', { name, branch: 'north' })
  const company = await make('companies', { name: `${name} Works`, branch: 'north' })

  try {
    for (let round = 0; round < rounds; round++) {
      const exits = await as(
        'nora',
        Effect.all(
          [
            service.updateRecord(
              'contacts',
              contact,
              {
                companyId: company,
                tagsIds: { add: [own.silver] },
                partnersIds: { add: [own.north.company] },
              },
              nora,
            ),
            service.updateRecord(
              'companies',
              company,
              { partnerContactsIds: { add: [contact] } },
              nora,
            ),
            service.updateRecord(
              'companies',
              own.north.company,
              { partnerContactsIds: { add: [contact] } },
              nora,
            ),
            service.updateRecord('tags', own.silver, { contactsIds: { add: [contact] } }, nora),
          ].map((change) => Effect.exit(change)),
          { concurrency: 'unbounded' },
        ),
      )

      expect(exits.map((exit) => (Exit.isFailure(exit) ? JSON.stringify(exit) : 'kept'))).toEqual([
        'kept',
        'kept',
        'kept',
        'kept',
      ])

      expect(await linkedOf('sys', 'contacts', contact, 'partners')).toMatchObject({ count: 2 })
      expect(await linkedOf('sys', 'contacts', contact, 'tags')).toMatchObject({ count: 1 })

      await sys(
        records.updateRecord('contacts', contact, {
          companyId: null,
          tagsIds: [],
          partnersIds: [],
        }),
      )
    }
  } finally {
    await sys(records.updateRecord('contacts', contact, { tagsIds: [], partnersIds: [] }))
  }
})

test('a record moving scope and a set that replaces its links from the other side never leave a link across scopes, and neither waits for ever', async () => {
  // Each round, at once: Bo moves a North contact South (pointing it at a South company as he
  // does), and Nora replaces a North company's contacts with a list that names it, from the
  // company's side. The move holds the contact and the company it points at; the replacement
  // holds the company, the contact, then the company's links. Whichever is second waits, and
  // is refused: a move that found the link, or a link that found the contact gone South.
  const rounds = MANY_CONNECTIONS ? 12 : 2
  const name = MANY_CONNECTIONS ? 'Alder drifter (many connections)' : 'Alder drifter (one)'
  const contact = await make('contacts', { name, branch: 'north' })
  const company = await make('companies', { name: `${name} Works`, branch: 'north' })
  const outcomes = new Set<string>()

  for (let round = 0; round < rounds; round++) {
    const [moved, replaced] = await Promise.all([
      as(
        'bo',
        Effect.exit(
          service.updateRecord(
            'contacts',
            contact,
            { branch: 'south', companyId: own.south.company },
            bo,
          ),
        ),
        null,
      ),
      as(
        'nora',
        Effect.exit(
          service.updateRecord('companies', company, { partnerContactsIds: [contact] }, nora),
        ),
      ),
    ])

    // Never a failure of the database's: nothing waited on anything for ever, or wrote a row twice.
    for (const exit of [moved, replaced]) {
      expect(JSON.stringify(exit)).not.toContain('DatabaseError')
    }

    const now = await sys(records.getRecord('contacts', contact))
    const linked = (await linkedOf('sys', 'companies', company, 'partnerContacts')).count

    // One of them is kept, and only one: South with no link to the North company, or North with it.
    expect([now?.branch, linked]).toEqual(
      Exit.isSuccess(moved) && moved.value !== null ? ['south', 0] : ['north', 1],
    )

    expect(Exit.isSuccess(moved) && moved.value !== null).not.toBe(
      Exit.isSuccess(replaced) && replaced.value !== null,
    )

    outcomes.add(String(now?.branch))

    await sys(records.updateRecord('companies', company, { partnerContactsIds: [] }))
    await sys(records.updateRecord('contacts', contact, { branch: 'north', companyId: null }))
  }

  expect([...outcomes].every((branch) => branch === 'north' || branch === 'south')).toBe(true)
})

test('a record can’t be linked to a record that is moving scope: the later of the two waits, and is refused', async () => {
  const name = MANY_CONNECTIONS ? 'Alder shifter (two connections)' : 'Alder shifter (one)'
  const company = await make('companies', { name, branch: 'north' })
  const links = table('contacts', 'partners')
  const moving = Promise.withResolvers<void>()

  // Bo moves the company South and stays in his transaction. Nora, at the same moment, links a
  // North contact to it. The database makes her wait for him, and then the two are of two scopes.
  const move = as(
    'bo',
    Effect.gen(function* () {
      const store = yield* Store

      return yield* store.transaction(
        Effect.gen(function* () {
          const moved = yield* store.update(
            objectTable('companies'),
            { where: { id: company } },
            { branch: 'south' },
          )

          moving.resolve()
          yield* Effect.sleep(HELD_FOR)
          return moved
        }),
      )
    }),
    null,
  )

  await moving.promise

  const linked = await as(
    'nora',
    Effect.exit(
      Store.use((store) => store.insert(links, { sourceId: own.north.second, targetId: company })),
    ),
  )

  expect(await move).toBe(1)
  expect(Exit.isFailure(linked)).toBe(true)

  expect(
    await sys(Store.use((store) => store.count(links, { filter: eq('targetId', company) }))),
  ).toBe(0)
})

test('a record can’t move scope while it is being linked: the move waits, and is refused', async () => {
  const name = MANY_CONNECTIONS ? 'Alder anchor (two connections)' : 'Alder anchor (one)'
  const company = await make('companies', { name, branch: 'north' })
  const links = table('contacts', 'partners')
  const linking = Promise.withResolvers<void>()

  // Nora links a North contact to the company and stays in her transaction: nobody else sees the
  // link yet. Bo moves the company at the same moment. A count taken before her link is kept
  // would find nothing in his way, and the link would be left across two scopes.
  const link = as(
    'nora',
    Effect.gen(function* () {
      const store = yield* Store

      return yield* store.transaction(
        Effect.gen(function* () {
          const row = yield* store.insert(links, {
            sourceId: own.north.second,
            targetId: company,
          })

          linking.resolve()
          yield* Effect.sleep(HELD_FOR)
          return row
        }),
      )
    }),
  )

  await linking.promise

  const moved = await as(
    'bo',
    Effect.exit(
      Store.use((store) =>
        store.update(objectTable('companies'), { where: { id: company } }, { branch: 'south' }),
      ),
    ),
    null,
  )

  try {
    expect((await link).targetId).toBe(company)
    expect(Exit.isFailure(moved)).toBe(true)
    expect((await sys(records.getRecord('companies', company)))?.branch).toBe('north')
  } finally {
    await sys(Store.use((store) => store.remove(links, { filter: eq('targetId', company) })))
  }
})

test('a shared record being linked from a scope its deleter can’t change is not deleted: the delete waits, and is refused', async () => {
  const tag = await make('tags', { name: 'Copper' })
  const links = table('contacts', 'tags')
  const linking = Promise.withResolvers<void>()

  const link = as(
    'nora',
    Effect.gen(function* () {
      const store = yield* Store

      return yield* store.transaction(
        Effect.gen(function* () {
          const row = yield* store.insert(links, { sourceId: own.north.second, targetId: tag })
          linking.resolve()
          yield* Effect.sleep(HELD_FOR)
          return row
        }),
      )
    }),
  )

  await linking.promise
  const removed = await as('sam', Effect.exit(service.deleteRecord('tags', tag, sam)))

  try {
    expect((await link).targetId).toBe(tag)
    expect(Exit.isFailure(removed)).toBe(true)
    expect((await linkedOf('sys', 'tags', tag, 'contacts')).names).toEqual(['Alder Second'])
  } finally {
    await sys(records.updateRecord('tags', tag, { contactsIds: [] }))
  }
})
