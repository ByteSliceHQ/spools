import { z } from 'zod'

import {
  createRecord,
  getRecord,
  moduleTables,
  type RunContext,
  updateRecord,
} from '@swirls/spools/extensions'
import { defineModule } from '@swirls/spools/module'

import { settings } from './settings'
import { Decisions } from './tables'

/**
 * Approvals: a record of an object the app chooses (`modules.approvals.object`
 * in crm.config.json) is sent for approval, someone approves or rejects the
 * request, and the record's Approval field says how it went. A small example
 * of everything a module can contribute; see docs/modules.md.
 */

/** The statuses a request moves through. */
const DECIDED = ['approved', 'rejected'] as const

const isDecided = (status: unknown): status is (typeof DECIDED)[number] =>
  DECIDED.some((decided) => decided === status)

/** A record's value as words, or nothing. */
const words = z.string().catch('')

/** A request's record, by the id an action was run on. */
const request = async (id: string) => {
  const found = await getRecord('approvalRequests', id)

  if (!found) {
    throw new Error('That approval request no longer exists.')
  }

  return found
}

/** Settles a request, as whoever pressed the button. */
const decide = (decision: (typeof DECIDED)[number]) => async (ctx: RunContext) => {
  const found = await request(ctx.record.id)

  if (found['status'] !== 'pending') {
    return { message: `This request was already ${words.parse(found['status'])}.` }
  }

  await updateRecord(
    'approvalRequests',
    found.id,
    { status: decision, decidedBy: ctx.actor?.id ?? null },
    ctx.actor,
  )

  return { message: decision === 'approved' ? 'Approved' : 'Rejected' }
}

export const approvals = defineModule({
  name: 'approvals',
  label: 'Approvals',
  settings,
  tables: [Decisions],

  configure: ({ object }) => ({
    objects: {
      approvalRequests: {
        label: 'Approval request',
        labelPlural: 'Approval requests',
        icon: 'check',
        titleField: 'title',
        fields: {
          title: { type: 'text', required: true, searchable: true },
          status: {
            type: 'select',
            default: 'pending',
            options: [
              { value: 'pending', label: 'Pending', color: 'amber' },
              { value: 'approved', label: 'Approved', color: 'green' },
              { value: 'rejected', label: 'Rejected', color: 'red' },
            ],
          },
          subject: { type: 'relation', to: object, label: 'For' },
          requestedBy: { type: 'user' },
          decidedBy: { type: 'user' },
        },
        views: [
          { id: 'queue', label: 'Queue', type: 'board', groupBy: 'status' },
          {
            id: 'all',
            label: 'All requests',
            type: 'table',
            columns: ['title', 'status', 'subject', 'requestedBy', 'decidedBy'],
          },
        ],
        actions: [
          { id: 'approve', label: 'Approve', run: 'local:approvalsApprove' },
          { id: 'reject', label: 'Reject', run: 'local:approvalsReject' },
        ],
      },
    },
    extend: {
      [object]: {
        fields: {
          approval: {
            type: 'select',
            options: [
              { value: 'pending', label: 'Waiting', color: 'amber' },
              { value: 'approved', label: 'Approved', color: 'green' },
              { value: 'rejected', label: 'Rejected', color: 'red' },
            ],
          },
        },
        actions: [{ id: 'requestApproval', label: 'Request approval', run: 'approval:request' }],
      },
    },
    roles: {
      approver: { label: 'Approver' },
    },
    guides: {
      approvals: {
        title: 'Approvals',
        where: 'list:approvalRequests',
        steps: [
          {
            title: 'Requests waiting for you',
            body: 'Each card is a request someone sent. Open one to approve or reject it.',
          },
        ],
      },
    },
    automations: [
      {
        on: 'approvalRequests.updated',
        when: { status: ['approved', 'rejected'] },
        run: 'approval:settle',
      },
    ],
  }),

  extensions: {
    handlers: {
      approvalsApprove: decide('approved'),
      approvalsReject: decide('rejected'),
    },

    runTargets: {
      approval: {
        validate: (name) => (name === 'request' || name === 'settle' ? null : `no step "${name}"`),
        async run(name, ctx) {
          const { object } = settings.read()

          if (name === 'request') {
            const title = words.parse(ctx.record['title'] ?? ctx.record['name']) || ctx.record.id

            const made = await createRecord(
              'approvalRequests',
              {
                title: `Approve ${title}`,
                subjectId: ctx.record.id,
                requestedBy: ctx.actor?.id ?? null,
              },
              ctx.actor,
            )

            await updateRecord(object, ctx.record.id, { approval: 'pending' }, ctx.actor)
            return { message: `Sent for approval (${made.id})` }
          }

          // settle: the request was decided; its record says so.
          const subject = z.string().safeParse(ctx.record['subjectId']).data

          if (subject !== undefined && isDecided(ctx.record['status'])) {
            await updateRecord(object, subject, { approval: ctx.record['status'] }, ctx.actor)
          }

          return { message: 'Settled' }
        },
      },
    },

    hooks: {
      // Every new request starts pending, whatever was sent.
      beforeCreate({ objectKey, values }) {
        return objectKey === 'approvalRequests' ? { ...values, status: 'pending' } : values
      },

      // A decided request stays decided.
      beforeUpdate({ objectKey, values, previous }) {
        if (
          objectKey === 'approvalRequests' &&
          isDecided(previous['status']) &&
          values['status'] !== undefined
        ) {
          throw new Error(`This request was already ${previous['status']}.`)
        }
      },

      // Each decision is kept, in the module's own table.
      async afterUpdate({ objectKey, record, previous, actor }) {
        if (
          objectKey === 'approvalRequests' &&
          isDecided(record['status']) &&
          record['status'] !== previous['status']
        ) {
          await moduleTables.insert(Decisions, {
            requestId: record.id,
            decision: record['status'],
            decidedBy: actor?.id ?? null,
          })
        }
      },
    },
  },

  routes: [
    {
      kind: 'page',
      path: '/_crm/approvals',
      file: 'src/routes/_crm/approvals.tsx',
      from: '@spools/examples/modules/approvals/pages',
      export: 'approvalsPage',
    },
    {
      kind: 'endpoint',
      path: '/api/approvals/$id',
      file: 'src/routes/api/approvals.$id.ts',
      from: '@spools/examples/modules/approvals/api',
      export: 'approvalHandlers',
    },
  ],
})
