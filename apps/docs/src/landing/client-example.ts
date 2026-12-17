import { createClient } from '@swirls/spools/client'

import type { SpoolObjects } from '../../../starter/src/spool.types'

const spool = createClient<SpoolObjects>({ baseUrl: '/api/v1' })
const deals = spool.records('deals')

export const proposals = () =>
  deals.list({
    strict: true,
    filters: [[{ field: 'stage', op: 'in', value: ['proposal'] }]],
  })

export function markWon(id: string, updatedAt: string) {
  return deals.update(id, { stage: 'won' }, { expected: { updatedAt } })
}
