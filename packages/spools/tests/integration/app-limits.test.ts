import { beforeEach, expect, test } from 'bun:test'

import { Effect } from 'effect'

import * as api from '../../src/server/extension-api'
import { portalRoute } from '../../src/server/handlers'
import { RateLimiter } from '../../src/server/runtime/rate-limit'
import { run } from '../../src/testing/run'
import { describe } from './portal-keys'
import { crewRequest, ids, installWorld, portalWorld, tokens } from './portal-world'

// An app's own rate limits through `@swirls/spools/extensions`: counted by the Spool's
// RateLimiter, apart from the framework's buckets, in and out of a portal member's request.

portalWorld()

beforeEach(async () => {
  await installWorld()
})

const minute = { max: 2, windowMs: 60_000 }

describe('an app’s own limit', () => {
  test('counts hits and amounts, and refuses past the limit with when to try again', async () => {
    const key = crypto.randomUUID()
    expect(await api.hitLimit('asks', key, minute)).toEqual({ allowed: true })
    expect(await api.hitLimit('asks', key, minute)).toEqual({ allowed: true })
    const third = await api.hitLimit('asks', key, minute)
    expect(third.allowed).toBe(false)

    expect((await api.consumeLimit('tokens', key, 2, minute)).allowed).toBe(true)
    expect((await api.consumeLimit('tokens', key, 1, minute)).allowed).toBe(false)

    await expect(api.consumeLimit('tokens', key, Number.NaN, minute)).rejects.toThrow()
    await expect(api.hitLimit('', key, minute)).rejects.toThrow()
  })

  test('never adds to or empties a framework bucket of the same name', async () => {
    const day = { max: 3, windowMs: 86_400_000 }
    // The bucket a portal counts uploads in, named by the app: its own counter, not the portal's.
    expect((await api.consumeLimit('portal:crew:uploads', ids.cara, 3, day)).allowed).toBe(true)

    const portals = await run(
      Effect.flatMap(RateLimiter, (limiter) =>
        limiter.consume('portal:crew:uploads', ids.cara, 1, day),
      ),
    )

    expect(portals.allowed).toBe(true)
  })

  test('works in a portal member’s request', async () => {
    const key = crypto.randomUUID()

    const route = portalRoute('crew', 'test.limits', async ({ member }) =>
      Response.json(await api.hitLimit('asks', `${member.id}:${key}`, minute)),
    )

    const answer = await route({
      request: crewRequest('/limits', { token: tokens.cara, method: 'POST', body: {} }),
      params: {},
    })

    expect(await answer.json()).toEqual({ allowed: true })
  })
})
