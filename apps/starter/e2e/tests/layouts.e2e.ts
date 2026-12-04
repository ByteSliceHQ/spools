/**
 * Layouts, in a browser (e2e/layouts.ts): a page of the Spool's own at
 * /pages/pipeline, and the deal's record page laid out as its story for the
 * `tagger` role. The person everyone is signed in as holds no role and keeps
 * the classic page; a test is Tess Teammate, who holds it, by the `e2e_as`
 * cookie (e2e/spool.server.ts).
 */
import { type BrowserContext, expect, type Page, test } from '@playwright/test'

import { TESS } from '../sections'
import { unique } from './app'

async function asTess(context: BrowserContext) {
  await context.addCookies([
    { name: 'e2e_as', value: TESS, url: String(test.info().project.use.baseURL) },
  ])
}

const main = (page: Page) => page.getByRole('main')

/** A deal of this test's own, made with the page's own "New deal" button. */
async function newDeal(page: Page, title: string) {
  await page.goto('/pages/pipeline')
  await main(page).getByRole('button', { name: 'New deal' }).click()

  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title').fill(title)
  await dialog.getByRole('button', { name: 'Create deal' }).click()
  await expect(dialog).toBeHidden()
}

test("a page of the Spool's own is in the sidebar, and draws the kit and the app's own component", async ({
  page,
}) => {
  await page.goto('/')

  // `ui.nav.order` lists it right under Home, before the CRM's own pages.
  const links = await page.getByRole('navigation').getByRole('link').allInnerTexts()
  expect(links.slice(0, 3).map((text) => text.trim())).toEqual(['Home', 'Pipeline', 'Tasks'])

  await page.getByRole('navigation').getByRole('link', { name: 'Pipeline', exact: true }).click()

  await expect(page).toHaveURL(/\/pages\/pipeline$/)
  await expect(main(page).getByRole('link', { name: /Globex expansion/ })).toBeVisible()
  await expect(main(page).getByRole('link', { name: /Globex pilot/ })).toBeVisible()
  // The app's own component (e2e/spool.ui.tsx), given what a Query counted.
  await expect(page.locator('[data-own="deal-count"]')).toContainText(/\d+ deals in all/)
  await expect(page.locator('[data-layout="errors"]')).toHaveCount(0)
})

test('a record made from the page is on it at once, and typing searches', async ({ page }) => {
  const title = unique('Layout deal')
  await newDeal(page, title)

  // The page read its queries again: nobody reloaded it.
  await expect(main(page).getByRole('link', { name: new RegExp(title) })).toBeVisible()

  await page.getByRole('searchbox', { name: 'Search deals' }).fill(title)
  await expect(main(page).getByRole('link', { name: /Globex pilot/ })).toHaveCount(0)
  await expect(main(page).getByRole('link', { name: new RegExp(title) })).toBeVisible()

  await page.getByRole('searchbox', { name: 'Search deals' }).fill('no deal is called this')
  await expect(main(page).getByText('No deals match.')).toBeVisible()
})

test('a summary counts every deal by stage, and a stage opens to its deals', async ({ page }) => {
  await page.goto('/pages/pipeline')

  const funnel = page.locator('[data-layout="funnel"]')
  const won = funnel.locator('[data-value="won"]')

  // Every option of the field has its place, in the config's order.
  await expect(funnel.locator('[data-layout="funnel-group"]').first()).toContainText('Discovery')
  await expect(won).toContainText('Won')

  await won.getByRole('button').click()
  await won.getByRole('link', { name: /Globex pilot/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Globex pilot' })).toBeVisible()

  // The tile is a link to the list it counts.
  await page.goto('/pages/pipeline')

  await main(page)
    .getByRole('link', { name: /In all/ })
    .click()

  await expect(page).toHaveURL(/\/deals$/)
})

test('someone the record layout is not for keeps the classic page', async ({ page }) => {
  const title = unique('Classic deal')
  await newDeal(page, title)

  await main(page)
    .getByRole('link', { name: new RegExp(title) })
    .click()

  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await expect(page.locator('[data-guide="record-tabs"]')).toBeVisible()
  await expect(page.locator('[data-layout="stages"]')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Classic view' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Custom view' })).toHaveCount(0)
})

test('the role it is for gets the story, moves the deal along it, and can still open the classic page', async ({
  page,
}) => {
  await asTess(page.context())
  const title = unique('Story deal')
  await newDeal(page, title)

  await main(page)
    .getByRole('link', { name: new RegExp(title) })
    .click()

  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await expect(page.locator('[data-guide="record-tabs"]')).toHaveCount(0)

  const stages = page.locator('[data-layout="stages"]')
  await stages.getByRole('button', { name: 'Negotiation' }).click()

  // Saved, and the page read the record again: the step is the current one, and the timeline says so.
  await expect(stages.getByRole('button', { name: 'Negotiation' })).toHaveAttribute(
    'aria-current',
    'step',
  )

  await expect(main(page).getByText('changed Stage to Negotiation')).toBeVisible()

  // The line of steps follows the record: open, then closed once it is won, and stopped when lost.
  const steps = page.locator('[data-layout="steps"]')
  await expect(steps.getByRole('listitem').first()).toHaveAttribute('aria-current', 'step')
  await stages.getByRole('button', { name: 'Lost' }).click()
  await expect(steps).toContainText('This deal was lost.')
  await stages.getByRole('button', { name: 'Negotiation' }).click()
  await expect(steps).not.toContainText('This deal was lost.')

  // A field edited in place, as on the classic page.
  await page.locator('[data-guide="field:value"]').getByRole('button').click()
  await page.locator('[data-guide="field:value"]').getByRole('spinbutton').fill('4200')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-layout="header"]')).toContainText('$4,200.00')

  await page.reload()

  await expect(stages.getByRole('button', { name: 'Negotiation' })).toHaveAttribute(
    'aria-current',
    'step',
  )

  // The classic page is one click away, stays classic from tab to tab, and leads back.
  await page.getByRole('link', { name: 'Classic view' }).click()
  await expect(page.locator('[data-guide="record-tabs"]')).toBeVisible()
  await page.locator('[data-guide="tab:activity"]').click()
  await expect(page).toHaveURL(/view=classic/)
  await expect(page.locator('[data-layout="stages"]')).toHaveCount(0)

  await page.getByRole('link', { name: 'Custom view' }).click()
  await expect(stages).toBeVisible()
  await expect(page.locator('[data-layout="errors"]')).toHaveCount(0)
})

/** The text of what `selector` finds while `during` ran, sampled every animation frame, without repeats in a row. */
async function watched(page: Page, selector: string, during: () => Promise<void>) {
  await page.evaluate((watching) => {
    const seen: string[] = []

    const frame = () => {
      const text = document.querySelector(watching)?.textContent?.trim() ?? ''

      if (seen.at(-1) !== text) {
        seen.push(text)
        document.documentElement.dataset['seenByTest'] = seen.join('\n')
      }

      requestAnimationFrame(frame)
    }

    frame()
  }, selector)

  await during()

  const seen = await page.evaluate(() => document.documentElement.dataset['seenByTest'] ?? '')

  return seen.split('\n')
}

test('a change on a laid-out record page shows at once and never goes back to the old value, however slow the server', async ({
  page,
}) => {
  await asTess(page.context())
  const title = unique('Slow deal')
  await newDeal(page, title)

  await main(page)
    .getByRole('link', { name: new RegExp(title) })
    .click()

  const stages = page.locator('[data-layout="stages"]')

  await expect(stages.getByRole('button', { name: 'Discovery' })).toHaveAttribute(
    'aria-current',
    'step',
  )

  // From here every call of the server takes its time: the save, the page's read and the layout's.
  await page.route('**/_serverFn/**', async (route) => {
    await new Promise((done) => setTimeout(done, 400))
    await route.continue()
  })

  const stage = await watched(page, '[data-layout="stages"] [aria-current="step"]', async () => {
    await stages.getByRole('button', { name: 'Negotiation' }).click()
    await expect(main(page).getByText('changed Stage to Negotiation')).toBeVisible()
  })

  expect(stage).toEqual(['Discovery', 'Negotiation'])

  // A field typed in place: what was typed is there from the moment it is entered.
  const value = page.locator('[data-guide="field:value"]')
  await value.getByRole('button').click()
  await value.getByRole('spinbutton').fill('4200')

  const shown = await watched(page, '[data-guide="field:value"] dd', async () => {
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-layout="header"]')).toContainText('$4,200.00')
  })

  // The box it was typed in, then the amount: never the empty value the deal had before.
  expect(shown.filter((text) => text !== '')).toEqual(['$4,200.00'])
  expect(shown.at(-1)).toBe('$4,200.00')
  await expect(page.locator('[data-layout="errors"]')).toHaveCount(0)
})

test('a change the server refuses goes back to the old value and says why', async ({ page }) => {
  await asTess(page.context())
  const title = unique('Refused deal')
  await newDeal(page, title)

  await main(page)
    .getByRole('link', { name: new RegExp(title) })
    .click()

  const stages = page.locator('[data-layout="stages"]')

  await expect(stages.getByRole('button', { name: 'Discovery' })).toHaveAttribute(
    'aria-current',
    'step',
  )

  // The save never arrives.
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )

  await stages.getByRole('button', { name: 'Negotiation' }).click()

  // Said over the page, by the CRM's alerts (alerts.e2e.ts).
  await expect(page.locator('[data-alerts]').getByRole('alert')).toContainText(
    'Stage was not changed',
  )

  await expect(stages.getByRole('button', { name: 'Discovery' })).toHaveAttribute(
    'aria-current',
    'step',
  )
})
