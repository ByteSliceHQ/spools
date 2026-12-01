import { expect, test } from 'bun:test'

import { Effect, Layer } from 'effect'

import * as roles from '../../src/server/roles'
import { Roles } from '../../src/server/roles'
import * as workspace from '../../src/server/workspace'
import { as, installWorld, people, scopedWorld } from './scopes-world'

// Roles kept somewhere other than the CRM (the sign-in provider, the app's own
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
  // "pilot" is not a role of this CRM: it counts for nothing.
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

test('the Team page shows them and sets nothing: they are changed where they are kept', async () => {
  const team = await as('hana', roles.listTeam(hana, [nora, hana]), null)

  expect(team.managedIn).toBe('Clerk')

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
