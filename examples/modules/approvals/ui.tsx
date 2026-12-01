import { Link } from '@tanstack/react-router'
import { CheckCircle } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'

import { defineModuleUi, type RecordPanelProps } from '@swirls/spools/ui/slots'

import { decisionsFn, waitingFn } from './approvals.functions'

/**
 * The browser half of the Approvals module: a sidebar link to its page, a
 * panel on Home and one on the record page of the object it approves. An app
 * lists it in src/spool.ui.ts: `defineSpoolUi({ modules: [approvalsUi] })`.
 * Each is shown with the approval requests: a role that hides that object
 * doesn't see the link or the Home panel.
 */
export const approvalsUi = defineModuleUi({
  name: 'approvals',
  sidebar: [
    {
      key: 'queue',
      label: 'Approvals',
      to: '/approvals',
      icon: CheckCircle,
      object: 'approvalRequests',
    },
  ],
  home: [
    { key: 'waiting', title: 'Waiting for approval', object: 'approvalRequests', Panel: Waiting },
  ],
  record: [
    {
      key: 'decisions',
      title: 'Approval',
      // Whichever object the settings name: it is the one with the Approval field.
      when: ({ objectKey, config }) =>
        Object.hasOwn(config.objects[objectKey]?.fields ?? {}, 'approval'),
      Panel: Decisions,
    },
  ],
})

function Waiting(): ReactNode {
  const [waiting, setWaiting] = useState<{ id: string; title: string }[] | null>(null)

  useEffect(() => {
    void waitingFn().then(setWaiting)
  }, [])

  if (waiting === null) {
    return null
  }

  return waiting.length === 0 ? (
    <p className="text-c-fg3">Nothing is waiting.</p>
  ) : (
    <ul>
      {waiting.map((request) => (
        <li key={request.id}>
          <Link to="/$object/$id" params={{ object: 'approvalRequests', id: request.id }}>
            {request.title}
          </Link>
        </li>
      ))}
    </ul>
  )
}

function Decisions({ record }: RecordPanelProps): ReactNode {
  const [decisions, setDecisions] = useState<{ id: string; decision: string; at: string }[]>([])

  useEffect(() => {
    void decisionsFn({ data: { recordId: record.id } }).then(setDecisions)
  }, [record.id])

  return decisions.length === 0 ? (
    <p className="text-c-fg3 text-xs">No decision yet.</p>
  ) : (
    <ul className="text-xs">
      {decisions.map((d) => (
        <li key={d.id}>
          {d.decision} on {new Date(d.at).toLocaleDateString()}
        </li>
      ))}
    </ul>
  )
}
