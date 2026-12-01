import { beforeEach, expect, test } from 'bun:test'

import { Effect, Layer } from 'effect'

import { portalRoute as promisedPortalRoute } from '../../src/server/handlers'
import { reportPortalAddresses } from '../../src/server/portals'
import { CurrentAccess, CurrentPerson, CurrentPortal } from '../../src/server/runtime/access'
import { portalRoute } from '../../src/server/runtime/boundary'
import { Tokens } from '../../src/server/runtime/tokens'
import { spool } from '../../src/server/spool'
import { run } from '../../src/testing/run'
import { describe } from './portal-keys'
import {
  CREW_APP,
  crewRequest,
  ids,
  installWorld,
  portalWorld,
  SIGNED_IN_AS,
  tokens,
  users,
} from './portal-world'

// Who may call a portal route, checked before any of the route's code, in
// order: origins, the address's failed checks, the token, the member's rate
// limit, their account and role, their roster record. Each refusal is a code
// and a status, and nothing else.

portalWorld()

/** How many times the route's own code ran. */
let ran = 0

const whoAmI = portalRoute('crew', 'test.whoami', ({ member }) =>
  Effect.gen(function* () {
    ran++
    const portal = yield* CurrentPortal
    const person = yield* CurrentPerson
    const access = yield* CurrentAccess
    return Response.json({ member, portal: portal?.portal ?? null, person, access })
  }),
)

const sync = portalRoute('crew', 'test.sync', () => Effect.succeed(Response.json({ ok: true })), {
  bucket: 'sync',
})

const call = (request: Request) => whoAmI({ request, params: {} })

/** A refusal is exactly a code, uncached, and says nothing else. */
async function refused(response: Response, status: number, error: string) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({ error })
}

const saved = new Map<string, string | undefined>()

const setEnv = (name: string, value: string | undefined) => {
  if (!saved.has(name)) {
    saved.set(name, process.env[name])
  }

  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

beforeEach(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }

  saved.clear()
  ran = 0
  // Fresh services: no rate count, cached identity or logged line from another test.
  await installWorld()
})

describe('a crew member', () => {
  test('is let in as their roster record, never as the name on their own account', async () => {
    const response = await call(crewRequest('/api/crew/me', { token: tokens.cara }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.json()

    expect(body.member).toEqual({
      portal: 'crew',
      objectKey: 'crews',
      id: ids.cara,
      userId: users.cara.id,
      name: 'Cara Crew',
    })

    // Not a teammate: no person to mint grants for, and nothing scoped (this Spool has no scopes).
    expect(body.person).toBeNull()
    expect(body.access).toBeNull()
    expect(ran).toBe(1)
  })

  test('works through the promise version too', async () => {
    const route = promisedPortalRoute('crew', 'test.promised', ({ member }) =>
      Response.json({ name: member.name }),
    )

    const response = await route({ request: crewRequest('/x', { token: tokens.cara }), params: {} })
    expect(await response.json()).toEqual({ name: 'Cara Crew' })
  })
})

describe('refusals', () => {
  test('production without the portal’s origins refuses everyone, and says so once in the log', async () => {
    setEnv('NODE_ENV', 'production')
    setEnv('PORTAL_CREW_ORIGINS', undefined)
    const logged: string[] = []
    const methods = ['log', 'error', 'warn', 'info', 'group', 'groupCollapsed'] as const
    const originals = methods.map((method) => [method, console[method]] as const)

    // Effect's logger writes through the console, by level and terminal.
    for (const method of methods) {
      console[method] = (...args: unknown[]) => {
        logged.push(args.map(String).join(' '))
      }
    }

    try {
      await refused(await call(crewRequest('/x', { token: tokens.cara })), 401, 'unauthorized')
      await refused(await call(crewRequest('/x', { token: tokens.cara })), 401, 'unauthorized')
    } finally {
      for (const [method, original] of originals) {
        console[method] = original
      }
    }

    expect(ran).toBe(0)
    expect(logged.filter((line) => line.includes('PORTAL_CREW_ORIGINS')).length).toBe(1)
  })

  test('with origins set, a token issued to another front end proves nothing', async () => {
    setEnv('NODE_ENV', 'production')
    setEnv('PORTAL_CREW_ORIGINS', `${CREW_APP}/`)

    await refused(
      await call(crewRequest('/x', { token: tokens.caraElsewhere })),
      401,
      'unauthorized',
    )

    const ok = await call(crewRequest('/x', { token: tokens.cara }))
    expect(ok.status).toBe(200)
  })

  test('no bearer token, a malformed header and a forged token are all 401', async () => {
    await refused(await call(crewRequest('/x')), 401, 'unauthorized')

    await refused(
      await call(crewRequest('/x', { headers: { authorization: `Basic ${tokens.cara}` } })),
      401,
      'unauthorized',
    )

    await refused(await call(crewRequest('/x', { token: 'tok-forged-0001' })), 401, 'unauthorized')
    expect(ran).toBe(0)
  })

  test('a teammate’s session cookie counts for nothing', async () => {
    const request = crewRequest('/x', {
      headers: { [SIGNED_IN_AS]: users.olive.id, cookie: '__session=abc' },
    })

    await refused(await call(request), 401, 'unauthorized')
  })

  test('an address that fails too many checks is refused before its token is looked at', async () => {
    setEnv('TRUST_PROXY', '1')
    const from = { 'x-forwarded-for': '203.0.113.9' }

    // The fixture allows 5 failed checks a minute from one address.
    for (let i = 0; i < 5; i++) {
      await refused(
        await call(crewRequest('/x', { token: 'tok-forged-0001', headers: from })),
        401,
        'unauthorized',
      )
    }

    const cooling = await call(crewRequest('/x', { token: tokens.cara, headers: from }))
    expect(cooling.status).toBe(429)
    expect(Number(cooling.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await cooling.json()).toEqual({ error: 'rate_limited' })
    expect(ran).toBe(0)
  })

  test('with no address to go by, a bad token is 401 however many came before, and good ones go on', async () => {
    // TRUST_PROXY unset: every caller is the same unknown address. The fixture allows 5 failed
    // checks a minute from one address, which is no caller here.
    for (let i = 0; i < 12; i++) {
      await refused(
        await call(crewRequest('/x', { token: 'tok-forged-0001' })),
        401,
        'unauthorized',
      )
    }

    // Nobody sending bad tokens locks a member out, nor gets a refreshing front end 429.
    expect((await call(crewRequest('/x', { token: tokens.cara }))).status).toBe(200)
    expect((await call(crewRequest('/x', { token: tokens.eve }))).status).toBe(200)
  })

  test('with no address to go by, an anonymous flood never gets a valid member a 429', async () => {
    const limits = spool().config.portals?.['crew']?.limits

    if (!limits) {
      throw new Error('the fixture has a crew portal')
    }

    const was = limits.verificationsPerMinute
    // The breaker that counts failed checks: tripped early here.
    limits.verificationsPerMinute = 8

    try {
      const flood = []

      // Bad tokens and another member's valid ones, as fast as they come.
      for (let i = 0; i < 30; i++) {
        flood.push((await call(crewRequest('/x', { token: `tok-flood-${i}` }))).status)
        flood.push((await call(crewRequest('/x', { token: tokens.eve }))).status)
      }

      const bad = flood.filter((_, i) => i % 2 === 0)
      const eve = flood.filter((_, i) => i % 2 === 1)

      // The breaker counts failed checks only: past it a bad token is 429, a valid one never is
      // (Eve's own per-member limit, 40 a minute in the fixture, is the only limit on her).
      expect(bad.slice(0, 8)).toEqual(Array(8).fill(401))
      expect(bad.slice(8).every((status) => status === 429)).toBe(true)
      expect(eve.every((status) => status === 200)).toBe(true)

      // And any other member goes on as before.
      expect((await call(crewRequest('/x', { token: tokens.cara }))).status).toBe(200)
    } finally {
      limits.verificationsPerMinute = was
    }
  })

  test('origins left unset are taken only by a server that says it is a developer’s or a test’s', async () => {
    setEnv('PORTAL_CREW_ORIGINS', undefined)

    for (const nodeEnv of [undefined, 'staging', 'production']) {
      setEnv('NODE_ENV', nodeEnv)
      await refused(await call(crewRequest('/x', { token: tokens.cara })), 401, 'unauthorized')
    }

    setEnv('NODE_ENV', 'test')
    setEnv('VERCEL_ENV', 'preview')
    await refused(await call(crewRequest('/x', { token: tokens.cara })), 401, 'unauthorized')

    setEnv('VERCEL_ENV', undefined)

    for (const nodeEnv of ['development', 'test']) {
      setEnv('NODE_ENV', nodeEnv)
      expect((await call(crewRequest('/x', { token: tokens.cara }))).status).toBe(200)
    }
  })

  test('a server that can’t tell portal callers apart says so once it starts', async () => {
    const said = async () => {
      const logged: string[] = []
      const original = console.warn
      const originalLog = console.log

      console.warn = (...args: unknown[]) => {
        logged.push(args.map(String).join(' '))
      }

      console.log = console.warn

      try {
        await run(reportPortalAddresses())
      } finally {
        console.warn = original
        console.log = originalLog
      }

      return logged.filter((line) => line.includes('TRUST_PROXY')).length
    }

    setEnv('NODE_ENV', 'production')
    setEnv('TRUST_PROXY', undefined)
    expect(await said()).toBe(1)

    setEnv('TRUST_PROXY', '1')
    expect(await said()).toBe(0)
  })

  test('addresses are told apart when TRUST_PROXY says how many proxies to trust', async () => {
    setEnv('TRUST_PROXY', '1')

    const from = (ip: string, token: string) =>
      call(crewRequest('/x', { token, headers: { 'x-forwarded-for': ip } }))

    for (let i = 0; i < 5; i++) {
      await from('203.0.113.9', 'tok-forged-0001')
    }

    expect((await from('203.0.113.9', tokens.cara)).status).toBe(429)
    expect((await from('198.51.100.7', tokens.cara)).status).toBe(200)
  })

  test('a member past their limit is 429 with Retry-After, and the sync routes count apart', async () => {
    // The fixture allows 40 requests a minute, and 60 on sync routes.
    for (let i = 0; i < 40; i++) {
      expect((await call(crewRequest('/x', { token: tokens.cara }))).status).toBe(200)
    }

    const over = await call(crewRequest('/x', { token: tokens.cara }))
    expect(over.status).toBe(429)
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0)

    // Another member, and the sync bucket, are counted on their own.
    expect((await call(crewRequest('/x', { token: tokens.eve }))).status).toBe(200)

    expect(
      (await sync({ request: crewRequest('/s', { token: tokens.cara }), params: {} })).status,
    ).toBe(200)
  })

  test('an account the sign-in provider no longer has is 401', async () => {
    await refused(await call(crewRequest('/x', { token: tokens.gone })), 401, 'unauthorized')
  })

  test('someone without the portal’s role is 403, a teammate included', async () => {
    await refused(await call(crewRequest('/x', { token: tokens.dan })), 403, 'forbidden')
    await refused(await call(crewRequest('/x', { token: tokens.olive })), 403, 'forbidden')
  })

  test('the role with no roster record, an inactive one, or two that name the login is 403', async () => {
    await refused(await call(crewRequest('/x', { token: tokens.nemo })), 403, 'forbidden')
    await refused(await call(crewRequest('/x', { token: tokens.cole })), 403, 'forbidden')
    await refused(await call(crewRequest('/x', { token: tokens.dup })), 403, 'forbidden')
    expect(ran).toBe(0)
  })

  test('a route naming a portal the config does not have is a bug, answered as one', async () => {
    const route = portalRoute('nowhere', 'test.nowhere', () => Effect.succeed(new Response('no')))
    const original = console.error
    console.error = () => undefined

    try {
      const response = await route({
        request: crewRequest('/x', { token: tokens.cara }),
        params: {},
      })

      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ error: 'server_error' })
    } finally {
      console.error = original
    }
  })
})

describe('the identity', () => {
  test('is looked up once a minute per person, however many requests arrive at once', async () => {
    let lookups = 0
    const { Auth } = await import('../../src/server/runtime/auth')
    const { Layer } = await import('effect')

    await installWorld({
      auth: Layer.succeed(
        Auth,
        Auth.of({
          getUser: (id) =>
            Effect.sync(() => {
              lookups++
              return { ...users.cara, id }
            }).pipe(Effect.delay('20 millis')),
          listUsers: Effect.succeed([]),
          accountToken: () => Effect.succeed(null),
        }),
      ),
    })

    const answers = await Promise.all(
      Array.from({ length: 5 }, () => call(crewRequest('/x', { token: tokens.cara }))),
    )

    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 200])
    await call(crewRequest('/x', { token: tokens.cara }))
    expect(lookups).toBe(1)
  })
})
