import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createSign, generateKeyPairSync } from 'node:crypto'

import { clerk } from '../../src/adapters/auth/clerk/backend'

// The Clerk adapter with no web framework: the session is read from the request
// itself. Clerk's SDK checks a session token offline against the instance's
// public key (CLERK_JWT_KEY), so a key pair made here stands in for Clerk and
// nothing in this file reaches the network.

const VARIABLES = [
  'APP_URL',
  'NODE_ENV',
  'CLERK_SECRET_KEY',
  'CLERK_PUBLISHABLE_KEY',
  'CLERK_JWT_KEY',
  'CLERK_TELEMETRY_DISABLED',
] as const

const saved = new Map<string, string | undefined>()
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
const other = generateKeyPairSync('rsa', { modulusLength: 2048 })

const encode = (value: Record<string, unknown>) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

/** A session token as Clerk issues one, signed with the key given. */
const sessionToken = (claims: Record<string, unknown>, key = pair.privateKey) => {
  const now = Math.floor(Date.now() / 1000)
  // `cat` is the category Clerk puts in a session token's header: its SDK takes no other as a session.
  const head = encode({ alg: 'RS256', typ: 'JWT', kid: 'ins_test', cat: 'cl_B7d4PD111AAA' })

  const body = encode({
    iss: 'https://clerk.spools.test',
    sid: 'sess_1',
    sub: 'user_1',
    iat: now - 5,
    nbf: now - 5,
    exp: now + 60,
    ...claims,
  })

  const signature = createSign('RSA-SHA256').update(`${head}.${body}`).sign(key, 'base64url')
  return `${head}.${body}.${signature}`
}

const asking = (headers: Record<string, string>) =>
  new Request('https://crm.spools.test/api/v1/session.get', { headers })

beforeAll(() => {
  for (const name of VARIABLES) {
    saved.set(name, process.env[name])
  }

  process.env['CLERK_SECRET_KEY'] = 'sk_live_standin'

  // A publishable key names the instance's own address, which is all Clerk reads from it.
  process.env['CLERK_PUBLISHABLE_KEY'] =
    `pk_live_${Buffer.from('clerk.spools.test$').toString('base64')}`

  process.env['CLERK_JWT_KEY'] = pair.publicKey.export({ type: 'spki', format: 'pem' })
  process.env['CLERK_TELEMETRY_DISABLED'] = '1'
  // The site people use the Spool on: only session tokens issued to it count.
  process.env['APP_URL'] = 'https://crm.spools.test/'
})

afterAll(() => {
  for (const [name, value] of saved) {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
})

/** The cookies Clerk's browser kit keeps: the session token, and when the browser last signed in or out. */
const cookies = (claims: Record<string, unknown> = {}, key = pair.privateKey) => {
  const since = Math.floor(Date.now() / 1000) - 60
  const token = sessionToken({ azp: 'https://crm.spools.test', ...claims }, key)
  return { cookie: `__session=${token}; __client_uat=${since}` }
}

test('the session cookie of this instance is its person', async () => {
  const session = await clerk().session(asking(cookies()))

  expect(session?.userId).toBe('user_1')
})

test('nobody is signed in with no cookie, an expired one or one another key signed', async () => {
  const past = Math.floor(Date.now() / 1000) - 600

  expect(await clerk().session(asking({}))).toBeNull()

  expect(
    await clerk().session(asking(cookies({ exp: past, iat: past - 60, nbf: past - 60 }))),
  ).toBeNull()

  expect(await clerk().session(asking(cookies({}, other.privateKey)))).toBeNull()
})

test('a bearer token is no session: only the token check, which asks whose front end, takes one', async () => {
  const session = await clerk().session(asking({ authorization: `Bearer ${sessionToken({})}` }))

  expect(session).toBeNull()
})

test('with organizations as scopes, the active organization is the scope asked for', async () => {
  const session = await clerk({ scopes: 'organizations' }).session(
    asking(cookies({ org_id: 'org_north', org_role: 'org:member', org_slug: 'north' })),
  )

  expect(session).toMatchObject({ userId: 'user_1', scope: 'org_north' })
})

test('it brings no request middleware: there is no web framework to run one', () => {
  expect(clerk().middleware).toBeUndefined()
})

// What the SDK would otherwise do for a stranger: every one of these was a call to Clerk.
const calls: string[] = []
const realFetch = globalThis.fetch

const countingCalls = async <A>(work: () => Promise<A>) => {
  calls.length = 0

  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0]) => {
      calls.push(input instanceof Request ? input.url : String(input))
      return Promise.resolve(Response.json({ keys: [] }))
    },
    { preconnect: realFetch.preconnect },
  )

  try {
    return await work()
  } finally {
    globalThis.fetch = realFetch
  }
}

test("a session token issued to another of the instance's front ends is nobody here", async () => {
  const elsewhere = cookies({ azp: 'https://some-other-app.example' })

  expect(await clerk().session(asking(elsewhere))).toBeNull()
  // Unless the app names that front end as one of its own.
  const named = clerk({ authorizedParties: ['https://some-other-app.example'] })
  expect((await named.session(asking(elsewhere)))?.userId).toBe('user_1')
})

test('a production server that names no site takes no session', async () => {
  const node = process.env['NODE_ENV']
  const app = process.env['APP_URL']
  process.env['NODE_ENV'] = 'production'
  delete process.env['APP_URL']

  try {
    expect(await clerk().session(asking(cookies()))).toBeNull()
  } finally {
    process.env['NODE_ENV'] = node
    process.env['APP_URL'] = app
  }
})

test('nothing a stranger sends makes the server call Clerk', async () => {
  const sessions = await countingCalls(async () => [
    // A handshake, in the address and in a cookie.
    await clerk().session(
      new Request('https://crm.spools.test/api/v1/brand.get?__clerk_handshake_nonce=x', {
        headers: { cookie: `__clerk_handshake_nonce=y; ${cookies().cookie}` },
      }),
    ),
    // No session cookie at all, and a made-up one.
    await clerk().session(asking({ cookie: '__client_uat=1' })),
    await clerk().session(asking({ cookie: '__session=not.a.token; __client_uat=1' })),
  ])

  expect(sessions.map((session) => session?.userId ?? null)).toEqual(['user_1', null, null])
  expect(calls).toEqual([])
})

test("without the instance's public key, a token naming a key it doesn't have is refused after one look", async () => {
  const set = process.env['CLERK_JWT_KEY']
  delete process.env['CLERK_JWT_KEY']

  try {
    const adapter = clerk()

    const sessions = await countingCalls(async () => [
      await adapter.session(asking(cookies())),
      await adapter.session(asking(cookies())),
      await adapter.session(asking(cookies())),
    ])

    expect(sessions).toEqual([null, null, null])
    // The keyring asked for the instance's keys once, not once a request.
    expect(calls.length).toBeLessThanOrEqual(1)
  } finally {
    process.env['CLERK_JWT_KEY'] = set
  }
})
