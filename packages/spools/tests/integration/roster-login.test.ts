import { beforeEach, expect, test } from 'bun:test'

import { portalRoute } from '../../src/server/handlers'
import * as records from '../../src/server/records'
import { Invalid } from '../../src/server/runtime/errors'
import { asSystem } from '../../src/server/scopes'
import * as service from '../../src/server/service'
import { crmConfig, spool } from '../../src/server/spool'
import { failure, run } from '../../src/testing/run'
import { describe } from './portal-keys'
import { crewRequest, ids, installWorld, portalWorld, tokens, users } from './portal-world'

// Who a portal sign-in is: the roster's login and active fields are the server's own to write,
// whatever the object's config says, and a member can be confirmed by the provider's own claim
// and by the app's code, after the roster record is found and before anything of theirs runs.

portalWorld()

const office = { id: 'user_olive', email: 'olive@office.example', name: 'Olive Office' }

const route = portalRoute('crew', 'test.who', ({ member }) => Response.json({ id: member.id }))

const ask = async () => {
  const answer = await route({
    request: crewRequest('/who', { token: tokens.cara, method: 'POST', body: {} }),
    params: {},
  })

  return answer.status
}

beforeEach(async () => {
  await installWorld()
})

describe('a roster’s login and active fields', () => {
  test('are written by no teammate, whatever the object’s config says; the server’s code may', async () => {
    const login = crmConfig().objects['crews']?.fields['login']

    if (!login) {
      throw new Error('the fixture has a crew roster')
    }

    // Even with `readonly` taken off the field, the roster's login stays the server's.
    const was = login.readonly
    login.readonly = undefined

    try {
      for (const change of [{ login: users.dan.id }, { active: false }]) {
        const refused = await failure(service.updateRecord('crews', ids.eve, change, office))
        expect(refused).toBeInstanceOf(Invalid)
        expect((refused as Invalid).message).toContain('kept by the CRM')
      }

      const eve = await run(asSystem(records.getRecord('crews', ids.eve)))
      expect(eve?.['login']).toBe(users.eve.id)
      expect(eve?.['active']).toBe(true)

      // Code writing as nobody is the server's own.
      const moved = await run(service.updateRecord('crews', ids.eve, { active: true }, null))
      expect(moved?.['active']).toBe(true)
    } finally {
      login.readonly = was
    }
  })
})

describe('a member confirmed after the roster', () => {
  test('by the provider’s claim naming their roster record, or refused 403', async () => {
    const portal = spool().config.portals?.['crew']

    if (!portal) {
      throw new Error('the fixture has a crew portal')
    }

    const person: { claims?: Record<string, string> } = users.cara
    portal.members.claim = 'crewId'

    try {
      person.claims = {}
      expect(await ask()).toBe(403)

      await installWorld()
      person.claims = { crewId: ids.eve }
      expect(await ask()).toBe(403)

      await installWorld()
      person.claims = { crewId: ids.cara }
      expect(await ask()).toBe(200)
    } finally {
      delete portal.members.claim
      delete person.claims
    }
  })

  test('by the app’s own hook: anything but true, or a throw, is 403', async () => {
    const hooks = spool().extensions.hooks

    if (!hooks) {
      throw new Error('the portal world has hooks')
    }

    const seen: string[] = []

    try {
      hooks.confirmPortalMember = ({ member }) => {
        seen.push(member.id)
        return false
      }

      expect(await ask()).toBe(403)

      hooks.confirmPortalMember = () => {
        throw new Error('the provider is down')
      }

      expect(await ask()).toBe(403)

      hooks.confirmPortalMember = ({ member }) => member.id === ids.cara
      expect(await ask()).toBe(200)
      expect(seen).toEqual([ids.cara])
    } finally {
      delete hooks.confirmPortalMember
    }
  })
})
