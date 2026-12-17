import { afterAll, expect, test } from 'bun:test'

import { Effect } from 'effect'

import * as access from '../../src/server/access'
import { asPerson } from '../../src/server/object-access'
import * as records from '../../src/server/records'
import * as roles from '../../src/server/roles'
import { TeamRole } from '../../src/server/store/tables'
import * as team from '../../src/server/team'
import * as workspace from '../../src/server/workspace'
import { db } from '../../src/testing/run'
import { as, ids, people, scopedWorld, sys } from './scopes-world'

// Roles against a real database, in the scoped world: its config
// (tests/fixtures/scoped.config.json) has four roles and names Hana as the admin.

scopedWorld()

const { nora, ned, hana } = people
const pending = `soon.${Date.now()}@example.com`

afterAll(async () => {
  for (const email of [nora.email, ned.email, pending]) {
    await db.remove(TeamRole, { where: { email } })
  }
})

test('only an admin sees the team or sets a role', async () => {
  const refused = await as(
    'nora',
    Effect.flip(roles.setRoles(nora, { email: nora.email, roles: ['manager'] })),
  )

  expect(refused.message).toBe('Only an admin can see or set roles')
  expect((await as('nora', Effect.flip(roles.listTeam(nora, [nora])))).message).toContain('admin')
  expect(await as('nora', roles.rolesOf(nora))).toEqual([])
})

test('an admin gives someone exactly the roles named, in the order the config has them', async () => {
  const set = (list: string[]) =>
    as('hana', roles.setRoles(hana, { email: nora.email, roles: list }), null)

  expect((await set(['designer', 'sales'])).roles).toEqual(['sales', 'designer'])
  expect(await as('nora', roles.rolesOf(nora))).toEqual(['sales', 'designer'])

  // Said again with one fewer: that one goes, the other stays.
  await set(['designer'])

  expect(await as('nora', roles.rolesOf({ id: nora.id, email: nora.email.toUpperCase() }))).toEqual(
    ['designer'],
  )

  expect(await as('nora', roles.roleSession(nora))).toEqual({ held: ['designer'], admin: false })
  expect(await as('hana', roles.roleSession(hana), null)).toEqual({ held: [], admin: true })
})

test('a role the config lacks, or an address the Spool does not let in, is refused', async () => {
  const set = (email: string, list: string[]) =>
    as('hana', Effect.flip(roles.setRoles(hana, { email, roles: list })), null)

  expect((await set(nora.email, ['pilot'])).message).toBe('Unknown role "pilot"')

  expect((await set('someone@elsewhere.test', ['sales'])).message).toContain(
    "is not on the Spool's access list",
  )
})

test('someone can be given a role before they have signed in', async () => {
  await as('hana', roles.setRoles(hana, { email: pending, roles: ['office'] }), null)

  const { people: team, managedIn } = await as('hana', roles.listTeam(hana, [nora, hana]), null)

  // The Spool keeps these roles itself: a front end's team page sets them.
  expect(managedIn).toBeNull()
  const row = (email: string) => team.find((p) => p.email === email)

  expect(row(pending)).toEqual({
    email: pending,
    name: pending,
    signedIn: false,
    admin: false,
    roles: ['office'],
  })

  expect(row(nora.email)).toMatchObject({ signedIn: true, roles: ['designer'] })
  expect(row(hana.email)).toMatchObject({ signedIn: true, admin: true, roles: [] })
  // The role is theirs the moment they sign in with that address.
  expect(await sys(roles.rolesOf({ id: 'user_not_yet', email: pending }))).toEqual(['office'])
})

test("a role decides which of a pipeline's records are yours", async () => {
  const deal = (title: string, named: Record<string, string>) =>
    sys(
      records.createRecord(
        'deals',
        { title, stage: 'open', value: '10', branch: 'north', ...named },
        'test',
      ),
    )

  const made = [
    await deal('Sold by Nora', { owner: nora.id }),
    await deal('Designed by Nora', { designer: nora.id }),
    await deal('Sold by Ned, designed by Nora', { owner: ned.id, designer: nora.id }),
  ]

  try {
    const summary = async (held: string[]) => {
      const s = await as('nora', workspace.pipelineSummary(nora.id, held))
      return s && [s.whose, s.owners, s.count]
    }

    expect(await summary(['sales'])).toEqual(['mine', ['owner'], 1])
    expect(await summary(['designer'])).toEqual(['mine', ['designer'], 2])
    expect(await summary(['sales', 'designer'])).toEqual(['mine', ['owner', 'designer'], 3])
    // Shown the team: every open deal she may read, the seeded one included.
    expect(await summary(['manager'])).toEqual(['team', ['owner', 'designer'], 4])
    // The office has no pipeline on its Home, unless another role of theirs does.
    expect(await summary(['office'])).toBeNull()
    expect(await summary(['office', 'sales'])).toEqual(['mine', ['owner'], 1])
  } finally {
    for (const row of made) {
      await sys(records.deleteRecord('deals', row.id))
    }
  }
})

test('scoped pickers and fresh assignment checks', async () => {
  const give = (rolesWanted: string[]) =>
    as('hana', roles.setRoles(hana, { email: nora.email, roles: rolesWanted }), null)

  await give(['sales', 'designer'])
  expect((await as('ned', Effect.flip(team.list())))._tag).toBe('Unauthorized')

  const picker = await as(
    'ned',
    asPerson(ned)(team.list({ roles: ['designer'], userIds: [nora.id] })),
  )

  expect(picker).toEqual([{ id: nora.id, name: nora.name, roles: ['sales', 'designer'] }])

  const eligible = (who: 'ned' | 'sam') =>
    as(who, asPerson(people[who])(team.isEligible({ userId: nora.id, role: 'designer' })))

  expect(await eligible('ned')).toBe(true)
  expect(await eligible('sam')).toBe(false)
  expect(await as('ned', asPerson(ned)(team.rolesFor('missing')))).toEqual([])
  await give([])
  expect(await eligible('ned')).toBe(false)
})

test('module actions need staff, business roles and the actual visible parent', async () => {
  const parent = { objectKey: 'companies', id: ids.north.company, action: 'edit' as const }
  const read = access.requireAccessible(parent)
  expect((await as('nora', Effect.flip(read)))._tag).toBe('Unauthorized')
  expect((await as('nora', asPerson(nora)(read))).id).toBe(parent.id)
  expect((await as('ned', Effect.flip(asPerson(ned)(read))))._tag).toBe('Invalid')
  const hidden = access.requireAccessible({ ...parent, id: ids.south.company })
  expect((await as('nora', Effect.flip(asPerson(nora)(hidden))))._tag).toBe('NotFound')

  const mismatch = access.requireChild(
    parent,
    () => Effect.succeed({ owner: ids.south.company }),
    (row) => row.owner,
  )

  expect((await as('nora', Effect.flip(asPerson(nora)(mismatch))))._tag).toBe('NotFound')
  const role = access.requireAnyRole(['designer'])
  expect((await as('hana', Effect.flip(asPerson(hana)(role)), null))._tag).toBe('Unauthorized')
  await as('hana', roles.setRoles(hana, { email: nora.email, roles: ['designer'] }), null)
  expect((await as('nora', asPerson(nora)(role))).user.id).toBe(nora.id)
  await as('hana', roles.setRoles(hana, { email: nora.email, roles: [] }), null)
  expect((await as('nora', Effect.flip(asPerson(nora)(role))))._tag).toBe('Unauthorized')
})
