import { expect, test } from 'bun:test'

import { bearerToken, trustedHops } from '../../src/server/callers'

// The pieces that say who is calling an app's own endpoint (src/server/callers.ts).

test('TRUST_PROXY is digits, 1 to 10, and anything else is no address', () => {
  expect([' 2 ', '1', '10'].map(trustedHops)).toEqual([2, 1, 10])

  for (const value of [undefined, '', '0', '11', '1abc', '-1', '1e1', '1.5', 'yes', '0x1']) {
    expect(trustedHops(value)).toBe(0)
  }
})

test('a bearer token is one word after "Bearer", any case', () => {
  expect(bearerToken(new Headers({ authorization: 'bearer abc' }))).toBe('abc')
  expect(bearerToken(new Headers({ authorization: 'Bearer  abc ' }))).toBe('abc')
  expect(bearerToken(new Headers({ authorization: 'Bearer' }))).toBeNull()
})
