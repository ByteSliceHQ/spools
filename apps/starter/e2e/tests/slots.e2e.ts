import { expect, test } from '@playwright/test'

// The browser half of the example Approvals module is in the one build every
// server of these tests serves (e2e/spool.ui.tsx), and this server's Spool
// doesn't use the module: its sidebar link and Home panel name an object this
// Spool hasn't, and its record panel is for an object with an Approval field.
// None of them is drawn (modules.e2e.ts sees them where the module is used).

test('a module whose server half the Spool does not use draws nothing', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('[data-slot]')).toHaveCount(0)

  await page.goto('/deals')
  await page.getByRole('link', { name: /^Globex pilot/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Globex pilot' })).toBeVisible()
  await expect(page.locator('[data-slot]')).toHaveCount(0)
})
