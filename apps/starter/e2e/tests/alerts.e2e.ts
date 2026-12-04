/**
 * Alerts, in a browser: the CRM says what is happening in one place, over the
 * page. A layout raises one with `@Alert`, an app's own component with
 * `useAlerts` (e2e/spool.ui.tsx), the CRM's own parts when a save is refused
 * or an action ends, and the app hears every one of them (`onAlert`).
 */
import { type BrowserContext, expect, type Page, test } from '@playwright/test'

import { TESS } from '../sections'

const alerts = (page: Page) => page.locator('[data-alerts]')

const heard = (page: Page) =>
  page.evaluate(() => (document.documentElement.dataset['alertsHeard'] ?? '').split('\n'))

async function asTess(context: BrowserContext) {
  await context.addCookies([
    { name: 'e2e_as', value: TESS, url: String(test.info().project.use.baseURL) },
  ])
}

test("a layout's button raises an alert, the app hears it, and it can be dismissed", async ({
  page,
}) => {
  await page.goto('/pages/pipeline')
  await expect(alerts(page).getByRole('status')).toHaveCount(0)

  await page.getByRole('main').getByRole('button', { name: 'Check in' }).click()

  const alert = alerts(page).locator('[data-alert="success"]')

  await expect(alert).toHaveText('Pipeline checked')
  expect(await heard(page)).toEqual(['success: Pipeline checked'])

  await alert.getByRole('button', { name: 'Dismiss' }).click()
  await expect(alert).toHaveCount(0)
  await expect(page.locator('[data-layout="errors"]')).toHaveCount(0)
})

test("an app's own component says work is going on, then how it ended, in one alert", async ({
  page,
}) => {
  await page.goto('/pages/pipeline')
  await page.locator('[data-own="nudge"]').click()

  await expect(alerts(page).locator('[data-alert="working"]')).toHaveText('Nudging the team')
  await expect(alerts(page).locator('[data-alert="success"]')).toHaveText('Nudged 3 people')
  // The one alert changed: there were never two.
  await expect(alerts(page).locator('[data-alert]')).toHaveCount(1)
  expect(await heard(page)).toEqual(['working: Nudging the team', 'success: Nudged 3 people'])
})

test('a field the server will not save says so, by name, and stays until dismissed', async ({
  page,
}) => {
  await asTess(page.context())

  // A seeded deal: the save is refused, so nothing of it changes (and the board's counts stay as deals.e2e.ts expects).
  await page.goto('/pages/pipeline')

  await page
    .getByRole('main')
    .getByRole('link', { name: /Globex expansion/ })
    .first()
    .click()

  const value = page.locator('[data-guide="field:value"]')

  await expect(value).toBeVisible()

  // The save never arrives.
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )

  await value.getByRole('button').click()
  await value.getByRole('spinbutton').fill('4200')
  await page.keyboard.press('Enter')

  const alert = alerts(page).getByRole('alert')

  await expect(alert).toContainText('Value was not saved')
  // Longer than an alert that goes on its own is up for.
  await page.waitForTimeout(5500)
  await expect(alert).toBeVisible()

  await alert.getByRole('button', { name: 'Dismiss' }).click()
  await expect(alert).toHaveCount(0)
})

test('an alert that stays leaves a button at the bottom of the page within reach', async ({
  page,
}) => {
  // Shorter than the page, so the button is held at the foot of the window, as a pinned panel's is.
  const height = 560

  await page.setViewportSize({ width: 1280, height })
  await page.goto('/pages/pipeline')

  const signOff = page.locator('[data-own="sign-off"]')
  const box = await signOff.boundingBox()

  expect(box && height - (box.y + box.height)).toBeLessThan(80)

  await signOff.click()

  const alert = alerts(page).getByRole('alert')

  await expect(alert).toContainText('Not signed off')

  // Pressed again with the alert still up: nothing of the alert is over it.
  await signOff.click({ timeout: 3000 })
  await expect(signOff).toHaveAttribute('data-tries', '2')
  await expect(alert).toHaveCount(2)

  // Nor over the last of the list above it.
  await page.getByRole('main').getByRole('link').last().click({ timeout: 3000, trial: true })
})
