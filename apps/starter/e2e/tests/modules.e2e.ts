import { expect, type Page, test } from '@playwright/test'

// The example Approvals module (examples/modules/approvals) in a running app: the
// modules server's Spool uses it, set to approve deals (e2e/spool.server.ts), and
// its browser half is listed in e2e/spool.ui.tsx. Each of its slots is drawn where
// the framework puts it, and its panels get their data from its server functions.

const slot = (page: Page, name: string) => page.locator(`[data-slot="${name}"]`)

/** Runs one of a record's actions from its More actions menu. */
async function action(page: Page, label: string) {
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('button', { name: label, exact: true }).click()
}

/** A seeded deal's page, from the deals board. */
async function openDeal(page: Page, title: string) {
  await page.goto('/deals')
  await page.getByRole('link', { name: new RegExp(`^${title}`) }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

test('its sidebar link, Home panel and record panel are each drawn, with what its server functions answer', async ({
  page,
}) => {
  await page.goto('/')

  const link = slot(page, 'sidebar:queue')
  await expect(link).toHaveText('Approvals')
  await expect(link).toHaveAttribute('href', '/approvals')

  const home = slot(page, 'home:waiting')
  await expect(home.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible()
  await expect(home).toContainText('Nothing is waiting.')

  await openDeal(page, 'Globex pilot')
  const panel = slot(page, 'record:decisions')
  await expect(panel.getByRole('heading', { name: 'Approval' })).toBeVisible()
  await expect(panel).toContainText('No decision yet.')
})

test('a request made from a deal is waiting on Home, and its decision shows on the deal', async ({
  page,
}) => {
  await openDeal(page, 'Globex expansion')
  await action(page, 'Request approval')
  await expect(page.getByText('Sent for approval', { exact: false }).first()).toBeVisible()

  await page.goto('/')
  const waiting = slot(page, 'home:waiting').getByRole('link')
  await expect(waiting).toHaveCount(1)
  await waiting.click()

  await expect(
    page.getByRole('heading', { level: 1, name: 'Approve Globex expansion' }),
  ).toBeVisible()

  await action(page, 'Approve')
  await expect(page.getByText('Approved').first()).toBeVisible()

  await openDeal(page, 'Globex expansion')
  await expect(slot(page, 'record:decisions')).toContainText('approved on')

  await page.goto('/')
  await expect(slot(page, 'home:waiting')).toContainText('Nothing is waiting.')
})

test('the record panel is only on the approved object’s pages', async ({ page }) => {
  await page.goto('/contacts')
  await page.getByRole('link', { name: 'Ada Lovelace', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeVisible()
  await expect(slot(page, 'record:decisions')).toHaveCount(0)
})
