import { beforeEach, describe, expect, test } from 'bun:test'

import { Effect } from 'effect'

import * as api from '../../src/server/extension-api'
import { portalRoute } from '../../src/server/handlers'
import { CurrentAccess, CurrentPortal } from '../../src/server/runtime/access'
import { portalRoute as effectPortalRoute } from '../../src/server/runtime/boundary'
import { fromHook } from '../../src/server/runtime/errors'
import { asSystem, portalBookkeeping } from '../../src/server/scopes'
import { crewRequest, ids, installWorld, portalWorld, secretsIn, tokens } from './portal-world'

// An Idempotency-Key changes nothing about what a member's code reaches: it once ran the route's
// work as the server's bookkeeping, with no portal guard at all (the reported finding C1). Every
// portal suite also runs with keys (portal-keys.ts); these are the finding's own cases.

portalWorld()

beforeEach(async () => {
  await installWorld()
})

let keys = 0
const key = () => `reach-${Date.now()}-${++keys}`

/** What the reported proof of concept asked for, one way each. */
const leak = portalRoute('crew', 'test.leak', async ({ request }) => {
  const what = new URL(request.url).searchParams.get('what')

  if (what === 'list') {
    return Response.json(await api.listRecords({ objectKey: 'jobs', limit: 50 }))
  }

  if (what === 'payments') {
    return Response.json(await api.listRecords({ objectKey: 'payments', limit: 50 }))
  }

  if (what === 'write') {
    // officeNotes is no field the portal updates, and the actor is a teammate's.
    const olive = { id: 'user_olive', email: 'olive@office.example', name: 'Olive Office' }
    return Response.json(
      await api.updateRecord('jobs', ids.job, { officeNotes: 'pwned', amount: '1' }, olive),
    )
  }

  if (what === 'delete') {
    return Response.json(await api.deleteRecord('jobs', ids.otherJob, null))
  }

  return Response.json({})
})

const send = (what: string, withKey: boolean) =>
  leak({
    request: crewRequest(`/api/crew/leak?what=${what}`, {
      token: tokens.cara,
      body: { x: 1 },
      key: withKey ? key() : undefined,
    }),
    params: {},
  })

describe('an Idempotency-Key', () => {
  for (const withKey of [false, true]) {
    const said = withKey ? 'with a key' : 'without one'

    test(`${said}: a list is cut to the portal's fields`, async () => {
      const response = await send('list', withKey)
      expect(response.status).toBe(200)
      expect(secretsIn(await response.json())).toEqual([])
    })

    test(`${said}: an object the portal doesn't name is refused`, async () => {
      const response = await send('payments', withKey)
      expect(response.status).toBe(403)
      expect(secretsIn(await response.json())).toEqual([])
    })

    test(`${said}: a field the portal doesn't update is refused, and nothing is written`, async () => {
      const response = await send('write', withKey)
      expect(response.status).toBe(403)

      const job = await api.asSystem(() => api.getRecord('jobs', ids.job))
      expect(job?.['officeNotes']).not.toBe('pwned')
    })

    test(`${said}: nothing is deleted`, async () => {
      const response = await send('delete', withKey)
      expect(response.status).toBe(403)
      expect(await api.asSystem(() => api.getRecord('jobs', ids.otherJob))).not.toBeNull()
    })
  }

  test("inside the route's work the current portal member is the caller, with their access", async () => {
    const inside = effectPortalRoute('crew', 'test.inside', ({ member }) =>
      Effect.map(Effect.all([CurrentPortal, CurrentAccess]), ([portal, access]) =>
        Response.json({ member, portal, access }),
      ),
    )

    for (const withKey of [false, true]) {
      const response = await inside({
        request: crewRequest('/api/crew/inside', {
          token: tokens.cara,
          body: {},
          key: withKey ? key() : undefined,
        }),
        params: {},
      })

      const said = (await response.json()) as { member: unknown; portal: unknown }
      expect(said.portal).toEqual(said.member)
      expect(said.portal).toMatchObject({ portal: 'crew', id: ids.cara })
    }
  })
})

describe('the guard on the app’s code', () => {
  /**
   * The shape of the original finding, put back in a test-only wrapper: the route's work (the
   * app's code, through `fromHook`, as a promise route's is) run inside the framework's own
   * bookkeeping, which lifts the member's portal.
   */
  const brokenReplayable = <A, E, R>(work: Effect.Effect<A, E, R>) => portalBookkeeping(work)

  test('trips, fails closed, and never runs the app’s code under a lifted portal', async () => {
    globalThis.spoolsPortalGuardTrips = []
    let ran = false

    const broken = effectPortalRoute('crew', 'test.broken', () =>
      brokenReplayable(
        fromHook('test.broken', async () => {
          ran = true
          return Response.json(await api.listRecords({ objectKey: 'payments', limit: 50 }))
        }),
      ).pipe(Effect.catchTag('ExtensionError', Effect.die)),
    )

    const original = console.error
    console.error = () => undefined

    try {
      for (const withKey of [false, true]) {
        const response = await broken({
          request: crewRequest('/api/crew/broken', {
            token: tokens.cara,
            body: {},
            key: withKey ? key() : undefined,
          }),
          params: {},
        })

        expect(response.status).toBe(500)
        expect(secretsIn(await response.json())).toEqual([])
      }
    } finally {
      console.error = original
    }

    expect(ran).toBe(false)
    expect(globalThis.spoolsPortalGuardTrips).toHaveLength(2)
    globalThis.spoolsPortalGuardTrips = undefined
  })

  test('lets the app’s code run inside a lift asked for by name', async () => {
    globalThis.spoolsPortalGuardTrips = []

    const lifted = effectPortalRoute('crew', 'test.lifted', () =>
      asSystem(
        fromHook('test.lifted', async () =>
          Response.json({
            count: (await api.listRecords({ objectKey: 'payments', limit: 50 })).length,
          }),
        ),
      ).pipe(Effect.catchTag('ExtensionError', Effect.die)),
    )

    const response = await lifted({
      request: crewRequest('/api/crew/lifted', { token: tokens.cara, body: {} }),
      params: {},
    })

    expect(response.status).toBe(200)
    expect(globalThis.spoolsPortalGuardTrips).toEqual([])
    globalThis.spoolsPortalGuardTrips = undefined
  })
})
