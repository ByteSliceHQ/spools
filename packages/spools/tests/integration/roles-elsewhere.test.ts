import { expect, test } from 'bun:test'

import { Effect, Layer } from 'effect'

import * as roles from '../../src/server/roles'
import { Roles } from '../../src/server/roles'
import * as workspace from '../../src/server/workspace'
import { as, installWorld, people, scopedWorld } from './scopes-world'

// Roles kept somewhere other than the Spool (the sign-in provider, the app's own
// code): a stand-in source says who holds what, as Clerk's would.

const { nora, hana } = people

const elsewhere: Record<string, string[]> = {
  [nora.id]: ['designer', 'pilot'],
  [hana.id]: ['manager'],
}

scopedWorld({
  // The scoped world as it is, with one thing changed: where roles come from.
  afterSeed: async () => {
    await installWorld({
      roles: Layer.succeed(
        Roles,
        Roles.of({ held: (user) => Effect.succeed(elsewhere[user.id] ?? []), managedIn: 'Clerk' }),
      ),
    })
  },
})

test('a person holds what the source says, of the roles the config has', async () => {
  // "pilot" is not a role of this Spool: it counts for nothing.
  expect(await as('nora', roles.rolesOf(nora))).toEqual(['designer'])

  expect(await as('hana', roles.roleSession(hana), null)).toEqual({
    held: ['manager'],
    admin: true,
  })
})

test('their Home follows those roles, wherever they came from', async () => {
  const held = await as('hana', roles.rolesOf(hana), null)
  const summary = await as('hana', workspace.pipelineSummary(hana.id, held), null)

  expect(summary?.whose).toBe('team')
})

test('a front end’s team page shows them and sets nothing: they are changed where they are kept', async () => {
  const team = await as('hana', roles.listTeam(hana, [nora, hana]), null)

  expect([team.managedIn, team.writable]).toEqual(['Clerk', false])

  expect(team.people.map((p) => [p.name, p.roles])).toEqual([
    [hana.name, ['manager']],
    [nora.name, ['designer']],
  ])

  const refused = await as(
    'hana',
    Effect.flip(roles.setRoles(hana, { email: nora.email, roles: ['sales'] })),
    null,
  )

  expect(refused.message).toBe('Roles are set in Clerk, not on this page')
})

test('a source that takes changes is written from a front end’s team page, onto the account of someone who has one', async () => {
  const written: [string, readonly string[], string][] = []

  await installWorld({
    roles: Layer.succeed(
      Roles,
      Roles.of({
        held: (user) => Effect.succeed(elsewhere[user.id] ?? []),
        managedIn: 'Clerk',
        set: (user, wanted, by) => Effect.sync(() => void written.push([user.id, wanted, by.id])),
      }),
    ),
  })

  const team = await as('hana', roles.listTeam(hana, [nora, hana]), null)
  expect([team.managedIn, team.writable]).toEqual(['Clerk', true])

  const set = (email: string, list: string[]) =>
    as('hana', roles.setRoles(hana, { email, roles: list }, [nora, hana]), null)

  expect(await set(nora.email, ['sales', 'designer'])).toEqual({
    email: nora.email,
    roles: ['sales', 'designer'],
  })

  // Their account, by its id, with who set it.
  expect(written).toEqual([[nora.id, ['sales', 'designer'], hana.id]])

  // Someone who has never signed in has no account to write to.
  const early = await as(
    'hana',
    Effect.flip(
      roles.setRoles(hana, { email: 'soon@example.com', roles: ['sales'] }, [nora, hana]),
    ),
    null,
  )

  expect(early.message).toBe(
    'soon@example.com has no account yet: roles kept in Clerk are set once they have signed in',
  )

  // Still only for an admin, and only roles the config has.
  const notAdmin = await as(
    'nora',
    Effect.flip(roles.setRoles(nora, { email: nora.email, roles: ['manager'] }, [nora, hana])),
  )

  expect(notAdmin.message).toBe('Only an admin can see or set roles')
  expect(written).toHaveLength(1)
})
