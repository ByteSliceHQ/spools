import { getRouteApi, Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'

import { waitingFn } from './approvals.functions'

const route = getRouteApi('/_crm/approvals')

/** What the page is loaded with. */
type Waiting = Awaited<ReturnType<typeof waitingFn>>

/**
 * The Approvals page: the requests waiting for a decision. The app mounts it
 * with src/routes/_crm/approvals.tsx (`spools modules` prints the file).
 */
export const approvalsPage = {
  loader: () => waitingFn(),
  component: ApprovalsPage,
}

function ApprovalsPage(): ReactNode {
  const waiting: Waiting = route.useLoaderData()

  return (
    <div className="mx-auto max-w-[580px] px-4 py-10">
      <h1 className="text-lg font-semibold">Waiting for approval</h1>
      {waiting.length === 0 ? (
        <p className="text-c-fg3 mt-4">Nothing is waiting.</p>
      ) : (
        <ul className="mt-4">
          {waiting.map((request) => (
            <li key={request.id}>
              <Link to="/$object/$id" params={{ object: 'approvalRequests', id: request.id }}>
                {request.title}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
