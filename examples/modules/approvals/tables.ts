import { moduleTable, table } from '@swirls/spools/module'

/**
 * Every decision on an approval request, kept by the module for itself: not a
 * Spool objects, so it has no page, isn't searched and the assistant can't reach
 * it. Kept as the table `approvals_decisions`.
 */
export const Decisions = moduleTable('approvals', {
  model: 'Decision',
  name: 'decisions',
  doc: 'Each decision on an approval request: who made it and what it was.',
  columns: {
    id: table.id(),
    createdAt: table.createdAt(),
    requestId: table.text(),
    decision: table.text({ doc: '"approved" or "rejected".' }),
    decidedBy: table.optional(table.text()),
  },
  indexes: [['requestId']],
})
