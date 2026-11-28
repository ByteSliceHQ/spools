import { type Browser, expect, type Locator, type Page, test } from '@playwright/test'

/**
 * Connecting accounts on the Integrations page, against a stand-in provider
 * (e2e/provider.ts) and the three services the e2e app offers (e2e/extensions.ts):
 *
 *   Acme Phone          each person's own
 *   Acme Books          the team's, managed by the person everyone is signed in as
 *   Acme Branch Books   one per branch, managed by anyone
 *
 * The browser goes through the app's own connect and callback routes and the
 * provider's consent screen, as it does with a real one. A second person on
 * the same database is the teammate the `e2e_as` cookie names (e2e/spool.server.ts).
 */

/** A company at Acme nobody else in this run connects. The CRM keeps account names in lower case. */
const company = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`

const shared = (page: Page) => page.getByRole('region', { name: 'Shared with the team' })

/** The card of a connected account, or the row that offers a service. */
const item = (within: Page | Locator, text: string) =>
  within.getByRole('listitem').filter({ hasText: text })

/** Follows a Connect link to the provider's consent screen, says which account, and comes back. */
async function connect(page: Page, link: Locator, account: string) {
  await link.click()
  await expect(page.getByRole('heading', { name: 'Allow the CRM to use Acme?' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Account' }).fill(account)
  await page.getByRole('button', { name: 'Allow' }).click()
  await page.waitForURL(/\/integrations\?/)
}

const connectForBranch = async (page: Page, branch: string, account: string) => {
  await shared(page).getByRole('combobox', { name: 'Connect Acme Branch Books for' }).selectOption({
    label: branch,
  })

  await connect(
    page,
    item(shared(page), 'Acme Branch Books').getByRole('link', { name: 'Connect' }),
    account,
  )
}

/** The id of the connection the callback said it made, from the page's address. */
const connected = (page: Page) => new URL(page.url()).searchParams.get('connected')

/** A page of the teammate's, on the same server. */
async function teammate(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ baseURL })
  await context.addCookies([{ name: 'e2e_as', value: 'user_teammate', url: baseURL ?? '' }])
  return context.newPage()
}

async function disconnect(page: Page, card: Locator) {
  page.once('dialog', (dialog) => void dialog.accept())
  await card.getByRole('button', { name: 'Disconnect' }).click()
  await expect(card).toHaveCount(0)
}

test('the page offers what can be connected for the team, with a way to connect each', async ({
  page,
}) => {
  await page.goto('/integrations')

  const section = shared(page)
  await expect(section.getByRole('heading', { name: 'Shared with the team' })).toBeVisible()

  await expect(
    section.getByText('They keep working when whoever connected them leaves.'),
  ).toBeVisible()

  await expect(section.getByRole('link', { name: 'Connect Acme Books' })).toHaveAttribute(
    'href',
    '/api/integrations/acme_books/connect',
  )

  // A service shared by group asks which group first.
  const branches = item(section, 'Acme Branch Books')
  const choice = branches.getByRole('combobox', { name: 'Connect Acme Branch Books for' })
  await expect(choice.getByRole('option')).toHaveText(['North branch', 'South branch'])

  await expect(branches.getByRole('link', { name: 'Connect' })).toHaveAttribute(
    'href',
    '/api/integrations/acme_branch_books/connect?group=north',
  )

  await choice.selectOption({ label: 'South branch' })

  await expect(branches.getByRole('link', { name: 'Connect' })).toHaveAttribute(
    'href',
    '/api/integrations/acme_branch_books/connect?group=south',
  )

  // A service that is each person's own is offered below, not here.
  await expect(section.getByText('Acme Phone')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Connect Acme Phone' })).toBeVisible()
})

test("an account of one's own is connected, seen by nobody else, and disconnected", async ({
  page,
  browser,
  baseURL,
}) => {
  const account = company('phone')

  await page.goto('/integrations')
  await connect(page, page.getByRole('link', { name: 'Connect Acme Phone' }), account)

  await expect(page.getByRole('status')).toHaveText(`Acme Phone is connected as ${account}.`)
  const card = item(page.getByRole('main'), account)
  await expect(card.getByText('Connected', { exact: true })).toBeVisible()
  await expect(shared(page).getByText(account)).toHaveCount(0)

  const theirs = await teammate(browser, baseURL)
  await theirs.goto('/integrations')
  await expect(theirs.getByRole('heading', { name: 'Shared with the team' })).toBeVisible()
  await expect(theirs.getByText(account)).toHaveCount(0)
  await theirs.context().close()

  await disconnect(page, card)
  await page.reload()
  await expect(page.getByText(account)).toHaveCount(0)
})

test('leaving the consent screen without allowing connects nothing', async ({ page }) => {
  await page.goto('/integrations')
  await page.getByRole('link', { name: 'Connect Acme Phone' }).click()
  await page.getByRole('button', { name: 'Deny' }).click()

  await expect(page.getByRole('alert')).toHaveText(
    "You didn't finish connecting Acme Phone, so nothing was connected.",
  )
})

test("an account connected for the team is everyone's to see, and its manager's to connect and remove", async ({
  page,
  browser,
  baseURL,
}) => {
  const account = company('books')

  await page.goto('/integrations')
  await connect(page, shared(page).getByRole('link', { name: 'Connect Acme Books' }), account)

  await expect(page.getByRole('status')).toHaveText(`Acme Books is connected as ${account}.`)
  const card = item(shared(page), account)
  await expect(card.getByText('Whole team')).toBeVisible()
  await expect(card.getByText(/^Connected by Dev User /)).toBeVisible()
  await expect(card.getByRole('button', { name: 'Disconnect' })).toBeVisible()

  // The teammate is not one of the people `canManage` names: the connection, without its buttons.
  const theirs = await teammate(browser, baseURL)
  await theirs.goto('/integrations')
  const seen = item(shared(theirs), account)
  await expect(seen.getByText(/^Connected by Dev User /)).toBeVisible()

  await expect(
    seen.getByText(
      'You can use it. Reconnecting and disconnecting are for the people who manage it.',
    ),
  ).toBeVisible()

  await expect(seen.getByRole('button', { name: 'Disconnect' })).toHaveCount(0)
  await expect(shared(theirs).getByRole('link', { name: 'Connect Acme Books' })).toHaveCount(0)

  await expect(
    item(shared(theirs), 'Create invoices from won deals').getByText(
      'Connecting it is for the people who manage it.',
    ),
  ).toBeVisible()

  // Going to the address the missing button would open is refused by the server, before the provider is involved.
  await theirs.goto('/api/integrations/acme_books/connect')
  await expect(theirs).toHaveURL(/\/integrations\?error=/)

  await expect(theirs.getByRole('alert')).toHaveText(
    'Only the people who manage Acme Books for this CRM can connect it',
  )

  await expect(item(shared(theirs), account).getByText(/^Connected by Dev User /)).toBeVisible()

  await disconnect(page, card)
  await theirs.reload()
  await expect(theirs.getByText(account)).toHaveCount(0)
  await theirs.context().close()
})

test('an account connected for a branch says which, and a teammate connecting it again keeps the connection', async ({
  page,
  browser,
  baseURL,
}) => {
  const account = company('branch')

  await page.goto('/integrations')
  await connectForBranch(page, 'South branch', account)

  await expect(page.getByRole('status')).toHaveText(`Acme Branch Books is connected as ${account}.`)
  const first = connected(page)
  expect(first).toBeTruthy()
  const card = item(shared(page), account)
  await expect(card.getByText('South branch')).toBeVisible()
  await expect(card.getByText(/^Connected by Dev User /)).toBeVisible()

  // Anyone may manage a branch's books here, so the teammate may connect the same account again.
  const theirs = await teammate(browser, baseURL)
  await theirs.goto('/integrations')
  await connectForBranch(theirs, 'South branch', account)

  expect(connected(theirs)).toBe(first)
  await expect(item(shared(theirs), account)).toHaveCount(1)

  await expect(
    item(shared(theirs), account).getByText(/^Connected by Tess Teammate /),
  ).toBeVisible()

  // The same account for another branch is another connection.
  await connectForBranch(theirs, 'North branch', account)

  expect(connected(theirs)).not.toBe(first)
  await expect(item(shared(theirs), account)).toHaveCount(2)
  await expect(item(shared(theirs), account).filter({ hasText: 'North branch' })).toHaveCount(1)

  await disconnect(theirs, item(shared(theirs), account).filter({ hasText: 'North branch' }))
  await disconnect(theirs, item(shared(theirs), account))
  await theirs.context().close()
})

test("a callback whose address was changed to name the team's account is refused, and the team's connection is untouched", async ({
  page,
  browser,
  baseURL,
}) => {
  const teams = company('team')
  const own = company('own')

  await page.goto('/integrations')
  await connectForBranch(page, 'South branch', teams)
  const card = item(shared(page), teams)
  await expect(card.getByText(/^Connected by Dev User /)).toBeVisible()

  // The teammate authorizes a company of their own at the provider...
  const theirs = await teammate(browser, baseURL)
  await theirs.goto('/integrations')

  await shared(theirs)
    .getByRole('combobox', { name: 'Connect Acme Branch Books for' })
    .selectOption({
      label: 'South branch',
    })

  await item(shared(theirs), 'Acme Branch Books').getByRole('link', { name: 'Connect' }).click()
  await expect(theirs.getByRole('heading', { name: 'Allow the CRM to use Acme?' })).toBeVisible()

  const field = (name: string) => theirs.locator(`input[name="${name}"]`).inputValue()

  const allowed = await theirs.request.post(new URL('/oauth/consent', theirs.url()).toString(), {
    form: {
      state: await field('state'),
      redirect_uri: await field('redirect_uri'),
      code_challenge: await field('code_challenge'),
      account: own,
      decision: 'allow',
    },
    maxRedirects: 0,
  })

  // ...and sends the browser back saying it was the team's.
  const back = new URL(allowed.headers()['location'] ?? '')
  expect(back.searchParams.get('companyId')).toBe(own)
  back.searchParams.set('companyId', teams)
  await theirs.goto(back.toString())

  await expect(theirs).toHaveURL(/\/integrations\?error=/)
  await expect(theirs.getByRole('alert')).toHaveText('Could not read the Acme Branch Books account')
  await expect(theirs.getByText(own)).toHaveCount(0)
  await expect(item(shared(theirs), teams)).toHaveCount(1)
  await expect(item(shared(theirs), teams).getByText(/^Connected by Dev User /)).toBeVisible()
  await theirs.context().close()

  await disconnect(page, card)
})
