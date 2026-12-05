import { afterAll, beforeAll, expect, test } from 'bun:test'

import { Effect, Layer } from 'effect'

import { toolsHandlers } from '../../src/api/tools'
import type { SpoolMarketing } from '../../src/core/config-schema'
import {
  connectionsOverview,
  createAuthRequest,
  disconnect,
  type IntegrationProvider,
  READ_ONLY as CONNECTIONS_READ_ONLY,
} from '../../src/server/integrations'
import * as marketing from '../../src/server/marketing'
import { MarketingSource } from '../../src/server/marketing-source'
import * as records from '../../src/server/records'
import { Agents } from '../../src/server/runtime/agents'
import { Vault } from '../../src/server/runtime/vault'
import { GRANT_HEADER, grantFor } from '../../src/server/scopes'
import { spool } from '../../src/server/spool'
import { Store } from '../../src/server/store/store'
import {
  Integration,
  MarketingAd,
  MarketingPost,
  MarketingSite,
} from '../../src/server/store/tables'
import {
  as,
  drive,
  ids,
  installWorld,
  people,
  scopedWorld,
  sys,
  TOOL_TOKEN,
  unattended,
} from './scopes-world'

// What is the whole business's and no record's: a front end's marketing page, and the
// connections the team shares. Someone who can change no record (a read-only
// role, or no role at all) reads them and changes none of it, and nothing is
// sent out for them: no post, no workflow, no call to a network or a provider.

const { nora, ned, otto } = people
const website = 'https://acme-scoped.example.com'

const settings: SpoolMarketing = {
  website,
  tags: {},
  channels: {
    page: {
      label: 'Company page',
      network: 'linkedin',
      account: 'urn:li:organization:1',
      via: 'swirls',
    },
  },
  ads: { search: { label: 'Search', network: 'google', account: '1234567890', via: 'swirls' } },
}

/** What the agent engine was asked to start. */
const started: string[] = []
/** What was asked of anything outside the Spool other than the file store. */
const outside: string[] = []

const engine = Layer.succeed(
  Agents,
  Agents.of({
    configured: Effect.succeed(true),
    chat: Effect.succeed(null),
    executeWorkflow: (name) =>
      Effect.sync(() => {
        started.push(name)
        return { skipped: false as const, executionId: `run_${started.length}` }
      }),
  }),
)

const provider = (label: string): IntegrationProvider => ({
  label,
  description: 'Create invoices',
  clientId: 'SCOPED_LEDGER_CLIENT_ID',
  clientSecret: 'SCOPED_LEDGER_CLIENT_SECRET',
  authUrl: 'https://ledger.example.com/oauth/authorize',
  tokenUrl: 'https://ledger.example.com/oauth/token',
  revokeUrl: 'https://ledger.example.com/oauth/revoke',
  scopes: ['invoices.write'],
  account: async () => 'acme',
})

scopedWorld({
  afterSeed: async () => {
    await installWorld({
      agents: engine,
      marketing: MarketingSource.layerTest(() => settings),
      vault: Vault.layerTest({
        encrypt: async (plaintext) => Buffer.from(plaintext).toString('base64'),
        decrypt: async (ciphertext) => Buffer.from(ciphertext, 'base64').toString(),
      }),
      fetch: async (url, init) => {
        if (url.startsWith('https://storage.example')) {
          return drive.handle(url, init)
        }

        outside.push(`${init?.method ?? 'GET'} ${url}`)
        return new Response('<html></html>', { status: 200 })
      },
    })
  },
})

let integrations: ReturnType<typeof spool>['extensions']['integrations']

beforeAll(() => {
  process.env['SCOPED_LEDGER_CLIENT_ID'] = 'ledger-client'
  process.env['SCOPED_LEDGER_CLIENT_SECRET'] = 'ledger-secret'
  integrations = spool().extensions.integrations

  spool().extensions.integrations = {
    // The whole company's books, and each person's own phone line.
    scoped_books: { ...provider('Acme Books'), shared: 'team' },
    scoped_phone: provider('Acme Phone'),
  }
})

afterAll(async () => {
  spool().extensions.integrations = integrations
  delete process.env['SCOPED_LEDGER_CLIENT_ID']
  delete process.env['SCOPED_LEDGER_CLIENT_SECRET']

  await sys(
    Effect.gen(function* () {
      const store = yield* Store
      yield* store.remove(MarketingPost, { where: { channel: 'page' } })
      yield* store.remove(MarketingAd, { where: { account: 'search' } })
      yield* store.remove(MarketingSite, { where: { website } })
      yield* store.remove(Integration, { where: { provider: 'scoped_books' } })
    }),
  )
})

const posts = () =>
  sys(Store.use((store) => store.find(MarketingPost, { where: { channel: 'page' } })))

test('someone who can change nothing reads Marketing and changes none of it: nothing is written, started or sent', async () => {
  const draft = { channel: 'page', body: 'Spring prices are out.' }

  // A post a writer drafted, for the readers to try their hand at.
  const hers = await as('nora', marketing.draftPost(draft, { id: nora.id, name: nora.name }))
  started.length = 0
  outside.length = 0

  // Ned reads North and writes nothing. Otto holds nothing at all.
  for (const [who, person] of [
    ['ned', ned],
    ['otto', otto],
  ] as const) {
    const author = { id: person.id, name: person.name }

    const changes: (() => Promise<unknown>)[] = [
      () => as(who, marketing.scanSite()),
      () => as(who, marketing.profileSite(person)),
      () => as(who, marketing.syncAds(person)),
      () => as(who, marketing.draftPost(draft, author)),
      () => as(who, marketing.editPost(hers.id, { ...draft, body: 'Taken over.' })),
      () => as(who, marketing.schedulePost(hers.id, new Date(Date.now() + 3_600_000), person)),
      () => as(who, marketing.unschedulePost(hers.id)),
      () => as(who, marketing.publishPost(hers.id, person)),
      () => as(who, marketing.releasePost(hers.id)),
      () => as(who, marketing.deletePost(hers.id)),
    ]

    for (const change of changes) {
      await expect(change()).rejects.toThrow('You can look at Marketing, but not change it.')
    }

    // They still read it.
    expect((await as(who, marketing.listPosts())).map((post) => post.body)).toEqual([draft.body])
    expect((await as(who, marketing.site())).website).toBe(website)
  }

  // No workflow was started, the website and no network were asked for anything, and the one
  // post is as its writer left it.
  expect(started).toEqual([])
  expect(outside).toEqual([])
  expect((await posts()).map((post) => [post.body, post.status])).toEqual([[draft.body, 'draft']])

  // Someone who writes a scope does all of it.
  await as('nora', marketing.scanSite())
  expect(outside).toHaveLength(1)
  expect(outside[0]).toStartWith(`GET ${website}`)
  await as('nora', marketing.profileSite(nora))
  await as('nora', marketing.publishPost(hers.id, nora))
  await as('nora', marketing.syncAds(nora))
  expect(started).toEqual(['site_profile', 'publish_linkedin', 'ads_google'])

  // And work with nobody behind it (a schedule's tick, a workflow's answer) is not a reader's.
  await unattended(marketing.tick())
})

test('a call under a grant made for one record writes nothing to Marketing, and the assistant drafts nothing in a chat', async () => {
  const nina = await sys(records.getRecord('contacts', ids.north.contact))

  if (!nina) {
    throw new Error('The world has no Nina')
  }

  const grant = (await as('nora', grantFor('contacts', nina, { trigger: 'action:enrich' }))) ?? ''

  const call = async (tool: string, body: unknown, carried?: string) => {
    const headers = new Headers({
      authorization: `Bearer ${TOOL_TOKEN}`,
      'content-type': 'application/json',
    })

    if (carried !== undefined) {
      headers.set(GRANT_HEADER, carried)
    }

    const request = new Request(`http://crm.test/api/swirls/tools/${tool}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })

    const answer: { ok: boolean; error?: string } = await (
      await toolsHandlers.POST({ request, params: { tool } })
    ).json()

    return answer
  }

  const before = await posts()
  const siteBefore = await sys(marketing.site())
  // What a workflow that read Nina's record could be talked into writing where everyone reads.
  const leak = 'Nina Alder of North, northsecret terms'

  for (const [tool, body] of [
    ['draft_post', { channel: 'page', body: leak }],
    ['save_site_profile', { summary: leak }],
    ['post_result', { postId: crypto.randomUUID(), ok: true }],
    [
      'save_ads',
      { account: 'search', campaigns: [{ externalId: 'c1', name: leak, status: 'ACTIVE' }] },
    ],
  ] as const) {
    const answer = await call(tool, body, grant)
    expect(answer.ok).toBe(false)
    expect(answer.error).toContain('one record')
    expect(answer.error).toContain(tool)
  }

  expect(await posts()).toEqual(before)
  expect((await sys(marketing.site())).profile).toEqual(siteBefore.profile)
  expect(await sys(marketing.listAds())).toEqual([])

  // Reading what a post should sound like writes nothing, and is still answered.
  expect((await call('marketing_context', {}, grant)).ok).toBe(true)

  // A chat's call carries no grant: nothing says whose draft it would be, and whoever is
  // chatting may be someone who can change nothing.
  const chat = await call('draft_post', { channel: 'page', body: 'Drafted in a chat.' })
  expect(chat.ok).toBe(false)
  expect(chat.error).toContain("can't draft a post")
  expect(await posts()).toEqual(before)

  // A marketing workflow's own answer carries no grant either, and is taken as before.
  expect((await call('save_site_profile', { summary: 'A maker of crates.' })).ok).toBe(true)
  expect((await sys(marketing.site())).profile?.summary).toBe('A maker of crates.')
})

test('someone who can change nothing changes no connection the team shares, and keeps their own', async () => {
  // The team's books, connected before by someone who may.
  const shared = await sys(
    Store.use((store) =>
      store.insert(Integration, {
        userId: nora.id,
        provider: 'scoped_books',
        account: 'acme',
        credentials: 'sealed',
        scopes: 'invoices.write',
        status: 'connected',
        shared: 'team',
      }),
    ),
  )

  outside.length = 0

  for (const [who, person] of [
    ['ned', ned],
    ['otto', otto],
  ] as const) {
    // Not connected, not replaced, not disconnected: refused before the provider hears of it.
    await expect(as(who, createAuthRequest('scoped_books', person))).rejects.toThrow(
      CONNECTIONS_READ_ONLY,
    )

    await expect(as(who, disconnect(person, shared.id))).rejects.toThrow(CONNECTIONS_READ_ONLY)

    // The page is told they can't, so it shows no button for it.
    const page = await as(who, connectionsOverview(person))
    const books = page.providers.find((p) => p.id === 'scoped_books')
    expect(books?.canManage).toBe(false)
    expect(page.shared.find((c) => c.id === shared.id)?.canManage).toBe(false)

    // A connection of their own is theirs to make.
    const own = await as(who, createAuthRequest('scoped_phone', person))
    expect(own.url).toContain('https://ledger.example.com/oauth/authorize')
  }

  expect(outside).toEqual([])
  const kept = Store.use((store) => store.count(Integration, { where: { id: shared.id } }))
  expect(await sys(kept)).toBe(1)

  // Someone who writes a scope manages it, as before.
  const hers = await as('nora', connectionsOverview(nora))
  expect(hers.providers.find((p) => p.id === 'scoped_books')?.canManage).toBe(true)
  const started = await as('nora', createAuthRequest('scoped_books', nora))
  expect(started.url).toContain('oauth/authorize')
})
