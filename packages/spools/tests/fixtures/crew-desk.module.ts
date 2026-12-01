import { getRecord, listRecords, moduleTables, updateRecord } from '../../src/extensions'
import { defineModule, moduleTable, table } from '../../src/module'
import { portalRoute } from '../../src/server/handlers'

/**
 * A module that ships a portal, for tests/integration/portal-modules.test.ts:
 * a crew roster of its own, a relation from the app's jobs to it, a private
 * table of site visits, a portal its crews reach the app's jobs through, and
 * the endpoint that serves it. Written only with the framework's public parts,
 * as a module published on its own would be.
 */

/** Each visit a crew member logs on a job: the module's own bookkeeping, never a CRM record. */
export const Visits = moduleTable('crewDesk', {
  model: 'Visit',
  name: 'visits',
  columns: {
    id: table.id(),
    createdAt: table.createdAt(),
    jobId: table.text(),
    memberId: table.text(),
  },
  indexes: [['jobId']],
})

/** What the module's hook could read, each time a crew member's change ran it. */
export const hookSightings: unknown[] = []

export const crewDesk = defineModule({
  name: 'crewDesk',
  label: 'Crew desk',
  tables: [Visits],
  config: {
    objects: {
      deskCrews: {
        label: 'Desk crew member',
        labelPlural: 'Desk crew members',
        titleField: 'name',
        fields: {
          name: { type: 'text', required: true },
          login: { type: 'text', readonly: true },
          active: { type: 'boolean', readonly: true },
          phone: { type: 'phone' },
        },
        views: [{ id: 'all', label: 'All', type: 'table', columns: ['name'] }],
      },
    },
    extend: { jobs: { fields: { deskCrew: { type: 'relation', to: 'deskCrews' } } } },
    portals: {
      crewDesk: {
        label: 'Crew desk',
        members: { object: 'deskCrews', login: 'login', active: 'active', name: 'name' },
        objects: {
          // A job is a member's when its desk crew is them.
          jobs: {
            rows: { member: 'deskCrew' },
            read: ['title', 'stage', 'deskCrew'],
            update: ['stage'],
          },
          deskCrews: { rows: 'all', read: ['name'] },
        },
      },
    },
  },
  extensions: {
    hooks: {
      // Composed with the app's hooks: it runs with the reach of whoever made the change.
      async afterUpdate({ objectKey }) {
        if (objectKey === 'jobs') {
          hookSightings.push(await listRecords({ objectKey: 'jobs', limit: 50 }))
        }
      },
    },
  },
  routes: [
    {
      kind: 'endpoint',
      path: '/api/crew-desk/visits',
      file: 'src/routes/api/crew-desk/visits.ts',
      from: '@acme/crew-desk/api',
      export: 'crewDeskVisits',
      portal: 'crewDesk',
    },
  ],
})

/** POST /api/crew-desk/visits `{ jobId }`: the member arrives on a job of theirs. */
export const crewDeskVisits = {
  POST: portalRoute('crewDesk', 'crewDesk.visit', async ({ member, body }) => {
    const { jobId } = JSON.parse(body) as { jobId: string }
    const job = await getRecord('jobs', jobId)

    if (!job || job['deskCrewId'] !== member.id) {
      return Response.json({ error: 'not_found' }, { status: 404 })
    }

    const changed = await updateRecord('jobs', jobId, { stage: 'onSite' }, null)
    await moduleTables.insert(Visits, { jobId, memberId: member.id })
    const visits = await moduleTables.count(Visits, { where: { jobId } })
    return Response.json({ job: changed, visits })
  }),
}
