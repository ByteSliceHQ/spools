import { afterAll, beforeAll } from 'bun:test'

import { Effect, Layer } from 'effect'

import { flashdrive } from '../../src/adapters/files/flashdrive/server'
import { storeRateLimits } from '../../src/adapters/rate-limits/store/server'
import { defineExtensions, type Extensions } from '../../src/crm/extensions'
import * as api from '../../src/server/extension-api'
import * as records from '../../src/server/records'
import { Roles } from '../../src/server/roles'
import { disposeRuntime } from '../../src/server/runtime/app'
import { Auth, type AuthAdapter, type AuthUser } from '../../src/server/runtime/auth'
import { RateLimiter } from '../../src/server/runtime/rate-limit'
import { Tokens } from '../../src/server/runtime/tokens'
import { asSystem } from '../../src/server/scopes'
import { defineSpool, type Spool, spool } from '../../src/server/spool'
import { createFakeStore } from '../../src/testing/fake-file-store'
import { installStandIns, run } from '../../src/testing/run'
import fixture from '../fixtures/portal.config.json' with { type: 'json' }
import { type FixtureStore, OPENING, openFixtureStore, type RawSql } from '../support/fixture-store'
import { keyed } from './portal-keys'

/**
 * A Spool with a portal, for the tests in portal-*.test.ts: a fit-out business
 * whose installation crews (not teammates) reach their jobs through a front end
 * of their own. On a database of its own, on the store TEST_STORE names
 * (tests/support/fixture-store.ts: a PGlite, or a Postgres database `_portal`),
 * so nothing here touches the Spool the other integration tests use. The files
 * of one run share it, seeded once. Its rate limits are counted in that
 * database (`storeRateLimits`, so its table is there), though the tests run on
 * the in-memory limiter unless they ask for the database's: theirs must start
 * at nothing each time. Every value a crew must never see has SECRET in it, so
 * a leak is SECRET anywhere in what a crew was answered (`secretsIn`).
 *
 *   Cara   a crew member: the crew role, an active roster record
 *   Eve    another crew member, on no job
 *   Cole   the crew role, and a roster record that is not active
 *   Dan    signed in, with no crew role
 *   Dup    the crew role, and two roster records that both name the login
 *   Nemo   the crew role, and no roster record
 *   Gone   a token that checks out, for an account the provider no longer has
 *   Olive  a teammate on the access list (the office)
 */

const person = (id: string, name: string, email: string): AuthUser => ({
  id,
  name,
  email,
  accounts: [],
})

export const users = {
  cara: person('user_cara', 'Cara Crew (her own account name)', 'cara@crew.example'),
  eve: person('user_eve', 'Eve Crew', 'eve@crew.example'),
  cole: person('user_cole', 'Cole Crew', 'cole@crew.example'),
  dan: person('user_dan', 'Dan Designer', 'dan@crew.example'),
  dup: person('user_dup', 'Dup Crew', 'dup@crew.example'),
  nemo: person('user_nemo', 'Nemo Crew', 'nemo@crew.example'),
  olive: person('user_olive', 'Olive Office', 'olive@office.example'),
} as const

/** The tokens the stand-in sign-in hands out: each names the account it was issued to. */
export const tokens = {
  cara: 'tok-cara-0001',
  eve: 'tok-eve-0001',
  cole: 'tok-cole-0001',
  dan: 'tok-dan-0001',
  dup: 'tok-dup-0001',
  nemo: 'tok-nemo-0001',
  gone: 'tok-gone-0001',
  olive: 'tok-olive-0001',
  /** Cara's, but issued to another front end than the crew app. */
  caraElsewhere: 'tok-cara-elsewhere',
} as const

/** Where the crew app is served from. */
export const CREW_APP = 'https://crew.fitout.example'

const tokenLayer = Tokens.layerTest({
  [tokens.cara]: { userId: users.cara.id, parties: [CREW_APP] },
  [tokens.eve]: users.eve.id,
  [tokens.cole]: users.cole.id,
  [tokens.dan]: users.dan.id,
  [tokens.dup]: users.dup.id,
  [tokens.nemo]: users.nemo.id,
  [tokens.gone]: 'user_gone',
  [tokens.olive]: users.olive.id,
  [tokens.caraElsewhere]: { userId: users.cara.id, parties: ['https://crm.fitout.example'] },
})

const directory = Auth.layerTest(Object.values(users))

/** Who holds the crew role, as the sign-in provider's roles say. */
const crewRole = new Set([
  users.cara.id,
  users.eve.id,
  users.cole.id,
  users.dup.id,
  users.nemo.id,
  'user_gone',
])

const roles = Layer.succeed(
  Roles,
  Roles.of({
    held: (user) => Effect.succeed(crewRole.has(user.id) ? ['crew'] : []),
    managedIn: 'the test',
  }),
)

/** The header a test request carries a teammate's session in, as a cookie would. */
export const SIGNED_IN_AS = 'x-test-user'

const auth: AuthAdapter = {
  id: 'test',
  label: 'The test sign-in',
  session: async (request) => {
    const userId = request.headers.get(SIGNED_IN_AS)
    return userId ? { userId, getToken: async () => null } : null
  },
  layer: directory,
  tokens: tokenLayer,
}

/** What the app's own code could read, each time the framework called it during a crew's request. */
export const sightings: { where: string; jobs: unknown; refused?: string; system?: unknown }[] = []

const extensions: Extensions = defineExtensions({
  hooks: {
    // A `readonly` field a member can't send is the app's to set (portal-rules.test.ts).
    beforeCreate({ objectKey, values }) {
      return objectKey === 'checkins' ? { ...values, stampedBy: 'hook' } : undefined
    },
    async afterUpdate({ objectKey, record }) {
      if (objectKey !== 'jobs') {
        return
      }

      const seen: (typeof sightings)[number] = { where: 'afterUpdate', jobs: null }

      try {
        seen.jobs = await api.listRecords({ objectKey: 'jobs', limit: 50 })
      } catch (error) {
        seen.refused = error instanceof Error ? error.message : String(error)
      }

      seen.system = await api.asSystem(() => api.getRecord('jobs', record.id))
      sightings.push(seen)
    },
  },
})

/** The file store, held in memory. */
export const drive = createFakeStore()

export const ids = {
  cara: '',
  eve: '',
  cole: '',
  client: '',
  job: '',
  otherJob: '',
  payment: '',
}

/** Every SECRET in something, however deep. A crew's answer must hold none. */
export const secretsIn = (value: unknown): string[] =>
  JSON.stringify(value ?? null).match(/SECRET[A-Za-z0-9-]*/g) ?? []

const ENV = {
  APP_SECRET: 's'.repeat(40),
  APP_URL: 'https://crm.fitout.example',
  FLASHDRIVE_API_KEY: 'test-key',
  FLASHDRIVE_DRIVE_ID: '2f0c1c7e-58a1-4d0e-9a53-0f6c1f8f4b11',
}

/** The stand-ins, with any a test replaces. Fresh services each time: no cached identity or rate count is kept. */
const standIns: Parameters<typeof installStandIns>[0] = {
  auth: directory,
  tokens: tokenLayer,
  roles,
  fetch: (url, init) => drive.handle(url, init),
}

export const installWorld = (replace: Parameters<typeof installStandIns>[0] = {}) =>
  installStandIns({ ...standIns, rateLimits: RateLimiter.memory, ...replace })

/** The stand-ins, with rate limits counted in the world's database, as its Spool says (`storeRateLimits`). */
export const installWorldCountingInDatabase = () => installStandIns(standIns)

const make = async (objectKey: string, values: Record<string, unknown>) =>
  (await run(asSystem(records.createRecord(objectKey, values, 'seed')))).id

async function seed() {
  ids.cara = await make('crews', {
    name: 'Cara Crew',
    login: users.cara.id,
    active: true,
    phone: 'SECRET-phone',
  })

  ids.eve = await make('crews', { name: 'Eve Crew', login: users.eve.id, active: true })
  ids.cole = await make('crews', { name: 'Cole Crew', login: users.cole.id, active: false })
  await make('crews', { name: 'Dup One', login: users.dup.id, active: true })
  await make('crews', { name: 'Dup Two', login: users.dup.id, active: true })

  ids.client = await make('clients', {
    name: 'Ada Client',
    phone: '555-0100',
    email: 'SECRET-ada@client.example',
    taxNumber: 'SECRET-tax',
  })

  ids.job = await make('jobs', {
    title: 'Kitchen fit-out',
    amount: '12345.67',
    officeNotes: 'SECRET-office margin is thin',
    siteNotes: 'gate code 4321',
    clientId: ids.client,
    crewId: ids.cara,
  })

  ids.otherJob = await make('jobs', {
    title: 'Bathroom refit',
    amount: '999',
    officeNotes: 'SECRET-office other',
    clientId: ids.client,
    crewId: ids.eve,
  })

  const label = await make('labels', { name: 'SECRET-label' })
  await run(asSystem(records.updateRecord('jobs', ids.job, { tagsIds: [label] })))

  ids.payment = await make('payments', {
    reference: 'SECRET-payment',
    amount: '500',
    jobId: ids.job,
  })

  await make('logs', { note: 'Arrived on site', jobId: ids.job, crewId: ids.cara, billable: true })
}

let seeded = false
let opened: FixtureStore | undefined

/** SQL straight to the world's database, past the store: for a test that looks under it. */
export const worldSql = (): RawSql => {
  if (!opened) {
    throw new Error('The portal world is not open')
  }

  return opened.sql
}

/**
 * Makes the portal Spool this process's for the tests of one file, and puts
 * back the one the other test files use when they are done.
 */
export function portalWorld(): void {
  let before: Spool
  const saved = new Map<string, string | undefined>()

  beforeAll(async () => {
    before = spool()

    for (const [name, value] of Object.entries(ENV)) {
      saved.set(name, process.env[name])
      process.env[name] = value
    }

    saved.set('FLASHDRIVE_BASE_URL', process.env['FLASHDRIVE_BASE_URL'])
    delete process.env['FLASHDRIVE_BASE_URL']

    opened = await openFixtureStore(
      'portal',
      { crm: fixture, extensions, auth, files: flashdrive(), rateLimits: storeRateLimits() },
      { shared: true },
    )

    await installWorld()

    if (!seeded) {
      seeded = true
      await seed()
    }
  }, OPENING)

  afterAll(async () => {
    for (const [name, value] of saved) {
      if (value === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = value
      }
    }

    defineSpool({ ...before, crm: before.config })
    await disposeRuntime()
    await opened?.close()
    opened = undefined
  })
}

/** A request to a portal route, as the crew app's server would send it. */
export function crewRequest(
  path: string,
  options: {
    token?: string | null
    method?: string
    body?: unknown
    key?: string
    headers?: Record<string, string>
  } = {},
): Request {
  const headers = new Headers(options.headers)

  if (options.token) {
    headers.set('authorization', `Bearer ${options.token}`)
  }

  if (options.key) {
    headers.set('idempotency-key', options.key)
  }

  // In a suite's run with keys (portal-keys.ts), sent as a write with a fresh key.
  const { method, write } = keyed(
    options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
  )

  const body =
    options.body === undefined ? (write ? '{}' : undefined) : JSON.stringify(options.body)

  return new Request(`https://crm.fitout.example${path}`, { method, headers, body })
}
