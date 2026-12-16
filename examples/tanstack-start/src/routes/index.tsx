import { keepPreviousData, useMutation, useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'

import { useListState } from '@swirls/spools/react'
import { listAddress, listInput, readListState } from '@swirls/spools/state'

import { assignToMe } from '../assign'

/** What a contact's row shows. The list asks for these and no more. */
const COLUMNS = [
  { field: 'name', label: 'Name' },
  { field: 'email', label: 'Email' },
  { field: 'status', label: 'Status' },
] as const

const STATUSES = ['lead', 'qualified', 'customer', 'churned'] as const

export const Route = createFileRoute('/')({
  // The list's state is the page's address: a filtered list can be linked to, and Back undoes a filter.
  validateSearch: listAddress,
  loaderDeps: ({ search }) => search,
  // Read on the server for the first page, so it arrives drawn.
  loader: async ({ context: { queryClient, queries }, deps }) => {
    const { objectKey: _, ...asked } = listInput('contacts', readListState(deps))

    await Promise.all([
      queryClient.ensureQueryData(queries.query('session.get')),
      queryClient.ensureQueryData(queries.records('contacts').list(asked)),
    ])
  },
  component: Contacts,
})

function Contacts() {
  const { queries } = Route.useRouteContext()

  const assign = useMutation({
    mutationFn: (data: { id: string; updatedAt: string }) => assignToMe({ data }),
    retry: false,
    // A lost response can follow a commit. Refresh for every outcome.
    onSettled: () => queries.changed(),
  })

  const navigate = Route.useNavigate()
  const session = useSuspenseQuery(queries.query('session.get'))

  const list = useListState({
    objectKey: 'contacts',
    address: Route.useSearch(),
    onAddressChange: (search) => void navigate({ search }),
    objects: session.data.config?.objects,
  })

  const { objectKey: _, ...asked } = list.input

  const contacts = useQuery({
    ...queries.records('contacts').list(asked),
    placeholderData: keepPreviousData,
  })

  const status = list.state.filters?.[0]?.find((condition) => condition.field === 'status')
  const page = list.state.page ?? 1

  return (
    <>
      <h1>Contacts</h1>

      <div className="bar">
        <input
          type="search"
          placeholder="Search contacts"
          aria-label="Search contacts"
          defaultValue={list.state.q ?? ''}
          onChange={(event) => list.search(event.target.value)}
        />

        {STATUSES.map((value) => (
          <button
            key={value}
            type="button"
            className={status?.value?.toString() === value ? 'on' : undefined}
            onClick={() => list.filterBy([[{ field: 'status', op: 'in', value: [value] }]])}
          >
            {value}
          </button>
        ))}

        {list.changed && (
          <button type="button" onClick={list.reset}>
            Clear
          </button>
        )}

        <span className="count">{contacts.data?.total ?? 0} contacts</span>
      </div>

      <p role="status">
        {assign.isError
          ? 'Assignment could not be confirmed. Check the current owner before trying again.'
          : assign.data === 'conflict'
            ? 'Someone edited this contact. Review the updated list before trying again.'
            : assign.data === 'missing'
              ? 'That contact is no longer available.'
              : assign.data === 'saved'
                ? 'Assigned to you.'
                : null}
      </p>
      <table>
        <thead>
          <tr>
            {COLUMNS.map(({ field, label }) => (
              <th key={field}>
                <button type="button" onClick={() => list.toggleSort(field)}>
                  {label}
                  {list.state.sort?.[0]?.field === field
                    ? list.state.sort[0].dir === 'asc'
                      ? ' ↑'
                      : ' ↓'
                    : ''}
                </button>
              </th>
            ))}
            <th>Company</th>
            <th>Owner</th>
          </tr>
        </thead>
        <tbody>
          {contacts.data?.rows.map((contact) => (
            <tr key={contact.id}>
              <td>{contact.name}</td>
              <td>{contact.email}</td>
              <td>{contact.status}</td>
              <td>{contact.company?.name}</td>
              <td>
                {contact.owner === session.data.user?.id
                  ? 'You'
                  : contact.owner
                    ? (session.data.users.find((person) => person.id === contact.owner)?.name ??
                      'Assigned')
                    : 'Unassigned'}{' '}
                <button
                  type="button"
                  disabled={assign.isPending || contacts.isPlaceholderData || !contact.updatedAt}
                  onClick={() => {
                    if (contact.updatedAt) {
                      assign.mutate({ id: contact.id, updatedAt: contact.updatedAt })
                    }
                  }}
                >
                  Assign to me
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="bar">
        <button type="button" disabled={page <= 1} onClick={() => list.toPage(page - 1)}>
          Previous
        </button>
        <button
          type="button"
          disabled={!contacts.data?.hasMore}
          onClick={() => list.toPage(page + 1)}
        >
          Next
        </button>
      </div>
    </>
  )
}
