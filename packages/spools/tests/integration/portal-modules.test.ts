import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { defineModule } from '../../src/crm/modules'
import * as records from '../../src/server/records'
import { disposeRuntime } from '../../src/server/runtime/app'
import { Auth, type AuthAdapter } from '../../src/server/runtime/auth'
import { Tokens } from '../../src/server/runtime/tokens'
import { asSystem } from '../../src/server/scopes'
import { defineSpool, ModuleConflict, type Spool, spool } from '../../src/server/spool'
import { db, installStandIns, run } from '../../src/testing/run'
import { crewDesk, crewDeskVisits, hookSightings, Visits } from '../fixtures/crew-desk.module'
import fixture from '../fixtures/portal.config.json' with { type: 'json' }
import { type FixtureStore, OPENING, openFixtureStore } from '../support/fixture-store'

// A module is how an app ships a portal: the Crew desk module brings a roster
// object, a relation on the app's jobs, a portal over them, a private table and
// the endpoint that serves the portal. The composed config is what the portal
// checks validate, and the member's reach holds in the module's own code. On
// the store TEST_STORE names (`_portal_modules` on Postgres), whose schema has
// the module's parts in it as `spools gen` would write it.

const people = [
  { id: 'user_mia', name: 'Mia (her own name)', email: 'mia@crew.example', accounts: [] },
]

const tokens = Tokens.layerTest({ 'tok-mia-0001': 'user_mia' })
const directory = Auth.layerTest(people)

const auth: AuthAdapter = {
  id: 'test',
  label: 'The test sign-in',
  session: async () => null,
  layer: directory,
  tokens,
}

const ids = { mia: '', job: '', other: '' }
let before: Spool
let opened: FixtureStore

beforeAll(async () => {
  before = spool()

  opened = await openFixtureStore('portal_modules', { crm: fixture, modules: [crewDesk], auth })
  await installStandIns({ auth: directory, tokens })

  const make = async (objectKey: string, values: Record<string, unknown>) =>
    (await run(asSystem(records.createRecord(objectKey, values, 'seed')))).id

  ids.mia = await make('deskCrews', {
    name: 'Mia Desk',
    login: 'user_mia',
    active: true,
    phone: 'SECRET-phone',
  })

  ids.job = await make('jobs', {
    title: 'Loft',
    amount: '777',
    officeNotes: 'SECRET-office',
    deskCrewId: ids.mia,
  })

  ids.other = await make('jobs', { title: 'Cellar', officeNotes: 'SECRET-office two' })
}, OPENING)

afterAll(async () => {
  defineSpool({ ...before, crm: before.config })
  await disposeRuntime()
  await opened.close()
})

const visit = (jobId: string) =>
  crewDeskVisits.POST({
    request: new Request('https://crm.example/api/crew-desk/visits', {
      method: 'POST',
      headers: { authorization: 'Bearer tok-mia-0001' },
      body: JSON.stringify({ jobId }),
    }),
    params: {},
  })

describe('a module that ships a portal', () => {
  test('its portal is in the composed config, beside the app’s own', () => {
    expect(Object.keys(spool().config.portals ?? {}).toSorted()).toEqual(['crew', 'crewDesk'])
  })

  test('serves its members through its endpoint, held to its portal’s fields, its own table and hooks included', async () => {
    hookSightings.length = 0
    const response = await visit(ids.job)
    expect(response.status).toBe(200)
    const body = await response.json()

    expect(body.visits).toBe(1)
    expect(body.job.stage).toBe('onSite')
    expect(JSON.stringify(body)).not.toContain('SECRET')
    expect(body.job.amount).toBeUndefined()
    expect(body.job.deskCrew.name).toBe('Mia Desk')

    // The module's hook ran in the member's request, with the member's reach.
    expect(hookSightings.length).toBe(1)
    expect(JSON.stringify(hookSightings)).not.toContain('SECRET')

    // The private table was written as the module's code said; the change is the member's.
    const rows = await db.find(Visits, { where: { jobId: ids.job } })
    expect(rows.map((row) => row.memberId)).toEqual([ids.mia])
    const timeline = await run(asSystem(records.listActivities('jobs', ids.job)))
    expect(timeline[0]?.actorId).toBe(`portal:crewDesk:${ids.mia}`)
  })

  test('another job is not theirs', async () => {
    expect((await visit(ids.other)).status).toBe(404)
  })
})

describe('composing', () => {
  const current = () => spool()

  // The compiler knows the module's portal is a path the app may override.
  const attempt = (crm: unknown, overrides: readonly 'portals.crewDesk'[] = []) => {
    const was = current()

    try {
      defineSpool({ crm, modules: [crewDesk], overrides, auth, database: was.database })
      return null
    } catch (error) {
      return error instanceof ModuleConflict ? error.problems : String(error)
    } finally {
      // Whatever was defined to find out, the Spool the tests run on is put back as it was.
      globalThis.spoolsSpool = was
    }
  }

  test('the app defining a portal of the same key is refused by name, unless it overrides it', () => {
    const app = structuredClone(fixture) as Record<string, any>
    app.portals.crewDesk = app.portals.crew

    expect(attempt(app)).toEqual([
      'portals.crewDesk is defined by the app and by module "crewDesk". To use the app\'s, add "portals.crewDesk" to overrides in src/spool.server.ts',
    ])

    // The app's replaces the module's whole: here it reaches the app's crews roster.
    expect(attempt(app, ['portals.crewDesk'])).toBeNull()
  })

  test('two modules with one portal key are refused by name', () => {
    const was = current()

    const twin = defineModule({
      name: 'twinDesk',
      label: 'Twin',
      config: {
        portals: {
          crewDesk: {
            label: 'Twin desk',
            members: { object: 'crews', login: 'login' },
            objects: { crews: { rows: 'all', read: ['name'] } },
          },
        },
      },
    })

    try {
      defineSpool({ crm: fixture, modules: [crewDesk, twin], auth, database: was.database })
      throw new Error('accepted')
    } catch (error) {
      expect(error instanceof ModuleConflict ? error.problems : String(error)).toEqual([
        'portals.crewDesk is defined by module "crewDesk" and by module "twinDesk". Only one of them can be used',
      ])
    } finally {
      globalThis.spoolsSpool = was
    }
  })

  test('a module’s portal is checked against the composed config', () => {
    const was = current()

    const broken = defineModule({
      name: 'brokenDesk',
      label: 'Broken',
      config: {
        portals: {
          brokenDesk: {
            label: 'Broken',
            members: { object: 'crews', login: 'login' },
            objects: { jobs: { read: ['budget'] } },
          },
        },
      },
    })

    try {
      expect(
        () => defineSpool({ crm: fixture, modules: [broken], auth, database: was.database }),
        // The contract's own refusal (a ZodError), naming the module's portal and the field.
      ).toThrow(/"brokenDesk"[\s\S]*unknown field \\"budget\\" on jobs/)
    } finally {
      globalThis.spoolsSpool = was
    }
  })

  test('an endpoint for a portal the config doesn’t have is refused', () => {
    const was = current()

    const stray = defineModule({
      name: 'strayDesk',
      label: 'Stray',
      routes: [
        {
          kind: 'endpoint',
          path: '/api/stray',
          file: 'src/routes/api/stray.ts',
          from: '@acme/stray',
          export: 'stray',
          portal: 'nowhere',
        },
      ],
    })

    try {
      expect(() =>
        defineSpool({ crm: fixture, modules: [stray], auth, database: was.database }),
      ).toThrow('for the portal "nowhere", which the config doesn\'t have')
    } finally {
      globalThis.spoolsSpool = was
    }
  })
})
