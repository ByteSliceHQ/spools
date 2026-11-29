import { describe, expect, test } from 'bun:test'

import { Effect, Layer } from 'effect'

import { everyScopeUnnamed, scopesUnnamed, toGrants } from '../../src/adapters/auth/clerk/server'
import { crmConfigSchema } from '../../src/crm/config-schema'
import { createMemory } from '../../src/crm/memory'
import {
  accessFrom,
  grantNow,
  NO_ACCESS,
  type ScopeAccess,
  scopeColumnOf,
  type ScopeGrant,
  type ScopeRoles,
  scopeKey,
  SYSTEM_ACCESS,
  writeReach,
  WRITES_EVERYTHING,
} from '../../src/crm/scopes'
import { createIndexStore, type QuickIndex, recentsKey } from '../../src/crm/search'
import { pageReach } from '../../src/crm/ui/write-reach'
import { Scopes, wantedScope } from '../../src/server/scopes'
import { testRuntime } from '../../src/testing/run'
import scoped from '../fixtures/scoped.config.json' with { type: 'json' }

// Record scopes, the parts that need no database: the config's checks, what a
// person may reach from what they hold, and what the browser keeps when the
// scope changes.

describe('scopes in crm.config.json', () => {
  const problems = (scopes: unknown) => {
    const result = crmConfigSchema.safeParse({ ...scoped, scopes })
    return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
  }

  test('a config without scopes has none, and one with them names objects, fields and roles', () => {
    const { scopes: _scopes, ...unscoped } = scoped
    expect(crmConfigSchema.parse(unscoped).scopes).toBeUndefined()

    expect(crmConfigSchema.parse(scoped).scopes).toEqual({
      label: 'Branch',
      labelPlural: 'Branches',
      objects: { companies: 'branch', contacts: 'branch', deals: 'branch', depots: 'region' },
      roles: {
        member: { write: true, all: false },
        viewer: { write: false, all: false },
        headOffice: { write: true, all: true },
      },
    })
  })

  test('the scope field must be a select, text or relation field of an object the config has', () => {
    const roles = scoped.scopes.roles
    expect(problems({ objects: { contacts: 'branch' }, roles })).toEqual([])
    expect(problems({ objects: { contacts: 'company' }, roles })).toEqual([])

    expect(problems({ objects: { suppliers: 'branch' }, roles })).toEqual([
      'scopes.objects.suppliers: unknown object "suppliers"',
    ])

    for (const field of ['region', 'owner', 'email']) {
      expect(problems({ objects: { contacts: field }, roles })).toEqual([
        `scopes.objects.contacts: "${field}" must be a select, text or relation field on contacts, and not encrypted`,
      ])
    }

    expect(problems({ objects: {}, roles })).toEqual([
      'scopes.objects: name at least one object and the field that holds its scope',
    ])

    expect(problems({ objects: { contacts: 'branch' }, roles: {} })).toEqual([
      'scopes.roles: name at least one role, e.g. { "member": { "write": true } }',
    ])
  })
})

describe('what a person may reach', () => {
  const roles: ScopeRoles = {
    member: { write: true, all: false },
    viewer: { write: false, all: false },
    headOffice: { write: true, all: true },
    auditor: { write: false, all: true },
  }

  const north: ScopeGrant = { scope: 'north', role: 'member' }
  const south: ScopeGrant = { scope: 'south', role: 'member' }

  const only = (scope: string, write = true): ScopeAccess => ({
    read: [scope],
    write: write ? [scope] : [],
    active: scope,
  })

  test('one scope: its records, and new records go to it', () => {
    expect(accessFrom(roles, [north])).toEqual(only('north'))
    expect(accessFrom(roles, [{ scope: 'north', role: 'viewer' }])).toEqual(only('north', false))
  })

  test('several scopes: one at a time, or all of them with nothing active', () => {
    expect(accessFrom(roles, [north, south])).toEqual(only('north'))
    expect(accessFrom(roles, [north, south], 'south')).toEqual(only('south'))

    expect(accessFrom(roles, [north, south], null)).toEqual({
      read: ['north', 'south'],
      write: ['north', 'south'],
      active: null,
    })

    // Read-only in one of them.
    expect(accessFrom(roles, [{ scope: 'north', role: 'viewer' }, south], null)).toEqual({
      read: ['north', 'south'],
      write: ['south'],
      active: null,
    })
  })

  test('a scope that is not held is never taken on the asker’s word', () => {
    expect(accessFrom(roles, [north], 'south')).toEqual(only('north'))
    expect(accessFrom(roles, [], 'north')).toEqual(NO_ACCESS)
    expect(accessFrom(roles, [], null)).toEqual(NO_ACCESS)
    // `*` is a scope key only for a role that reaches every scope.
    expect(accessFrom(roles, [{ scope: '*', role: 'member' }], null)).toEqual(NO_ACCESS)
  })

  test('a role that reaches every scope does, read-write or read-only, and can narrow to one', () => {
    const office: ScopeGrant = { scope: '*', role: 'headOffice' }
    const everything: ScopeAccess = { read: 'all', write: 'all', active: null }
    expect(accessFrom(roles, [office], null)).toEqual(everything)
    expect(accessFrom(roles, [office])).toEqual(everything)
    // A person is never the system, whatever their role.
    expect(accessFrom(roles, [office], null).system).toBeUndefined()
    expect(SYSTEM_ACCESS.system).toBe(true)
    expect(accessFrom(roles, [office], 'south')).toEqual(only('south'))

    // Granted in one scope, it still reaches all of them.
    expect(accessFrom(roles, [{ scope: 'north', role: 'headOffice' }], 'south')).toEqual(
      only('south'),
    )

    expect(accessFrom(roles, [{ scope: '*', role: 'auditor' }], null)).toEqual({
      read: 'all',
      write: [],
      active: null,
    })
  })

  test('a role the config does not have gives nothing', () => {
    expect(accessFrom(roles, [{ scope: 'north', role: 'owner' }])).toEqual(NO_ACCESS)
    expect(accessFrom(roles, [{ scope: 'north', role: 'constructor' }])).toEqual(NO_ACCESS)
  })

  test('an access has a short name for what it can read', () => {
    expect(scopeKey(only('north'))).toBe('north')
    expect(scopeKey({ read: ['south', 'north'], write: [], active: null })).toBe('north+south')
    expect(scopeKey(SYSTEM_ACCESS)).toBe('*')
    expect(scopeKey(NO_ACCESS)).toBe('')
  })
})

describe('which edit controls a person is shown', () => {
  const config = crmConfigSchema.parse(scoped)

  const session = (writes: 'all' | string[]) => ({
    canWrite: writes === 'all' || writes.length > 0,
    writes,
  })

  const alder = { id: 'a', name: 'Alder Works', branch: 'north' }
  const birch = { id: 'b', name: 'Birch Supply', branch: 'south' }

  test('a Spool without scopes shows every control, as it always has', () => {
    for (const reach of [writeReach(null), writeReach(undefined), WRITES_EVERYTHING]) {
      expect(reach.any).toBe(true)
      expect(reach.scoped('south')).toBe(true)
      expect(reach.scoped(null)).toBe(true)
      expect(reach.hanging('south')).toBe(true)
    }

    const page = pageReach(null, config)
    expect(page.any).toBe(true)
    expect(page.record('contacts', birch)).toBe(true)
    expect(page.record('products', { id: 'p' })).toBe(true)
    expect(page.hanging('south')).toBe(true)
  })

  test('whoever writes no scope is shown none, on shared records and their own scope’s alike', () => {
    const reach = writeReach(session([]))
    expect(reach.any).toBe(false)
    expect(reach.scoped('north')).toBe(false)
    expect(reach.scoped(undefined)).toBe(false)
    expect(reach.hanging('north')).toBe(false)
    expect(reach.hanging('*')).toBe(false)
    expect(reach.hanging(null)).toBe(false)

    const page = pageReach(session([]), config)
    expect(page.record('contacts', alder)).toBe(false)
    expect(page.record('products', { id: 'p' })).toBe(false)
    expect(page.record('contacts', null)).toBe(false)

    // What the session says about writing at all is kept to, whatever else it lists.
    expect(writeReach({ canWrite: false, writes: ['north'] }).scoped('north')).toBe(false)
  })

  test('a record’s controls follow the record’s own scope, for someone who writes some and reads others', () => {
    const reach = writeReach(session(['north']))
    expect(reach.any).toBe(true)
    expect(reach.scoped('north')).toBe(true)
    expect(reach.scoped('south')).toBe(false)
    // A record with no scope is only a role's that writes them all.
    expect(reach.scoped(null)).toBe(false)
    expect(reach.scoped('')).toBe(false)
    expect(writeReach(session('all')).scoped(null)).toBe(true)
    // A scope the page wasn't given: shown, and the server says.
    expect(reach.scoped(undefined)).toBe(true)

    // Tasks and notes carry a copy of their record's scope.
    expect(reach.hanging('north')).toBe(true)
    expect(reach.hanging('south')).toBe(false)
    expect(reach.hanging('*')).toBe(true)
    expect(reach.hanging(null)).toBe(true)
    expect(reach.hanging(undefined)).toBe(true)
  })

  test('a page reads a record’s scope from the record it holds', () => {
    const page = pageReach(session(['north']), config)
    expect(page.any).toBe(true)
    expect(page.record('contacts', alder)).toBe(true)
    expect(page.record('contacts', birch)).toBe(false)
    expect(page.record('contacts', { id: 'c', branch: null })).toBe(false)

    expect(pageReach(session('all'), config).record('contacts', { id: 'c', branch: null })).toBe(
      true,
    )

    // A shared object's records are anyone's who writes anything.
    expect(page.record('products', { id: 'p', branch: 'south' })).toBe(true)
    // A record the page holds without its scope, or doesn't hold yet: shown, and the server says.
    expect(page.record('contacts', { id: 'c' })).toBe(true)
    expect(page.record('contacts', undefined)).toBe(true)
    expect(page.record('nothing', birch)).toBe(true)
    expect(page.hanging('south')).toBe(false)
  })

  test('a scope kept in a relation is read from the relation’s id', () => {
    const byRegion = {
      scopes: { objects: { sites: 'region' } },
      objects: {
        sites: { fields: { name: { type: 'text' }, region: { type: 'relation' } } },
        regions: { fields: { name: { type: 'text' } } },
      },
    }

    expect(scopeColumnOf(byRegion, 'sites')).toBe('regionId')
    expect(scopeColumnOf(byRegion, 'regions')).toBeUndefined()
    expect(scopeColumnOf(config, 'contacts')).toBe('branch')
    expect(scopeColumnOf(config, 'constructor')).toBeUndefined()

    const page = pageReach(session(['r1']), byRegion)
    expect(page.record('sites', { id: 's', regionId: 'r1' })).toBe(true)
    expect(page.record('sites', { id: 's', regionId: 'r2' })).toBe(false)
  })
})

describe('the scope a request asks to work in', () => {
  const cookie = (value: string) => new Headers({ cookie: value })

  test('comes from its cookie: a scope, all of mine, or nothing said', () => {
    expect(wantedScope(cookie('theme=dark; spools-scope=south'))).toBe('south')
    expect(wantedScope(cookie('spools-scope=*'))).toBeNull()
    expect(wantedScope(cookie('spools-scope=north%2Bwest'))).toBe('north+west')
  })

  test('says nothing when the request does not', () => {
    expect(wantedScope(new Headers())).toBeUndefined()
    expect(wantedScope(cookie('theme=dark'))).toBeUndefined()
  })
})

describe('what the browser keeps when the scope changes', () => {
  const index = (scope: string, title: string, at: string): QuickIndex => ({
    at,
    scope,
    objects: { contacts: { fields: [], rows: [[`${scope}-1`, title, '']], total: 1 } },
    notes: { rows: [[`${scope}-note`, `${title} pricing`, 'contacts', `${scope}-1`]], total: 1 },
    views: [],
  })

  test('an index read for one scope is dropped, not merged, when the server answers for another', async () => {
    let scope = 'north'
    const asked: (string | undefined)[] = []

    const store = createIndexStore(
      async (since) => {
        asked.push(since)
        // Asked what changed since: nothing did. The counts add up, so today the old rows are kept.
        return since === undefined
          ? index(
              scope,
              scope === 'north' ? 'Nina Alder' : 'Sofia Birch',
              '2026-01-01T00:00:00.000Z',
            )
          : {
              ...index(scope, '', since),
              objects: { contacts: { fields: [], rows: [], total: 1 } },
              notes: { rows: [], total: 1 },
            }
      },
      { freshMs: 0 },
    )

    expect(JSON.stringify(await store.refresh())).toContain('Nina Alder')

    // The person switches to South. The next answer is South's.
    scope = 'south'
    const after = await store.refresh()
    expect(JSON.stringify(after)).not.toContain('Alder')
    expect(JSON.stringify(after)).toContain('Sofia Birch')
    expect(after.scope).toBe('south')
    // It was fetched whole, not as changes to the North index.
    expect(asked.at(-1)).toBeUndefined()
  })

  test('picker answers and titles remembered for one scope are forgotten when the session is for another', async () => {
    let scope = 'north'
    let dropped = 0
    const asked: string[] = []

    const memory = createMemory({
      session: async () => ({ scope }),
      search: async (objectKey: string, q: string) => {
        asked.push(`${scope}:${objectKey}:${q}`)
        return scope
      },
      title: async () => scope,
      usable: () => true,
      scopeOf: (session: { scope: string }) => session.scope,
      onScopeChange: () => dropped++,
      remember: true,
      sessionFreshMs: 0,
    })

    await memory.session()
    expect(await memory.search('companies', 'a')).toBe('north')
    expect(await memory.search('companies', 'a')).toBe('north')
    expect(asked).toEqual(['north:companies:a'])
    expect(dropped).toBe(0)

    // The person switched scope in another tab: the next session this tab is given says so.
    scope = 'south'
    memory.keep({ scope })
    expect(dropped).toBe(1)
    expect(await memory.search('companies', 'a')).toBe('south')
    expect(await memory.title('companies', 'id')).toBe('south')
    expect(asked).toEqual(['north:companies:a', 'south:companies:a'])
  })

  test('recently opened records are kept per scope in the browser', () => {
    expect(recentsKey()).toBe('crm-recent')
    expect(recentsKey('north')).toBe('crm-recent:north')
    expect(recentsKey('north+south')).not.toBe(recentsKey('north'))
  })

  test('the index store can be emptied at once, for the moment of a switch', async () => {
    const store = createIndexStore(async () =>
      index('north', 'Nina Alder', '2026-01-01T00:00:00.000Z'),
    )

    await store.refresh()
    expect(store.get()).toBeDefined()
    store.clear()
    expect(store.get()).toBeUndefined()
  })
})

describe('Clerk organizations as record scopes', () => {
  test('a membership is the organization’s id and the role without Clerk’s prefix', () => {
    expect(
      toGrants(
        [
          { role: 'org:member', organization: { id: 'org_1', slug: 'north', name: 'North' } },
          { role: 'org:admin', organization: { id: 'org_2', slug: null, name: 'Head office' } },
          { role: 'viewer', organization: { id: 'org_3', slug: 'south', name: 'South' } },
        ],
        { roles: [], from: [] },
        ['org_1', 'org_2', 'org_3'],
      ),
    ).toEqual([
      { scope: 'org_1', role: 'member' },
      { scope: 'org_2', role: 'admin' },
      { scope: 'org_3', role: 'viewer' },
    ])
  })

  test('only the organizations named are scopes: one a person made for themselves gives nothing', () => {
    const memberships = [
      { role: 'org:viewer', organization: { id: 'org_1', slug: 'north', name: 'North' } },
      // Made at Clerk by the person themselves, who is its admin.
      { role: 'org:admin', organization: { id: 'org_mine', slug: 'mine', name: 'Mine' } },
      { role: 'org:member', organization: { id: 'org_also_mine', slug: null, name: 'Also mine' } },
    ]

    const roles = {
      viewer: { write: false, all: false },
      member: { write: true, all: false },
      admin: { write: true, all: false },
    }

    const grants = toGrants(memberships, { roles: [], from: [] }, ['org_1'])
    expect(grants).toEqual([{ scope: 'org_1', role: 'viewer' }])
    // They read North, as they did, and write nothing: not their own organization, and so nothing shared.
    expect(accessFrom(roles, grants, null)).toEqual({ read: ['org_1'], write: [], active: null })

    // With none named no organization is a scope, and the server says so when it starts.
    expect(toGrants(memberships, { roles: [], from: [] }, [])).toEqual([])
    expect(scopesUnnamed([])).toContain('no organization is a scope')
    expect(scopesUnnamed(['org_1'])).toBeNull()
  })

  test('a slug is never the scope: renaming an organization to another’s slug takes nothing over', () => {
    // Whoever administers org_9 has renamed its slug to the one North's records were known by.
    const renamed = [
      { role: 'org:member', organization: { id: 'org_9', slug: 'north', name: 'North' } },
    ]

    expect(toGrants(renamed, { roles: [], from: [] }, ['org_9'])).toEqual([
      { scope: 'org_9', role: 'member' },
    ])
  })
})

describe('scopes in crm.config.json: defaults', () => {
  test('a scope field can’t have a default', () => {
    const withDefault = structuredClone(scoped)
    Object.assign(withDefault.objects.contacts.fields.branch, { default: 'north' })
    const result = crmConfigSchema.safeParse(withDefault)
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual(['scopes.objects.contacts'])
    expect(result.error?.issues[0]?.message).toContain("can't have a default")
  })
})

describe('Clerk: roles that reach every scope', () => {
  const memberships = [
    { role: 'org:headOffice', organization: { id: 'org_1', slug: 'head-office', name: 'Office' } },
    // An organization someone made for themselves, with themselves as head office.
    { role: 'org:headOffice', organization: { id: 'org_9', slug: 'my-own', name: 'Mine' } },
    { role: 'org:member', organization: { id: 'org_2', slug: 'north', name: 'North' } },
  ]

  test('count only from the organizations named', () => {
    const only = { roles: ['headOffice'], from: ['org_1'] }

    expect(toGrants(memberships, only, ['org_2'])).toEqual([
      { scope: 'org_1', role: 'headOffice' },
      { scope: 'org_2', role: 'member' },
    ])

    // With the made-up organization alone, the role gives nothing.
    expect(toGrants(memberships.slice(1), only, ['org_2'])).toEqual([
      { scope: 'org_2', role: 'member' },
    ])
  })

  test('with no organization named, no membership gives one: Clerk’s own admin of any organization is not head office', () => {
    // The config's role that reaches every scope is called "admin", as Clerk's built-in role is.
    const roles = { admin: { write: true, all: true }, member: { write: true, all: false } }

    const anyAdmin = [
      { role: 'org:admin', organization: { id: 'org_7', slug: 'north', name: 'North' } },
      { role: 'org:member', organization: { id: 'org_8', slug: 'south', name: 'South' } },
    ]

    const grants = toGrants(anyAdmin, { roles: ['admin'], from: [] }, ['org_7', 'org_8'])
    expect(grants).toEqual([{ scope: 'org_8', role: 'member' }])

    expect(accessFrom(roles, grants, null)).toEqual({
      read: ['org_8'],
      write: ['org_8'],
      active: null,
    })

    // And the same when the organizations are named and this isn't one of them.
    expect(toGrants(anyAdmin, { roles: ['admin'], from: ['org_1'] }, ['org_7', 'org_8'])).toEqual(
      grants,
    )
  })

  test('the server says at start-up when nobody can hold a role that reaches every scope', () => {
    expect(everyScopeUnnamed(['headOffice'], [])).toContain('nobody reaches every scope')
    expect(everyScopeUnnamed(['headOffice'], [])).toContain('"headOffice"')
    expect(everyScopeUnnamed(['headOffice'], ['org_1'])).toBeNull()
    // A config with no such role has nothing to name.
    expect(everyScopeUnnamed([], [])).toBeNull()
  })
})

describe('a grant, when it is used', () => {
  const north = { read: ['north'], write: ['north'], active: 'north' } as const

  test('reaches no more than it stated and no more than its person holds now', () => {
    // Held as before: as stated.
    expect(grantNow(north, { read: ['north', 'south'], write: ['north'], active: null })).toEqual(
      north,
    )

    // Head office holds everything: still only what the grant stated.
    expect(grantNow(north, { read: 'all', write: 'all', active: null })).toEqual(north)

    // Now read-only there: it reads, and writes nothing.
    expect(grantNow(north, { read: ['north'], write: [], active: 'north' })).toEqual({
      read: ['north'],
      write: [],
      active: 'north',
    })
  })

  test('is no grant once the scope it was for is gone', () => {
    expect(grantNow(north, { read: ['south'], write: ['south'], active: 'south' })).toBeNull()
    expect(grantNow(north, { read: [], write: [], active: null })).toBeNull()

    // A grant for every scope, for someone who now holds none.
    expect(
      grantNow({ read: 'all', write: 'all', active: null }, { read: [], write: [], active: null }),
    ).toBeNull()
  })

  test('a grant that never read a scope, for a shared object’s record, stands as it was', () => {
    const shared = { read: [], write: [], active: null }
    expect(grantNow(shared, { read: ['north'], write: ['north'], active: 'north' })).toEqual(shared)
  })

  test('a grant for every scope is cut down to what its person holds', () => {
    expect(
      grantNow(
        { read: 'all', write: 'all', active: null },
        { read: ['north', 'south'], write: ['north'], active: null },
      ),
    ).toEqual({ read: ['north', 'south'], write: ['north'], active: null })
  })
})

describe('who holds what is kept for a minute', () => {
  test('the provider is asked once per person, not on every call', async () => {
    let asked = 0

    const provider = Layer.succeed(
      Scopes,
      Scopes.of({
        grants: () => Effect.sync(() => [{ scope: 'north', role: `member${asked++}` }]),
        list: Effect.sync(() => [{ key: `north${asked++}`, label: 'North' }]),
      }),
    )

    const rt = testRuntime(Scopes.cached(provider))
    const nora = { id: 'user_nora', email: 'nora@example.com', name: 'Nora' }
    const sam = { id: 'user_sam', email: 'sam@example.com', name: 'Sam' }
    const grants = (user: typeof nora) => rt.runPromise(Scopes.use((s) => s.grants(user)))

    expect(await grants(nora)).toEqual(await grants(nora))
    expect(asked).toBe(1)
    await grants(sam)
    expect(asked).toBe(2)
    await rt.runPromise(Scopes.use((s) => s.list))
    await rt.runPromise(Scopes.use((s) => s.list))
    expect(asked).toBe(3)
    await rt.dispose()
  })
})

describe('the store underneath the guard', () => {
  // `makeStore` (and `storeLayer`, which calls it) puts every store behind the scope guard. What
  // is underneath it (a backend, and the pieces a backend is made of: `sqlBackend`, `findWith`,
  // `rowsOf`, the statements of sql.ts) reads and writes every row, so only a database adapter
  // may reach for it. The framework's own code asks for the `Store` service.
  const src = new URL('../../src/', import.meta.url).pathname

  const underneath = [
    /from '[^']*\/store\/sql-store'/,
    /from '[^']*\/store\/sql'/,
    /\bimport\b[^;]*\b(sqlBackend|findWith|rowsOf)\b[^;]*\bfrom\b/,
  ]

  const allowed = (path: string) =>
    path.startsWith('adapters/database/') ||
    // What an adapter outside this package builds its store from.
    path === 'adapter.ts' ||
    // The store itself, and its halves.
    path.startsWith('server/store/')

  test('only a database adapter and the store itself import it', async () => {
    const reaching: string[] = []

    for await (const path of new Bun.Glob('**/*.{ts,tsx}').scan(src)) {
      const text = await Bun.file(`${src}${path}`).text()

      if (!allowed(path) && underneath.some((pattern) => pattern.test(text))) {
        reaching.push(path)
      }
    }

    expect(reaching).toEqual([])
  })

  test('inside the store, only the adapters’ own halves use a backend’s pieces', async () => {
    // scope.ts, records and everything else go through the store they are given.
    for (const path of ['server/store/scope.ts', 'server/store/hold.ts', 'server/store/query.ts']) {
      const text = await Bun.file(`${src}${path}`).text()
      expect(underneath.some((pattern) => pattern.test(text))).toBe(false)
    }
  })
})
