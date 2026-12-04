import { expect, type Page, test } from '@playwright/test'

// A Spool with the interface serves the HTTP API too (src/routes/api/v1.ts and v1.$.ts),
// which is what a page of an app's own design calls.

test('the API lists its operations and describes itself', async ({ request }) => {
  const list = await request.get('/api/v1')
  expect(list.status()).toBe(200)

  expect(await list.text()).toContain('"name":"records.list"')

  const described = await request.get('/api/v1/openapi.json')
  expect(await described.text()).toMatch(/"openapi":"3\.1/)
})

/** Asks the API from the page itself, as a script on this site would. */
const call = (page: Page, name: string, body: string) =>
  page.evaluate(
    async (sent) => {
      const response = await fetch(`/api/v1/${sent.name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: sent.body,
      })

      return { status: response.status, body: await response.text() }
    },
    { name, body },
  )

test('a page of this site reads and changes records through it, as whoever is signed in', async ({
  page,
}) => {
  await page.goto('/contacts')

  const made = await call(
    page,
    'records.create',
    JSON.stringify({ objectKey: 'contacts', values: { name: 'Through The Api' } }),
  )

  const listed = await call(
    page,
    'records.list',
    JSON.stringify({ objectKey: 'contacts', q: 'Through The Api' }),
  )

  expect(made.status).toBe(200)
  expect(listed.status).toBe(200)
  expect(listed.body).toContain('Through The Api')
})

test('a request from another site is refused before anything runs', async ({ request }) => {
  const response = await request.post('/api/v1/records.list', {
    headers: { 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
    data: { objectKey: 'contacts' },
  })

  expect(response.status()).toBe(403)
  expect(await response.text()).toContain('"code":"cross_site"')
})
