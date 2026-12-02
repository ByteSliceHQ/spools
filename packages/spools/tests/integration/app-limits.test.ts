import { beforeEach, describe, expect, test } from 'bun:test'

import { Effect } from 'effect'

import * as api from '../../src/server/extension-api'
import { RateLimiter } from '../../src/server/runtime/rate-limit'
import { run } from '../../src/testing/run'
import { doorWorld, installWorld, users } from './door-world'

// An app's own rate limits through `@swirls/spools/extensions`: counted by the Spool's
// RateLimiter, apart from the framework's buckets.

doorWorld()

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
    // A framework bucket's name, given by the app: its own counter, not the framework's.
    expect((await api.consumeLimit('staff:uploads', users.ada.id, 3, day)).allowed).toBe(true)

    const framework = await run(
      Effect.flatMap(RateLimiter, (limiter) =>
        limiter.consume('staff:uploads', users.ada.id, 1, day),
      ),
    )

    expect(framework.allowed).toBe(true)
  })
})
