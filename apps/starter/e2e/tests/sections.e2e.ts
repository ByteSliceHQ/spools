/**
 * Record page sections, in a browser: the Tags record page in sections, and a
 * role that sees it its own way (e2e/sections.ts). The person everyone is
 * signed in as holds no role. Tess Teammate holds `tagger`, which opens Style
 * and leaves People off; a test is Tess by the `e2e_as` cookie
 * (e2e/spool.server.ts).
 */
import { type BrowserContext, expect, type Page, test } from '@playwright/test'

import { TESS } from '../sections'
import { SEEDED_TAGS } from '../tags'

async function asTess(context: BrowserContext) {
  await context.addCookies([
    { name: 'e2e_as', value: TESS, url: String(test.info().project.use.baseURL) },
  ])
}

/** The page of the tag nothing holds, found from the list of tags (there are more than a page of them). */
async function openTag(page: Page) {
  await page.goto('/tags')
  await page.getByRole('combobox', { name: /^Search or filter/ }).fill(SEEDED_TAGS.newsletter)
  await page.getByRole('link', { name: SEEDED_TAGS.newsletter, exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: SEEDED_TAGS.newsletter })).toBeVisible()
}

/** A section's header on the record page, by its label. */
const header = (page: Page, label: string) =>
  page
    .getByRole('main')
    .getByRole('complementary')
    .getByRole('button', { name: label, exact: true })

test('someone with no role sees every section as the config starts it', async ({ page }) => {
  await openTag(page)

  await expect(header(page, 'Style')).toHaveAttribute('aria-expanded', 'true')
  await expect(header(page, 'People')).toHaveAttribute('aria-expanded', 'true')
  await expect(header(page, 'More details')).toHaveAttribute('aria-expanded', 'false')
})

test('a role opens its sections and leaves off the ones it hides', async ({ page }) => {
  await asTess(page.context())
  await openTag(page)

  await expect(header(page, 'Style')).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('[data-guide="field:colour"]')).toBeVisible()
  // Hidden from the role: no header, and none of its fields.
  await expect(header(page, 'People')).toHaveCount(0)
  await expect(page.locator('[data-guide="field:contacts"]')).toHaveCount(0)
  // Not one of the role's: collapsed, and its fields not drawn.
  await expect(header(page, 'More details')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('[data-guide="field:notes"]')).toHaveCount(0)
})

test('a section opened from the keyboard stays open after a reload', async ({ page }) => {
  await asTess(page.context())
  await openTag(page)

  const more = header(page, 'More details')
  await more.focus()
  await page.keyboard.press('Enter')
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('[data-guide="field:notes"]')).toBeVisible()

  await page.reload()

  await expect(header(page, 'More details')).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('[data-guide="field:notes"]')).toBeVisible()
  // A toggle never brings back what the role leaves off.
  await expect(header(page, 'People')).toHaveCount(0)
})
