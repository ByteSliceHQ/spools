import { afterAll, beforeAll, expect, test } from 'bun:test'

import * as api from '../../src/server/extension-api'
import { portalRoute } from '../../src/server/handlers'
import * as records from '../../src/server/records'
import { disposeRuntime } from '../../src/server/runtime/app'
import { Auth, type AuthAdapter, type AuthUser } from '../../src/server/runtime/auth'
import { Tokens } from '../../src/server/runtime/tokens'
import { asSystem, Scopes } from '../../src/server/scopes'
import { defineSpool, type Spool, spool } from '../../src/server/spool'
import { installStandIns, run } from '../../src/testing/run'
import fixture from '../fixtures/scoped.config.json' with { type: 'json' }
import { type FixtureStore, OPENING, openFixtureStore } from '../support/fixture-store'
import { describe, keyed } from './portal-keys'

// Portals in a Spool with record scopes. A member holds the scope of their own
// roster record, to read and write within their portal's fields, when the
// roster object is scoped; when it is shared they hold no scope: they read
// shared objects and change nothing. Records of another scope are not there.
// On the store TEST_STORE names (`_portal_scopes` on Postgres).

const config = structuredClone(fixture) as Record<string, any>
const branch = config.objects.deals.fields.branch

config.objects.crews = {
  label: 'Crew member',
  labelPlural: 'Crew members',
  titleField: 'name',
  fields: {
    name: { type: 'text', required: true },
    login: { type: 'text', readonly: true },
    branch,
  },
  views: [{ id: 'all', label: 'All', type: 'table', columns: ['name'] }],
}

config.objects.guests = {
  label: 'Guest',
  labelPlural: 'Guests',
  titleField: 'name',
  fields: { name: { type: 'text', required: true }, login: { type: 'text', readonly: true } },
  views: [{ id: 'all', label: 'All', type: 'table', columns: ['name'] }],
}

config.scopes.objects.crews = 'branch'

config.portals = {
  crew: {
    label: 'Crews',
    members: { object: 'crews', login: 'login', name: 'name' },
    objects: {
      // Every deal the member's scope reaches: the scope is what ties a deal to them here.
      deals: {
        rows: 'all',
        read: ['title', 'stage', 'product'],
        create: ['title', 'stage'],
        update: ['stage'],
      },
      products: { rows: 'all', read: ['name'] },
    },
  },
  guests: {
    label: 'Guests',
    members: { object: 'guests', login: 'login', name: 'name' },
    objects: {
      deals: { rows: 'all', read: ['title'], update: ['stage'] },
      products: { rows: 'all', read: ['name'], update: ['name'] },
    },
  },
}

const people: AuthUser[] = [
  { id: 'user_nico', name: 'Nico', email: 'nico@crew.example', accounts: [] },
  { id: 'user_sid', name: 'Sid', email: 'sid@crew.example', accounts: [] },
  { id: 'user_gail', name: 'Gail', email: 'gail@guest.example', accounts: [] },
]

const tokens = Tokens.layerTest({ 'tok-nico-0001': 'user_nico', 'tok-gail-0001': 'user_gail' })
const directory = Auth.layerTest(people)

const auth: AuthAdapter = {
  id: 'test',
  label: 'The test sign-in',
  session: async () => null,
  layer: directory,
  tokens,
}

const ids = { north: '', south: '', product: '' }
let before: Spool
let opened: FixtureStore

beforeAll(async () => {
  before = spool()
  opened = await openFixtureStore('portal_scopes', { crm: config, auth })

  await installStandIns({
    auth: directory,
    tokens,
    scopes: Scopes.layerTest({}, [
      { key: 'north', label: 'North' },
      { key: 'south', label: 'South' },
    ]),
  })

  const make = async (objectKey: string, values: Record<string, unknown>) =>
    (await run(asSystem(records.createRecord(objectKey, values, 'seed')))).id

  ids.product = await make('products', { name: 'Crate', sku: 'CR-1' })

  ids.north = await make('deals', {
    title: 'Alder order',
    stage: 'open',
    value: '100',
    branch: 'north',
    productId: ids.product,
  })

  ids.south = await make('deals', {
    title: 'Birch order',
    stage: 'open',
    value: '900',
    branch: 'south',
  })

  await make('crews', { name: 'Nico North', login: 'user_nico', branch: 'north' })
  await make('crews', { name: 'Sid South', login: 'user_sid', branch: 'south' })
  await make('guests', { name: 'Gail Guest', login: 'user_gail' })
}, OPENING)

afterAll(async () => {
  defineSpool({ ...before, crm: before.config })
  await disposeRuntime()
  await opened.close()
})

type Probe = () => Promise<unknown>
let probe: Probe = async () => null

const crew = portalRoute('crew', 'test.crew', async () =>
  Response.json({ answer: (await probe()) ?? null }),
)

const guests = portalRoute('guests', 'test.guests', async () =>
  Response.json({ answer: (await probe()) ?? null }),
)

async function as(route: typeof crew, token: string, work: Probe) {
  probe = work

  const headers = new Headers({ authorization: `Bearer ${token}` })
  // In the suite's run with keys (portal-keys.ts), with a fresh key.
  const { method } = keyed('POST', headers)
  const request = new Request('https://crm.example/x', { method, headers, body: '{}' })

  const response = await route({ request, params: {} })
  return { status: response.status, body: await response.json() }
}

describe('a member whose roster record is scoped', () => {
  test('reads their own scope’s records and no other’s', async () => {
    const list = await as(crew, 'tok-nico-0001', () => api.listRecords({ objectKey: 'deals' }))
    // North's records only (a test below adds another of North's).
    expect(list.body.answer.map((d: { title: string }) => d.title)).toContain('Alder order')
    expect(JSON.stringify(list.body)).not.toContain('Birch')

    const other = await as(crew, 'tok-nico-0001', () => api.getRecord('deals', ids.south))
    expect(other.body.answer).toBeNull()
  })

  test('changes their scope’s records within the portal’s fields, and another scope’s is not there', async () => {
    const own = await as(crew, 'tok-nico-0001', () =>
      api.updateRecord('deals', ids.north, { stage: 'won' }, null),
    )

    expect(own.status).toBe(200)
    expect(own.body.answer.stage).toBe('won')

    const other = await as(crew, 'tok-nico-0001', () =>
      api.updateRecord('deals', ids.south, { stage: 'won' }, null),
    )

    expect(other.body.answer).toBeNull()
    const south = await run(asSystem(records.getRecord('deals', ids.south)))
    expect(south?.stage).toBe('open')
  })

  test('a new record is made in their scope', async () => {
    const made = await as(crew, 'tok-nico-0001', () =>
      api.createRecord('deals', { title: 'Alder extra', stage: 'open' }, null),
    )

    expect(made.status).toBe(200)
    const kept = await run(asSystem(records.getRecord('deals', made.body.answer.id)))
    expect(kept?.branch).toBe('north')
  })

  test('naming another scope is refused, as the fields allow none', async () => {
    const answer = await as(crew, 'tok-nico-0001', () =>
      api.createRecord('deals', { title: 'Birch sneak', stage: 'open', branch: 'south' }, null),
    )

    expect(answer).toEqual({ status: 403, body: { error: 'forbidden' } })
  })

  test('a shared object reads as everyone’s', async () => {
    const products = await as(crew, 'tok-nico-0001', () =>
      api.listRecords({ objectKey: 'products' }),
    )

    expect(products.body.answer.map((p: { name: string }) => p.name)).toEqual(['Crate'])
  })
})

describe('a member whose roster object is shared', () => {
  test('holds no scope: no scoped record is there, and nothing is changed', async () => {
    const deals = await as(guests, 'tok-gail-0001', () => api.listRecords({ objectKey: 'deals' }))
    expect(deals.body.answer).toEqual([])

    const products = await as(guests, 'tok-gail-0001', () =>
      api.listRecords({ objectKey: 'products' }),
    )

    expect(products.body.answer.map((p: { name: string }) => p.name)).toEqual(['Crate'])

    const change = await as(guests, 'tok-gail-0001', () =>
      api.updateRecord('products', ids.product, { name: 'Renamed' }, null),
    )

    expect(change.status).toBe(400)
    const product = await run(asSystem(records.getRecord('products', ids.product)))
    expect(product?.name).toBe('Crate')
  })
})
