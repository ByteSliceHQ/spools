import { getRecord, moduleTables } from '@swirls/spools/extensions'
import { apiRoute } from '@swirls/spools/handlers'

import { Decisions } from './tables'

/**
 * GET /api/approvals/<id>: a request and every decision on it, for signed-in
 * teammates. An app mounts it where it serves: `routes` of `headlessServer`,
 * or a route file of its own web framework.
 */
export const approvalHandlers = {
  GET: apiRoute<{ id: string }>('approvals.get', async ({ params }) => {
    const request = await getRecord('approvalRequests', params.id)

    if (!request) {
      return Response.json({ error: 'No such request' }, { status: 404 })
    }

    const decisions = await moduleTables.find(Decisions, {
      where: { requestId: params.id },
      order: [{ by: 'createdAt', dir: 'asc' }],
    })

    return Response.json({
      id: request.id,
      status: request['status'],
      decisions: decisions.map(({ decision, decidedBy }) => ({ decision, decidedBy })),
    })
  }),
}
