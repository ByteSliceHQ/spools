import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

import { listRecords, moduleTables } from '@swirls/spools/extensions'
import { crmHandler } from '@swirls/spools/handlers'

import { Decisions } from './tables'

/**
 * The module's server functions: what its page and panels ask the server
 * for. Each handler is `crmHandler`, so only signed-in teammates get an
 * answer, and the browser never loads what is imported here.
 */

/** The requests nobody has decided yet, newest first. */
export const waitingFn = createServerFn({ method: 'GET' }).handler(
  crmHandler('approvals.waiting', async () => {
    const rows = await listRecords({
      objectKey: 'approvalRequests',
      where: { status: 'pending' },
      sort: { field: 'createdAt', dir: 'desc' },
      relations: 'titles',
      limit: 20,
    })

    return rows.map((row) => ({ id: row.id, title: z.string().catch('').parse(row['title']) }))
  }),
)

/** The decisions on the requests made for one record. */
export const decisionsFn = createServerFn({ method: 'GET' })
  .validator(z.object({ recordId: z.string().min(1) }))
  .handler(
    crmHandler('approvals.decisions', async ({ data }) => {
      const requests = await listRecords({
        objectKey: 'approvalRequests',
        where: { subject: data.recordId },
        relations: 'none',
        limit: 20,
      })

      const decisions = await Promise.all(
        requests.map((request) =>
          moduleTables.find(Decisions, { where: { requestId: request.id } }),
        ),
      )

      return decisions.flat().map(({ id, decision, createdAt }) => ({
        id,
        decision,
        at: createdAt.toISOString(),
      }))
    }),
  )
