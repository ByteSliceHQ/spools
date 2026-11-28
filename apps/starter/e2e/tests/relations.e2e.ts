import { readFile } from 'node:fs/promises'

import { expect, type Locator, type Page, test } from '@playwright/test'

import { SEEDED_TAGS, topic } from '../tags'
import { detail, openRecord, timeline, unique } from './app'

// Many-to-many relations, on the tags the harness adds to the starter (e2e/tags.ts):
// a contact has many tags and a tag lists its contacts, and a company has many tags.

const row = (page: Page, title: string) =>
  page.getByRole('table').getByRole('row').filter({ hasText: title })

/** The cell of a row under a column, found by the column's heading. */
async function cell(page: Page, title: string, column: string): Promise<Locator> {
  const headings = page.getByRole('table').getByRole('columnheader')
  await expect(headings.filter({ hasText: column })).toHaveCount(1)
  const names = await headings.allInnerTexts()
  const at = names.findIndex((name) => name.trim().endsWith(column))
  return row(page, title).getByRole('cell').nth(at)
}

/** The search a relations field opens, and the tags it lists. */
const tagSearch = (page: Page) => page.getByRole('combobox', { name: 'Search tags' })

const tagOption = (page: Page, name: string) =>
  page.getByRole('listbox', { name: 'tags' }).getByRole('option', { name, exact: true })

/** Finds a tag in the open search, and ticks or unticks it. */
async function toggleTag(page: Page, name: string) {
  await tagSearch(page).fill(name)
  await tagOption(page, name).click()
}

/** One list of an object, narrowed to the records whose searchable fields have this text. */
async function find(page: Page, list: string, text: string) {
  await page.goto(list)
  await page.getByRole('combobox', { name: /^Search or filter/ }).fill(text)
}

test('a company created from the page of a tag holds that tag', async ({ page }) => {
  const name = unique('Tagged Trading')

  await find(page, '/tags', SEEDED_TAGS.partner)
  await page.getByRole('link', { name: SEEDED_TAGS.partner, exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: SEEDED_TAGS.partner })).toBeVisible()

  // The companies that hold this tag, which has no field of its own for them.
  await page
    .getByRole('main')
    .getByRole('link', { name: /^Companies \d+$/ })
    .click()

  await expect(page.getByRole('main').getByRole('link', { name: /^Initech/ })).toBeVisible()
  await page.getByRole('button', { name: 'New company', exact: true }).click()

  // The form starts with the tag it was opened from.
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: `Remove ${SEEDED_TAGS.partner}` })).toBeVisible()
  await dialog.getByRole('textbox', { name: /^Name/ }).fill(name)
  await dialog.getByRole('button', { name: 'Create company' }).click()

  await expect(dialog).toBeHidden()

  await expect(
    page.getByRole('main').getByRole('link', { name: new RegExp(`^${name}`) }),
  ).toBeVisible()

  // Asked for again, the tag still lists it, and the company says which tag it holds.
  await page.reload()

  await page
    .getByRole('main')
    .getByRole('link', { name: new RegExp(`^${name}`) })
    .click()

  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  await expect(detail(page, 'Tags').getByRole('link')).toHaveText([SEEDED_TAGS.partner])
})

test('tags chosen and taken away in the form of a new contact are the ones it is created with', async ({
  page,
}) => {
  const name = unique('Tessa Tagged')

  await page.goto('/contacts')
  await page.getByRole('button', { name: 'New Contact', exact: true }).click()

  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: /^Name/ }).fill(name)
  await dialog.getByRole('button', { name: 'Tags', exact: true }).click()

  // The search stays open while tags are ticked.
  await toggleTag(page, SEEDED_TAGS.newsletter)
  await toggleTag(page, SEEDED_TAGS.partner)
  await toggleTag(page, topic(7))
  await expect(tagOption(page, topic(7))).toHaveAttribute('aria-selected', 'true')

  // One is unticked in the search, and one taken away by its own button.
  await toggleTag(page, SEEDED_TAGS.partner)
  await expect(tagOption(page, SEEDED_TAGS.partner)).toHaveAttribute('aria-selected', 'false')
  await tagSearch(page).press('Escape')
  await dialog.getByRole('button', { name: `Remove ${topic(7)}` }).click()

  await expect(dialog.getByRole('button', { name: /^Remove / })).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Create contact' }).click()
  await expect(dialog).toBeHidden()

  const tags = await cell(page, name, 'Tags')
  await expect(tags.getByRole('link')).toHaveText([SEEDED_TAGS.newsletter])

  // From the other side: the tag lists the contact.
  await tags.getByRole('link', { name: SEEDED_TAGS.newsletter }).click()

  await expect(page.getByRole('heading', { level: 1, name: SEEDED_TAGS.newsletter })).toBeVisible()
  await expect(detail(page, 'Contacts').getByRole('link', { name })).toBeVisible()
})

test('a list cell links and lets go of tags one at a time, and the timeline records each', async ({
  page,
}) => {
  await page.goto('/contacts')
  const tags = await cell(page, 'Alan Turing', 'Tags')
  await tags.getByRole('button').click()

  await toggleTag(page, SEEDED_TAGS.newsletter)
  await expect(tags.getByRole('link')).toHaveText([SEEDED_TAGS.newsletter])

  // The search is still open: the next one is ticked without opening it again.
  await toggleTag(page, SEEDED_TAGS.partner)
  await expect(tags.getByRole('link')).toHaveText([SEEDED_TAGS.newsletter, SEEDED_TAGS.partner])

  await toggleTag(page, SEEDED_TAGS.newsletter)
  await expect(tags.getByRole('link')).toHaveText([SEEDED_TAGS.partner])
  await tagSearch(page).press('Escape')

  await page.reload()

  await expect((await cell(page, 'Alan Turing', 'Tags')).getByRole('link')).toHaveText([
    SEEDED_TAGS.partner,
  ])

  await page.getByRole('link', { name: 'Alan Turing', exact: true }).click()

  for (const line of [
    `Dev User added Tags: ${SEEDED_TAGS.newsletter}`,
    `Dev User added Tags: ${SEEDED_TAGS.partner}`,
    `Dev User removed Tags: ${SEEDED_TAGS.newsletter}`,
  ]) {
    await expect(timeline(page).filter({ hasText: line })).toBeVisible()
  }
})

test('a contact with more tags than its row shows can have one of the others let go', async ({
  page,
}) => {
  const [beyond, last] = [topic(SEEDED_TAGS.shown + 1), topic(SEEDED_TAGS.topics)]

  await openRecord(page, '/contacts', SEEDED_TAGS.crowded)

  // The record brings its first hundred, and says how many more there are.
  const held = SEEDED_TAGS.topics - SEEDED_TAGS.shown
  await expect(detail(page, 'Tags').getByRole('link')).toHaveCount(SEEDED_TAGS.shown)
  await expect(detail(page, 'Tags').getByRole('link', { name: last })).toHaveCount(0)
  await expect(detail(page, 'Tags')).toContainText(`+${held} more`)

  await page.goto('/contacts')
  const tags = await cell(page, SEEDED_TAGS.crowded, 'Tags')
  // A cell this full is links from edge to edge, so it is opened from the keyboard.
  await tags.getByRole('button').press('Enter')

  // Tags the row does not show are ticked all the same, once the server has said they are held.
  await tagSearch(page).fill('Topic 10')
  await expect(tagOption(page, topic(SEEDED_TAGS.shown))).toHaveAttribute('aria-selected', 'true')
  await expect(tagOption(page, beyond)).toHaveAttribute('aria-selected', 'true')
  await expect(tagOption(page, last)).toHaveAttribute('aria-selected', 'true')

  await tagOption(page, last).click()
  await expect(tagOption(page, last)).toHaveAttribute('aria-selected', 'false')
  await expect(tagOption(page, beyond)).toHaveAttribute('aria-selected', 'true')
  await tagSearch(page).press('Escape')

  // One fewer beyond the hundred, and the tag that was let go no longer lists the contact.
  await openRecord(page, '/contacts', SEEDED_TAGS.crowded)
  await expect(detail(page, 'Tags')).toContainText(`+${held - 1} more`)

  await find(page, '/tags', last)
  await expect(row(page, last)).toHaveCount(1)
  await expect(row(page, last).getByRole('link', { name: SEEDED_TAGS.crowded })).toHaveCount(0)
  await find(page, '/tags', beyond)
  await expect(row(page, beyond).getByRole('link', { name: SEEDED_TAGS.crowded })).toBeVisible()
})

test('a list is filtered by the tags its records hold, and the filter is in the address', async ({
  page,
}) => {
  const table = page.getByRole('table')
  const listed = (name: string) => table.getByRole('link', { name, exact: true })

  await page.goto('/contacts')
  await page.getByRole('button', { name: 'Filter', exact: true }).click()

  await page
    .getByRole('dialog', { name: 'Filter by' })
    .getByRole('button', { name: 'Tags' })
    .click()

  const filter = page.getByRole('dialog', { name: 'Filter by Tags' })
  await expect(filter.getByRole('combobox', { name: 'Operator' })).toHaveValue('anyOf')
  await toggleTag(page, SEEDED_TAGS.vip)
  await filter.getByRole('button', { name: 'Add filter' }).click()

  await expect(page.getByRole('button', { name: 'Tags has any of VIP', exact: true })).toBeVisible()
  await expect(listed('Ada Lovelace')).toBeVisible()
  await expect(listed('Grace Hopper')).toBeVisible()
  await expect(listed('Alan Turing')).toHaveCount(0)
  await expect(listed(SEEDED_TAGS.crowded)).toHaveCount(0)

  // The address carries the filter: opened again, the list is the same.
  expect(new URL(page.url()).searchParams.get('f')).toContain('anyOf')
  await page.reload()
  await expect(listed('Grace Hopper')).toBeVisible()
  await expect(listed('Alan Turing')).toHaveCount(0)

  // The other way round.
  await page.getByRole('button', { name: 'Tags has any of VIP', exact: true }).click()
  await filter.getByRole('combobox', { name: 'Operator' }).selectOption('has none of')
  await filter.getByRole('button', { name: 'Done', exact: true }).click()

  await expect(
    page.getByRole('button', { name: 'Tags has none of VIP', exact: true }),
  ).toBeVisible()

  await expect(listed('Alan Turing')).toBeVisible()
  await expect(listed('Ada Lovelace')).toHaveCount(0)
})

test('contacts exported with their tags import again with the same tags', async ({ page }) => {
  const mark = unique('copy')

  await page.goto('/contacts')
  await expect(page.getByRole('table').getByRole('link', { name: 'Ada Lovelace' })).toBeVisible()
  await page.getByRole('button', { name: 'Import / Export' }).click()

  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export what is shown as CSV' }).click()
  const csv = await readFile(await (await downloading).path(), 'utf8')

  // One cell holds a record's tags, by name: Ada's two, and all of the crowded contact's.
  const lines = csv.split('\n')
  const ada = lines.find((line) => line.includes('Ada Lovelace'))
  const crowded = lines.find((line) => line.includes(SEEDED_TAGS.crowded))
  expect(ada).toContain(`${SEEDED_TAGS.partner}; ${SEEDED_TAGS.vip}`)
  const exported = crowded?.match(/Topic \d{3}/g) ?? []
  expect(exported.length).toBeGreaterThan(SEEDED_TAGS.shown)

  // The same file under other names: new contacts, who should hold what the old ones do.
  const renamed = [lines[0], ada, crowded]
    .join('\n')
    .replace('Ada Lovelace', `Ada ${mark}`)
    .replace(SEEDED_TAGS.crowded, `Katherine ${mark}`)

  await page.getByRole('button', { name: 'Import / Export' }).click()
  await page.getByRole('button', { name: 'Import CSV' }).click()

  const dialog = page.getByRole('dialog')

  await dialog
    .getByLabel('CSV file')
    .setInputFiles({ name: 'contacts.csv', mimeType: 'text/csv', buffer: Buffer.from(renamed) })

  await expect(dialog.getByText('2 rows to import')).toBeVisible()
  await dialog.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(dialog.getByText('Imported 2 contacts.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Done' }).click()

  await page.reload()

  await expect((await cell(page, `Ada ${mark}`, 'Tags')).getByRole('link')).toHaveText([
    SEEDED_TAGS.partner,
    SEEDED_TAGS.vip,
  ])

  await page.getByRole('link', { name: `Katherine ${mark}`, exact: true }).click()

  await expect(detail(page, 'Tags').getByRole('link')).toHaveCount(SEEDED_TAGS.shown)
  await expect(detail(page, 'Tags')).toContainText(`+${exported.length - SEEDED_TAGS.shown} more`)
})
