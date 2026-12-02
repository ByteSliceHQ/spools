import { afterAll, beforeAll } from 'bun:test'

import { flashdrive } from '../../src/adapters/files/flashdrive/server'
import { storeRateLimits } from '../../src/adapters/rate-limits/store/server'
import { disposeRuntime } from '../../src/server/runtime/app'
import { Auth, type AuthAdapter, type AuthUser } from '../../src/server/runtime/auth'
import { RateLimiter } from '../../src/server/runtime/rate-limit'
import { Tokens } from '../../src/server/runtime/tokens'
import { defineSpool, type Spool, spool } from '../../src/server/spool'
import { createFakeStore } from '../../src/testing/fake-file-store'
import { installStandIns } from '../../src/testing/run'
import crm from '../fixtures/rules.config.json' with { type: 'json' }
import { type FixtureStore, OPENING, openFixtureStore, type RawSql } from '../support/fixture-store'

/**
 * A Spool for the tests of the pieces an app builds its own door from
 * (docs/extending.md#building-your-own-door): idempotent requests, rate
 * limits counted in memory or in the database, the app's vault, kept fields,
 * verified tokens and file uploads. On the rules fixture, on a database of its
 * own on the store TEST_STORE names (`_door` on Postgres), with a stand-in
 * sign-in: a teammate's session is the `SIGNED_IN_AS` header, and the tokens
 * below check out for the accounts they name.
 */

const person = (id: string, name: string, email: string): AuthUser => ({
  id,
  name,
  email,
  accounts: [],
})

export const users = {
  ada: person('user_ada', 'Ada Outside', 'ada@outside.example'),
  ben: person('user_ben', 'Ben Outside', 'ben@outside.example'),
  olive: person('user_olive', 'Olive Office', 'olive@example.com'),
} as const

/** Where the app's own front end for outside callers is served from. */
export const OUTSIDE_APP = 'https://outside.fitout.example'

/** The tokens the stand-in sign-in hands out: each names the account it was issued to. */
export const tokens = {
  ada: 'tok-ada-0001',
  ben: 'tok-ben-0001',
  /** Ada's, but issued to another front end than the outside app. */
  adaElsewhere: 'tok-ada-elsewhere',
} as const

const tokenLayer = Tokens.layerTest({
  [tokens.ada]: { userId: users.ada.id, parties: [OUTSIDE_APP] },
  [tokens.ben]: { userId: users.ben.id, parties: [OUTSIDE_APP] },
  [tokens.adaElsewhere]: { userId: users.ada.id, parties: ['https://crm.fitout.example'] },
})

const directory = Auth.layerTest(Object.values(users))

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

/** The file store, held in memory. */
export const drive = createFakeStore()

const ENV = {
  APP_SECRET: 's'.repeat(40),
  APP_URL: 'https://crm.fitout.example',
  FLASHDRIVE_API_KEY: 'test-key',
  FLASHDRIVE_DRIVE_ID: '2f0c1c7e-58a1-4d0e-9a53-0f6c1f8f4b11',
}

/** The stand-ins, with any a test replaces. Fresh services each time: no rate count is kept. */
const standIns: Parameters<typeof installStandIns>[0] = {
  auth: directory,
  tokens: tokenLayer,
  fetch: (url, init) => drive.handle(url, init),
}

/** The stand-ins, counting rate limits in memory unless a test says otherwise. */
export const installWorld = (replace: Parameters<typeof installStandIns>[0] = {}) =>
  installStandIns({ ...standIns, rateLimits: RateLimiter.memory, ...replace })

/** The stand-ins, with rate limits counted in the world's database, as its Spool says (`storeRateLimits`). */
export const installWorldCountingInDatabase = () => installStandIns(standIns)

let opened: FixtureStore | undefined

/** SQL straight to the world's database, past the store: for a test that looks under it. */
export const worldSql = (): RawSql => {
  if (!opened) {
    throw new Error('The door world is not open')
  }

  return opened.sql
}

/**
 * Makes the door Spool this process's for the tests of one file, and puts
 * back the one the other test files use when they are done.
 */
export function doorWorld(): void {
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
      'door',
      { crm, auth, files: flashdrive(), rateLimits: storeRateLimits() },
      { shared: true },
    )

    await installWorld()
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

/** A request to one of the app's own endpoints, as its front end would send it. */
export function outsideRequest(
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

  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST')
  const body = options.body === undefined ? undefined : JSON.stringify(options.body)
  return new Request(`https://crm.fitout.example${path}`, { method, headers, body })
}
