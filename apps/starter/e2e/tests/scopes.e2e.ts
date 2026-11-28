/**
 * Record scopes, in a browser: the starter with `scopes` laid over its config
 * (e2e/scoped.ts), seeded with a company, a contact and a deal in each of two
 * branches (e2e/seed-scoped.ts). Every North record has "Alder" in its name and
 * every South one "Birch", so a leak is a South word on a page a North person
 * was given.
 *
 * The server signs everyone in as head office (Hana). A test is someone else by
 * the `e2e_as` cookie (e2e/spool.server.ts):
 *
 *   nora   holds North, and may write      ned    holds North, read-only
 *   sam    holds South, and may write      otto   holds nothing
 */
import { type BrowserContext, expect, type Page, test } from '@playwright/test'

import { detail, unique } from './app'

type Who = 'hana' | 'nora' | 'ned' | 'sam' | 'otto'

/** Every word a South record, note or task holds. A North person's page must hold none. */
const SOUTH = /Birch|Sofia|southsecret|Southport/i

const origin = () => String(test.info().project.use.baseURL)

/** Makes this browser one of the people above, from its next request on. */
async function become(context: BrowserContext, who: Who) {
  await context.clearCookies()

  if (who !== 'hana') {
    await context.addCookies([{ name: 'e2e_as', value: `user_${who}`, url: origin() }])
  }
}

/** The address of a record, found the way head office would: from its object's list. */
async function addressOf(page: Page, list: string, title: string): Promise<string> {
  await become(page.context(), 'hana')
  await page.goto(list)
  const href = await page.getByRole('link', { name: title, exact: true }).getAttribute('href')
  return href ?? ''
}

/** The page as the server sent it, before any script ran: what a leak would be in. */
const sent = async (page: Page, path: string) => {
  const response = await page.context().request.get(path)
  return { status: response.status(), html: await response.text() }
}

test('a member of one branch is listed only that branch’s records', async ({ page }) => {
  await become(page.context(), 'nora')

  for (const [list, hers] of [
    ['/companies', 'Alder Works'],
    ['/contacts', 'Nina Alder'],
    ['/deals', 'Alder order'],
  ] as const) {
    await page.goto(list)
    // A table's row, or a board's card.
    await expect(page.getByRole('main').getByRole('link', { name: new RegExp(hers) })).toBeVisible()
    await expect(page.getByRole('main')).not.toContainText(SOUTH)
    // Nor in what the server sent for the page, where the list's data travels with it.
    expect((await sent(page, list)).html).not.toMatch(SOUTH)
  }

  // The same pages, as someone of the other branch.
  await become(page.context(), 'sam')
  await page.goto('/contacts')
  await expect(page.getByRole('link', { name: 'Sofia Birch', exact: true })).toBeVisible()
  await expect(page.getByRole('main')).not.toContainText(/Alder|Nina|northsecret/i)

  // Someone who holds nothing is listed nothing.
  await become(page.context(), 'otto')
  await page.goto('/contacts')
  await expect(page.getByRole('main')).not.toContainText(/Alder|Birch/i)
  expect((await sent(page, '/contacts')).html).not.toMatch(/Alder|Birch|Nina|Sofia/i)
})

test('search finds only what its reader can reach, records and notes alike', async ({ page }) => {
  await become(page.context(), 'nora')
  await page.goto('/')

  // Opened from the keyboard, as most people open it. The page listens once it has woken up.
  const search = page.getByRole('dialog', { name: 'Search' })

  await expect(async () => {
    if (!(await search.isVisible())) {
      await page.keyboard.press('ControlOrMeta+k')
    }

    await expect(search).toBeVisible({ timeout: 500 })
  }).toPass()

  const box = search.getByRole('combobox', { name: 'Search the CRM' })
  const results = search.getByRole('listbox', { name: 'Results' })

  await box.fill('Alder')
  // The contact itself, and whatever of hers names it (a task, a note).
  await expect(results.getByRole('option', { name: /Nina Alder/ }).first()).toBeVisible()
  await expect(results.getByRole('option', { name: /Alder Works/ }).first()).toBeVisible()

  for (const theirs of ['Birch', 'Sofia', 'southsecret']) {
    await box.fill(theirs)
    // Long enough for the server's own search of notes and timelines to have answered.
    await page.waitForLoadState('networkidle')
    await expect(search).not.toContainText(SOUTH)
  }

  // Her own branch's note is found by what it says.
  await box.fill('northsecret')
  await expect(search.getByText('Alder pricing')).toBeVisible()
})

test('a relation picker offers only records of the branch', async ({ page }) => {
  await become(page.context(), 'nora')
  await page.goto('/contacts')
  await page.getByRole('button', { name: 'New Contact', exact: true }).click()

  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Company' }).click()

  const picker = dialog.getByRole('combobox', { name: 'Search companies' })
  const offered = dialog.getByRole('listbox', { name: 'companies' })
  await expect(offered.getByRole('option', { name: 'Alder Works' })).toBeVisible()
  await expect(offered).not.toContainText(SOUTH)

  await picker.fill('Birch')
  await expect(offered.getByRole('option')).toHaveCount(0)
  await expect(dialog).not.toContainText('Birch Works')

  await picker.fill('Works')
  await expect(offered.getByRole('option')).toHaveCount(1)
  await expect(offered.getByRole('option', { name: 'Alder Works' })).toBeVisible()
})

test('a record’s linked records, notes and tasks are its branch’s', async ({ page }) => {
  await become(page.context(), 'nora')
  await page.goto('/companies')
  await page.getByRole('link', { name: 'Alder Works', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Alder Works' })).toBeVisible()

  const tabs = page.getByRole('main').getByRole('navigation').first()
  await tabs.getByRole('link', { name: /^Contacts/ }).click()
  await expect(page.getByRole('main').getByRole('link', { name: 'Nina Alder' })).toBeVisible()
  await tabs.getByRole('link', { name: /^Deals/ }).click()
  await expect(page.getByRole('main').getByRole('link', { name: 'Alder order' })).toBeVisible()
  await expect(page.getByRole('main')).not.toContainText(SOUTH)

  // Nina's notes and tasks.
  await page.goto('/contacts')
  await page.getByRole('link', { name: 'Nina Alder', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Nina Alder' })).toBeVisible()

  await page
    .getByRole('main')
    .getByRole('navigation')
    .first()
    .getByRole('link', { name: /^Notes/ })
    .click()

  await expect(page.getByRole('main').getByText('Alder pricing')).toBeVisible()

  await page
    .getByRole('main')
    .getByRole('navigation')
    .first()
    .getByRole('link', { name: /^Tasks/ })
    .click()

  await expect(page.getByRole('main').getByText('Ring Alder')).toBeVisible()
  await expect(page.getByRole('main')).not.toContainText(SOUTH)

  // The pages that list every task and every note: hers, and none of the other branch's.
  for (const everything of ['/tasks?scope=all', '/notes']) {
    await page.goto(everything)
    await expect(page.getByRole('main')).toContainText(/Alder/)
    await expect(page.getByRole('main')).not.toContainText(SOUTH)
    expect((await sent(page, everything)).html).not.toMatch(SOUTH)
  }
})

test('the address of another branch’s record is a page that isn’t there, and says nothing of it', async ({
  page,
}) => {
  const sofia = await addressOf(page, '/contacts', 'Sofia Birch')
  const works = await addressOf(page, '/companies', 'Birch Works')
  expect(sofia).toMatch(/^\/contacts\/[0-9a-f-]{36}$/)

  for (const who of ['nora', 'ned', 'otto'] as const) {
    await become(page.context(), who)

    for (const address of [sofia, works, `${sofia}?tab=notes`, `${works}?tab=files`]) {
      // What the server sent: no word of the record, in the page or in the data sent with it.
      const answer = await sent(page, address)
      expect(answer.status).toBe(404)
      expect(answer.html).not.toMatch(SOUTH)

      await page.goto(address)
      await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
      await expect(page.locator('body')).not.toContainText(SOUTH)
    }
  }

  // It is there for its own branch.
  await become(page.context(), 'sam')
  await page.goto(sofia)
  await expect(page.getByRole('heading', { level: 1, name: 'Sofia Birch' })).toBeVisible()
})

test('a read-only person is shown no control that changes something, and a change sent anyway is refused', async ({
  page,
  browser,
}) => {
  const nina = await addressOf(page, '/contacts', 'Nina Alder')

  await become(page.context(), 'ned')
  await page.goto('/contacts')
  await expect(page.getByRole('link', { name: 'Nina Alder', exact: true })).toBeVisible()
  await expect(page.getByText('Read-only: you can look at these records')).toBeVisible()
  await expect(page.getByRole('button', { name: 'New Contact', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New contact', exact: true })).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: 'Select row' })).toHaveCount(0)
  // A view everyone shares is not his to rearrange.
  await expect(page.getByRole('button', { name: 'View settings' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add column' })).toHaveCount(0)

  await page.goto(nina)
  await expect(page.getByRole('heading', { level: 1, name: 'Nina Alder' })).toBeVisible()

  for (const control of ['Add note', 'Add task', 'Log a call', 'Log a meeting', 'More actions']) {
    await expect(page.getByRole('button', { name: control, exact: true })).toHaveCount(0)
  }

  // A field is its value, not a button that edits it.
  await expect(detail(page, 'Status')).toHaveText('Qualified')
  await expect(detail(page, 'Status').getByRole('button')).toHaveCount(0)

  // What a page that did offer the change would send. Nora's does: her edit is caught on its way.
  const writer = await browser.newContext({ baseURL: origin() })
  await become(writer, 'nora')
  const hers = await writer.newPage()
  const phone = `555-${String(Math.floor(Math.random() * 10_000)).padStart(4, '0')}`
  await hers.goto(nina)
  await detail(hers, 'Phone').getByRole('button').click()
  await detail(hers, 'Phone').getByRole('textbox').fill(phone)

  const [saved] = await Promise.all([
    hers.waitForRequest(
      (request) => request.method() === 'POST' && (request.postData() ?? '').includes(phone),
    ),
    detail(hers, 'Phone').getByRole('textbox').press('Enter'),
  ])

  await expect(detail(hers, 'Phone')).toHaveText(phone)

  const headers = Object.fromEntries(
    Object.entries(await saved.allHeaders()).filter(
      ([name]) => !name.startsWith(':') && !['cookie', 'content-length', 'host'].includes(name),
    ),
  )

  /** The same request with another number in it, sent by whoever this browser is. */
  const send = (context: BrowserContext, number: string) =>
    context.request.post(saved.url(), {
      headers,
      data: (saved.postData() ?? '').replaceAll(phone, number),
    })

  // A server function answers an error as data: the refusal is in what comes back.
  const REFUSAL = '$TSR/Error'

  // Sent as Ned, it is refused, in words, and nothing changes.
  const refused = await (await send(page.context(), '555-0000')).text()
  expect(refused).toContain(REFUSAL)
  expect(refused).toContain('You can look at these records, but not change them.')
  await hers.reload()
  await expect(detail(hers, 'Phone')).toHaveText(phone)

  // Sent as Otto, who holds nothing, the record isn't there to change.
  await become(page.context(), 'otto')
  const missing = await (await send(page.context(), '555-0001')).text()
  expect(missing).toContain(REFUSAL)
  expect(missing).toContain('Record not found')
  await hers.reload()
  await expect(detail(hers, 'Phone')).toHaveText(phone)

  // The very same request is taken from someone who may make the change.
  expect(await (await send(writer, '555-0002')).text()).not.toContain(REFUSAL)
  await hers.reload()
  await expect(detail(hers, 'Phone')).toHaveText('555-0002')
  await writer.close()
})

test('head office switches branch, and moves a record from one to the other', async ({ page }) => {
  await become(page.context(), 'hana')
  await page.goto('/contacts')

  const branch = page.locator('[data-scope-switcher]')
  const table = page.getByRole('table')
  await expect(table.getByRole('link', { name: 'Nina Alder', exact: true })).toBeVisible()
  await expect(table.getByRole('link', { name: 'Sofia Birch', exact: true })).toBeVisible()

  await branch.selectOption({ label: 'South' })
  await expect(table.getByRole('link', { name: 'Sofia Birch', exact: true })).toBeVisible()
  await expect(table.getByRole('link', { name: 'Nina Alder', exact: true })).toHaveCount(0)

  await branch.selectOption({ label: 'North' })
  await expect(table.getByRole('link', { name: 'Nina Alder', exact: true })).toBeVisible()
  await expect(table.getByRole('link', { name: 'Sofia Birch', exact: true })).toHaveCount(0)

  // A new record takes the branch that is being worked in.
  const name = unique('Mona Mover')
  await page.getByRole('button', { name: 'New Contact', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: /^Name/ }).fill(name)
  await expect(dialog.getByRole('combobox', { name: 'Branch' })).toHaveValue('north')
  await dialog.getByRole('button', { name: 'Create contact' }).click()
  await expect(dialog).toBeHidden()

  await page.getByRole('link', { name, exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  const address = new URL(page.url()).pathname
  await expect(detail(page, 'Branch')).toHaveText('North')

  // North has it, South does not.
  const other = await page.context().browser()?.newContext({ baseURL: origin() })

  if (!other) {
    throw new Error('No browser to be someone else in')
  }

  const theirs = await other.newPage()
  await become(other, 'sam')
  expect((await sent(theirs, address)).status).toBe(404)

  // Moved: every branch is in view while it is, since it is leaving the one being worked in.
  await branch.selectOption({ label: 'All branches' })
  await detail(page, 'Branch').getByRole('button').click()
  await detail(page, 'Branch').getByRole('button', { name: 'South', exact: true }).click()
  await expect(detail(page, 'Branch')).toHaveText('South')

  // Now South has it, with its timeline, and North does not.
  await theirs.goto(address)
  await expect(theirs.getByRole('heading', { level: 1, name })).toBeVisible()
  await expect(theirs.getByRole('main')).toContainText('created this contact')

  await become(other, 'nora')
  expect((await sent(theirs, address)).status).toBe(404)
  await theirs.goto('/contacts')
  await expect(theirs.getByRole('link', { name, exact: true })).toHaveCount(0)
  await other.close()
})

test('a record’s files are its branch’s: seen and added to by its people, and by nobody else', async ({
  page,
}) => {
  const works = await addressOf(page, '/companies', 'Alder Works')
  const file = `${unique('Alder contract')}.txt`

  // Nora adds a file from the record's Files tab.
  await become(page.context(), 'nora')
  await page.goto(`${works}?tab=files`)
  await expect(page.getByRole('button', { name: 'Upload files' })).toBeVisible()

  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Upload files' }).click(),
  ])

  await chooser.setFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from('terms') })
  await expect(page.getByRole('main').getByRole('option', { name: new RegExp(file) })).toBeVisible()

  // Ned reads North: he sees it, and is offered nothing that changes it.
  await become(page.context(), 'ned')
  await page.goto(`${works}?tab=files`)
  await expect(page.getByRole('main').getByRole('option', { name: new RegExp(file) })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Upload files' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New folder' })).toHaveCount(0)

  // Sam holds South. The record's page is not there, and neither is its folder in the file
  // browser, by browsing or by searching.
  await become(page.context(), 'sam')
  expect((await sent(page, `${works}?tab=files`)).status).toBe(404)
  await page.goto('/files')
  await page.getByRole('main').getByRole('button', { name: 'Companies', exact: true }).dblclick()
  await expect(page.getByRole('navigation', { name: 'Folders' })).toContainText('Companies')
  await expect(page.getByRole('main')).not.toContainText(/Alder/i)

  await page.goto('/files')
  await page.getByRole('searchbox', { name: 'Search all files by name' }).fill('contract')
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('main')).not.toContainText(/Alder/i)

  // Nora finds it there.
  await become(page.context(), 'nora')
  await page.goto('/files')
  await page.getByRole('searchbox', { name: 'Search all files by name' }).fill('contract')
  await expect(page.getByRole('main').getByText(file)).toBeVisible()
})

test('someone who can change nothing reads Marketing, is shown nothing that changes it, and a change sent anyway is refused', async ({
  page,
  browser,
}) => {
  const body = unique('Spring prices are out')

  // Nora writes North, so she may write a post. Her saving it is caught on its way.
  const writer = await browser.newContext({ baseURL: origin() })
  await become(writer, 'nora')
  const hers = await writer.newPage()
  await hers.goto('/marketing?tab=posts')
  await hers.getByRole('textbox', { name: 'Post' }).fill(body)

  const [saved] = await Promise.all([
    hers.waitForRequest(
      (request) => request.method() === 'POST' && (request.postData() ?? '').includes(body),
    ),
    hers.getByRole('button', { name: 'Save draft' }).click(),
  ])

  const drafts = hers.getByRole('main').getByRole('listitem').filter({ hasText: body })
  await expect(drafts).toHaveCount(1)
  // What she is offered for it: the reader below is offered none of these.
  await expect(drafts.getByRole('button').first()).toBeVisible()

  for (const who of ['ned', 'otto'] as const) {
    await become(page.context(), who)

    // The post is theirs to read.
    await page.goto('/marketing?tab=posts')
    const theirs = page.getByRole('main').getByRole('listitem').filter({ hasText: body })
    await expect(theirs).toHaveCount(1)
    // Nothing to write one with, and nothing to publish, schedule, change or delete one with.
    await expect(page.getByRole('main').getByRole('button')).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Post' })).toHaveCount(0)

    // Nor to have the website read again.
    await page.goto('/marketing')
    await expect(page.getByRole('link', { name: 'https://acme.example' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Check the site' })).toHaveCount(0)

    // The request a page that did offer it would send is refused, in words.
    const headers = Object.fromEntries(
      Object.entries(await saved.allHeaders()).filter(
        ([name]) => !name.startsWith(':') && !['cookie', 'content-length', 'host'].includes(name),
      ),
    )

    const answer = await page.context().request.post(saved.url(), {
      headers,
      data: (saved.postData() ?? '').replaceAll(body, `${body} again`),
    })

    const said = await answer.text()
    expect(said).toContain('$TSR/Error')
    expect(said).toContain('You can look at Marketing, but not change it.')
  }

  // Nothing was written for either of them.
  await hers.reload()
  await expect(drafts).toHaveCount(1)
  await expect(hers.getByRole('main')).not.toContainText(`${body} again`)
  // And she is offered what they were not.
  await hers.goto('/marketing')
  await expect(hers.getByRole('button', { name: 'Check the site' })).toBeVisible()
  await writer.close()
})

/** The part of the Integrations page that lists what the team shares. */
const shared = (within: Page) => within.getByRole('region', { name: 'Shared with the team' })

/** The card of a connection the team shares, by its account. */
const card = (within: Page, account: string) =>
  shared(within).getByRole('listitem').filter({ hasText: account })

/** Connects a company's books for a branch through the stand-in provider, and says which connection it made. */
const connectBooks = async (within: Page, branch: string, account: string) => {
  await within.goto('/integrations')

  await shared(within)
    .getByRole('combobox', { name: 'Connect Acme Branch Books for' })
    .selectOption({ label: branch })

  await shared(within)
    .getByRole('listitem')
    .filter({ hasText: 'Acme Branch Books' })
    .getByRole('link', { name: 'Connect' })
    .click()

  await within.getByRole('textbox', { name: 'Account' }).fill(account)
  await within.getByRole('button', { name: 'Allow' }).click()
  await within.waitForURL(/\/integrations\?/)
  await expect(card(within, account)).toHaveCount(1)
  return new URL(within.url()).searchParams.get('connected') ?? ''
}

test('someone who can change nothing is shown the team’s connections with nothing to connect or disconnect them with, and a change sent anyway is refused', async ({
  page,
  browser,
}) => {
  // Nora writes North, so she may connect a branch's books: one that stays, and one she then
  // disconnects, which is the request a reader below sends again.
  const writer = await browser.newContext({ baseURL: origin() })
  await become(writer, 'nora')
  const hers = await writer.newPage()
  const kept = `north-books-${crypto.randomUUID().slice(0, 8)}`
  const gone = `spare-books-${crypto.randomUUID().slice(0, 8)}`
  const keptId = await connectBooks(hers, 'North branch', kept)
  const goneId = await connectBooks(hers, 'South branch', gone)
  expect(keptId).not.toBe('')
  expect(goneId).not.toBe(keptId)

  hers.once('dialog', (dialog) => void dialog.accept())

  const [removed] = await Promise.all([
    hers.waitForRequest(
      (request) => request.method() === 'POST' && (request.postData() ?? '').includes(goneId),
    ),
    card(hers, gone).getByRole('button', { name: 'Disconnect' }).click(),
  ])

  await expect(card(hers, gone)).toHaveCount(0)
  await expect(card(hers, kept).getByRole('button', { name: 'Disconnect' })).toBeVisible()

  for (const who of ['ned', 'otto'] as const) {
    await become(page.context(), who)
    await page.goto('/integrations')

    // The connection is theirs to see, and to use.
    await expect(card(page, kept).getByText(/^Connected by Nora North /)).toBeVisible()
    // Nothing to disconnect or reconnect it with, and nothing to connect another with.
    await expect(shared(page).getByRole('button')).toHaveCount(0)
    await expect(shared(page).getByRole('link', { name: /Connect/ })).toHaveCount(0)
    await expect(shared(page).getByRole('combobox')).toHaveCount(0)

    // The address the missing link would open is refused by the server, before the provider is asked.
    await page.goto('/api/integrations/acme_branch_books/connect?group=north')
    await expect(page).toHaveURL(/\/integrations\?error=/)

    await expect(page.getByRole('alert')).toContainText(
      "You can look at the team's connections, but not change them.",
    )

    // And the request the missing button would send, for the connection that is still there.
    const headers = Object.fromEntries(
      Object.entries(await removed.allHeaders()).filter(
        ([name]) => !name.startsWith(':') && !['cookie', 'content-length', 'host'].includes(name),
      ),
    )

    const answer = await page.context().request.post(removed.url(), {
      headers,
      data: (removed.postData() ?? '').replaceAll(goneId, keptId),
    })

    const said = await answer.text()
    expect(said).toContain('$TSR/Error')
    expect(said).toContain("You can look at the team's connections, but not change them.")
  }

  // It is still connected, and she can still take it away.
  await hers.reload()
  await expect(card(hers, kept)).toHaveCount(1)
  hers.once('dialog', (dialog) => void dialog.accept())
  await card(hers, kept).getByRole('button', { name: 'Disconnect' }).click()
  await expect(card(hers, kept)).toHaveCount(0)
  await writer.close()
})
