import { expect, test } from 'bun:test'

import { Effect, Layer } from 'effect'

import { runTarget } from '../../src/server/actions'
import { assistantChat, SHARED_CHATS } from '../../src/server/assistant-chat'
import * as api from '../../src/server/extension-api'
import * as files from '../../src/server/files'
import { apiRoute } from '../../src/server/handlers'
import * as records from '../../src/server/records'
import { Agents, type AssistantChat } from '../../src/server/runtime/agents'
import * as boundary from '../../src/server/runtime/boundary'
import { Scopes, scopeSession, unlistedNotice } from '../../src/server/scopes'
import * as service from '../../src/server/service'
import { Users } from '../../src/server/users'
import * as views from '../../src/server/views'
import * as workspace from '../../src/server/workspace'
import {
  as,
  branches,
  column,
  grants,
  ids,
  installWorld,
  people,
  requestFrom,
  scopedWorld,
  sys,
  type Who,
} from './scopes-world'

// Record scopes and people: who is offered as an owner or assignee, what a
// person is told about their own scopes (the switcher), and the boundary, which
// is where a signed-in request is given its scope. Every other scopes test runs
// its programs under `asUser` itself; the boundary tests are the ones that fail
// if a route forgets to.

scopedWorld()

const { nora, ned, bo, hana, otto } = people
const team = Users.use((users) => users.team)

test('the directory lists everyone on the access list, as the server itself sees it', async () => {
  expect(await sys(team)).toHaveLength(6)
})

test('the team list and the user picker offer only people who share the scope', async () => {
  // Head office reaches every branch, so it is on every branch's list.
  expect(column(await as('nora', team), 'name')).toEqual([
    'Bo Both',
    'Hana Office',
    'Ned Northview',
    'Nora North',
  ])

  expect(column(await as('sam', team), 'name')).toEqual(['Bo Both', 'Hana Office', 'Sam South'])

  expect(column(await as('bo', team, 'south'), 'name')).toEqual([
    'Bo Both',
    'Hana Office',
    'Sam South',
  ])

  expect(await as('bo', team, null)).toHaveLength(5)
  expect(await as('hana', team, null)).toHaveLength(6)
  // Someone who holds nothing is told of nobody.
  expect(await as('otto', team)).toEqual([])
})

test('a person is told the scopes they may switch between, and which is active', async () => {
  const north = { key: 'north', label: 'North' }
  const south = { key: 'south', label: 'South' }
  expect(branches).toEqual([north, south])

  expect(await sys(scopeSession(nora))).toEqual({
    held: [north],
    active: 'north',
    key: 'north',
    canWrite: true,
    writes: ['north'],
  })

  // Read-only people get no edit controls.
  expect(await sys(scopeSession(ned))).toMatchObject({
    active: 'north',
    canWrite: false,
    writes: [],
  })

  // The browser is told which scopes can be written, for someone who writes some and reads others.
  expect((await sys(scopeSession(bo, null)))?.writes).toEqual(['north', 'south'])
  expect((await sys(scopeSession(hana, null)))?.writes).toBe('all')
  expect((await sys(scopeSession(hana, 'south')))?.writes).toEqual(['south'])

  // Bo switches, or works in both at once.
  expect(await sys(scopeSession(bo))).toMatchObject({ held: [north, south], active: 'north' })
  expect(await sys(scopeSession(bo, 'south'))).toMatchObject({ active: 'south', key: 'south' })
  expect(await sys(scopeSession(bo, null))).toMatchObject({ active: null, key: 'north+south' })

  // Asking for a scope that isn't held changes nothing.
  expect(await sys(scopeSession(nora, 'south'))).toMatchObject({ active: 'north', key: 'north' })

  // Head office is offered every scope there is.
  expect(await sys(scopeSession(hana, null))).toMatchObject({
    held: [north, south],
    active: null,
    key: '*',
  })

  expect(await sys(scopeSession(otto))).toEqual({
    held: [],
    active: null,
    key: '',
    canWrite: false,
    writes: [],
  })
})

// ── The boundary ────────────────────────────────────────────────────────────

/** An endpoint of the app's own, in plain promises: it lists contacts through `@swirls/spools/extensions`. */
const appRoute = apiRoute('test.contacts', async ({ user }) => {
  const contacts = await api.listRecords({ objectKey: 'contacts', limit: 500, relations: 'none' })
  return Response.json({ user: user.id, contacts: contacts.map((c) => String(c.name)).toSorted() })
})

/** An endpoint of the framework's own, written with Effect. */
const frameworkRoute = boundary.apiRoute('test.count', () =>
  Effect.map(records.countMatching({ objectKey: 'contacts' }), (count) => Response.json({ count })),
)

const listed = async (who: Who | null, scopeCookie?: string) => {
  const request = requestFrom(who, '/api/test/contacts', scopeCookie)
  const response = await appRoute({ request, params: {} })
  return response.status === 200 ? (await response.json()).contacts : response.status
}

const counted = async (who: Who | null, scopeCookie?: string) => {
  const request = requestFrom(who, '/api/test/count', scopeCookie)
  const response = await frameworkRoute({ request, params: {} })
  return response.status === 200 ? (await response.json()).count : response.status
}

test('a scope that is not one of this Spool’s gives its holder nothing, whatever role they hold it with', async () => {
  // As with Clerk organizations left open: Ned, who reads North, and Otto, who holds nothing,
  // each make an organization of their own at the sign-in provider and are its admin. The
  // resolver hands that on as a scope held with a role that writes.
  const before = { ned: grants[ned.id], otto: grants[otto.id] }
  const own = { title: 'Mine alone', body: '' }

  try {
    grants[ned.id] = [...(before.ned ?? []), { scope: 'org_ned_made', role: 'member' }]
    grants[otto.id] = [{ scope: 'org_otto_made', role: 'member' }]

    // It is not a scope, so it is not held: each is told what they were told before.
    expect(await sys(scopeSession(ned))).toMatchObject({ canWrite: false, writes: [] })
    expect((await sys(scopeSession(ned)))?.held).toEqual([{ key: 'north', label: 'North' }])
    expect(await sys(scopeSession(otto))).toMatchObject({ held: [], canWrite: false, writes: [] })
    expect(await sys(Scopes.use((scopes) => scopes.grants(otto)))).toEqual([])

    // And nobody is given the made-up scope by asking to work in it.
    expect(await sys(scopeSession(otto, 'org_otto_made'))).toMatchObject({ active: null })

    for (const [who, person] of [
      ['ned', ned],
      ['otto', otto],
    ] as const) {
      // What is shared is changed by whoever writes some scope. They write none.
      await expect(
        as(who, service.createRecord('products', { name: 'Planted crate' }, person)),
      ).rejects.toThrow('not change them')

      await expect(
        as(who, service.updateRecord('products', ids.product, { sku: 'TAKEN' }, person)),
      ).rejects.toThrow('not change them')

      await expect(as(who, service.deleteRecord('products', ids.product, person))).rejects.toThrow(
        'not change them',
      )

      await expect(
        as(who, views.createView('contacts', { label: 'Planted view', type: 'table' }, person.id)),
      ).rejects.toThrow('not change the views everyone shares')

      await expect(as(who, files.createFolder(null, 'Planted folder'))).rejects.toThrow(
        'not change them',
      )

      await expect(
        as(
          who,
          workspace.createNote({ ...own, objectKey: 'products', recordId: ids.product }, person),
        ),
      ).rejects.toThrow()

      const crate = await sys(records.getRecord('products', ids.product))

      if (!crate) {
        throw new Error('The world has no product')
      }

      await expect(
        as(
          who,
          runTarget('local:probe', {
            objectKey: 'products',
            record: crate,
            actor: person,
            trigger: 'action:probe',
          }),
        ),
      ).rejects.toThrow('not change them')

      // A record of the made-up scope can't be filed either: it is no branch.
      await expect(
        as(
          who,
          service.createRecord('contacts', { name: 'Planted', branch: `org_${who}_made` }, person),
        ),
      ).rejects.toThrow()
    }

    expect((await sys(records.getRecord('products', ids.product)))?.sku).toBe('CR-1')
    expect(await sys(records.listRecords({ objectKey: 'products', q: 'Planted' }))).toEqual([])
    expect(await sys(records.listRecords({ objectKey: 'contacts', q: 'Planted' }))).toEqual([])
    expect(JSON.stringify(await sys(views.resolveViews('contacts')))).not.toContain('Planted')
  } finally {
    grants[ned.id] = before.ned ?? []
    grants[otto.id] = before.otto ?? []
  }
})

test('the scopes a person can hold are the config’s options, and for a field with none, the ones the resolver lists', async () => {
  // Branches are a select's options. A depot's scope is a region, a relation: its scopes are
  // the ones the resolver lists, and no others.
  const listed = { key: 'region_listed', label: 'Listed region' }
  const before = grants[otto.id]

  try {
    grants[otto.id] = [
      { scope: 'region_listed', role: 'member' },
      { scope: 'region_unlisted', role: 'member' },
      { scope: '*', role: 'member' },
      { scope: '', role: 'member' },
    ]

    // Not listed yet: neither is a scope.
    expect(await sys(Scopes.use((scopes) => scopes.grants(otto)))).toEqual([])
    // The server says at start-up when a field like that has no scopes listed at all.
    expect(unlistedNotice(0)).toContain('depots')
    expect(unlistedNotice(2)).toBeNull()

    branches.push(listed)

    expect(await sys(Scopes.use((scopes) => scopes.grants(otto)))).toEqual([
      { scope: 'region_listed', role: 'member' },
    ])

    expect((await sys(Scopes.use((scopes) => scopes.list))).map((each) => each.key)).toEqual([
      'north',
      'south',
      'region_listed',
    ])

    // A role that reaches every scope is not a scope's, and counts as the resolver says.
    expect(await sys(Scopes.use((scopes) => scopes.grants(hana)))).toEqual([
      { scope: '*', role: 'headOffice' },
    ])
  } finally {
    grants[otto.id] = before ?? []
    const at = branches.indexOf(listed)

    if (at >= 0) {
      branches.splice(at, 1)
    }
  }
})

test('a route still answers nobody who is signed out', async () => {
  expect(await listed(null)).toBe(401)
  expect(await counted(null)).toBe(401)
  expect(await counted('hana')).toBe(3)
})

test('a signed-in request is given its scope by the boundary, not by the route', async () => {
  const north = ['Nell Crossing', 'Nina Alder']

  // The framework's own route did nothing to ask for a scope.
  expect(await counted('nora')).toBe(2)
  expect(await counted('sam')).toBe(1)
  expect(await counted('otto')).toBe(0)

  // The app's own code, called from the route, works as the person does.
  expect(await listed('nora')).toEqual(north)
  expect(await listed('otto')).toEqual([])
})

test('the scope a request asks for is a preference, checked against what the person holds', async () => {
  const north = ['Nell Crossing', 'Nina Alder']

  // Bo switches with the cookie.
  expect(await listed('bo')).toEqual(north)
  expect(await listed('bo', 'south')).toEqual(['Sofia Birch'])
  expect(await listed('bo', '*')).toHaveLength(3)
  expect(await counted('hana', 'south')).toBe(1)

  // Nora sets the cookie herself. It gets her nothing.
  expect(await listed('nora', 'south')).toEqual(north)
  expect(await listed('nora', '*')).toEqual(north)
  expect(await counted('nora', 'south')).toBe(2)
  expect(await counted('otto', 'north')).toBe(0)
})

// ── The assistant's chats ───────────────────────────────────────────────────

/** An agent engine whose chats are everyone's (one key for the project) or each person's own. */
const engine = (shared: boolean) => {
  const chat: AssistantChat = {
    listSessions: async () => [],
    createSession: async () => ({ sessionId: 'chat' }),
    getMessages: async () => ({ messages: [] }),
    forwardSend: async () => new Response('ok'),
    forwardResumeStream: async () => new Response('ok'),
    deleteSession: async () => true,
    regenerate: false,
    shared,
  }

  return Layer.succeed(
    Agents,
    Agents.of({
      configured: Effect.succeed(true),
      executeWorkflow: () => Effect.succeed({ skipped: true, reason: 'test' }),
      chat: Effect.succeed(chat),
    }),
  )
}

test('the assistant is refused while its chats are shared by everyone, and says what to set up', async () => {
  try {
    await installWorld({ agents: engine(true) })
    await expect(as('nora', assistantChat)).rejects.toThrow(SHARED_CHATS)
    await expect(as('hana', assistantChat, null)).rejects.toThrow('federation')

    // Each person's chats their own: the assistant is there.
    await installWorld({ agents: engine(false) })
    expect((await as('nora', assistantChat))?.shared).toBe(false)
  } finally {
    await installWorld()
  }
})

test('the team is worked out by asking about several people at a time, and each person once a minute at most', async () => {
  let asking = 0
  let most = 0
  let asked = 0

  // A resolver that takes a moment to answer, as one over the network does, and counts.
  const slow = Layer.succeed(
    Scopes,
    Scopes.of({
      grants: (user) =>
        Effect.gen(function* () {
          asked++
          asking++
          most = Math.max(most, asking)
          yield* Effect.sleep('20 millis')
          asking--
          return [...(grants[user.id] ?? [])]
        }),
      list: Effect.succeed([...branches]),
    }),
  )

  try {
    await installWorld({ scopes: slow })

    const twice = Effect.gen(function* () {
      const users = yield* Users
      asked = 0
      const first = yield* users.team
      const forTheFirst = asked
      const second = yield* users.team
      return { first, second, forTheFirst, forBoth: asked }
    })

    const { first, second, forTheFirst, forBoth } = await as('nora', twice)

    expect(column(first, 'name')).toEqual(['Bo Both', 'Hana Office', 'Ned Northview', 'Nora North'])
    expect(second).toEqual(first)
    // Everyone on the access list was asked about, together and not one after another.
    expect(forTheFirst).toBe(Object.keys(people).length)
    expect(most).toBeGreaterThan(1)
    expect(most).toBeLessThanOrEqual(8)
    // And nobody again for the second list.
    expect(forBoth).toBe(forTheFirst)
  } finally {
    await installWorld()
  }
})
