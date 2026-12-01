import { describe, expect, test } from 'bun:test'

import { keyring, kidOf } from '../../src/adapters/auth/clerk/keyring'

// Portal tokens checked with Clerk: a made-up token never makes the server call
// Clerk more than once a refresh, however many arrive (keyring.ts).

/** A JWT's header: what the keyring reads of a token. */
type JwtHeader = { readonly alg: string; readonly kid?: string }

const jwt = (head: JwtHeader) =>
  `${Buffer.from(JSON.stringify(head)).toString('base64url')}.e30.sig`

describe('the key id of a token', () => {
  test('is read from a JWT header, and is null for anything else', () => {
    expect(kidOf(jwt({ alg: 'RS256', kid: 'ins_key_1' }))).toBe('ins_key_1')
    expect(kidOf(jwt({ alg: 'RS256' }))).toBeNull()
    expect(kidOf('not-a-token')).toBeNull()
    expect(kidOf('a.b')).toBeNull()
    expect(kidOf('%%%.e30.sig')).toBeNull()
  })
})

describe('the keys known', () => {
  test('a flood of made-up key ids costs one fetch a refresh, and a known one none', async () => {
    let fetched = 0
    let clock = 0

    const ring = keyring(
      async () => {
        fetched++
        return ['ins_key_1']
      },
      { refreshMs: 60_000, now: () => clock },
    )

    const flood = await Promise.all(
      Array.from({ length: 100 }, (_, i) => ring.knows(`made-up-${i}`)),
    )

    expect(flood.every((known) => !known)).toBe(true)
    expect(fetched).toBe(1)

    expect(await ring.knows('ins_key_1')).toBe(true)
    expect(await ring.knows('made-up-again')).toBe(false)
    expect(fetched).toBe(1)

    // A key rotated in at Clerk is picked up once the wait has passed.
    clock += 60_001
    expect(await ring.knows('made-up-later')).toBe(false)
    expect(fetched).toBe(2)
  })

  test('a Clerk that can’t be asked is asked again only after the wait', async () => {
    let fetched = 0
    let clock = 0

    const ring = keyring(
      async () => {
        fetched++
        throw new Error('down')
      },
      { refreshMs: 60_000, now: () => clock },
    )

    expect(await ring.knows('k')).toBe(false)
    expect(await ring.knows('k')).toBe(false)
    expect(fetched).toBe(1)
    clock += 60_001
    expect(await ring.knows('k')).toBe(false)
    expect(fetched).toBe(2)
  })
})
