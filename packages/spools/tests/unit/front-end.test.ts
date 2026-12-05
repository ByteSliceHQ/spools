import { expect, test } from 'bun:test'

import { pageAddress } from '../../src/server/front-end'

test('with nothing said, a front end’s pages are on the server’s own origin', () => {
  expect(pageAddress({}, 'signIn')).toBe('/sign-in')
  expect(pageAddress({}, 'integrations', { connected: 'abc' })).toBe('/integrations?connected=abc')
  expect(pageAddress({}, 'unsubscribe', { t: 'a b' })).toBe('/unsubscribe?t=a+b')
})

test('a front end elsewhere has its pages at its own origin, with the paths it names', () => {
  const frontEnd = {
    url: 'https://app.acme.com/',
    signIn: '/login',
    integrations: 'settings/accounts',
  }

  expect(pageAddress(frontEnd, 'signIn')).toBe('https://app.acme.com/login')

  expect(pageAddress(frontEnd, 'integrations', { error: 'No & thanks' })).toBe(
    'https://app.acme.com/settings/accounts?error=No+%26+thanks',
  )

  expect(pageAddress(frontEnd, 'unsubscribe')).toBe('https://app.acme.com/unsubscribe')
})

test('a page given as a whole address is used as it is', () => {
  expect(
    pageAddress({ url: 'https://app.acme.com', signIn: 'https://id.acme.com/in' }, 'signIn'),
  ).toBe('https://id.acme.com/in')
})
