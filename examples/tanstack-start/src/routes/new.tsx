import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'

import { useRecordForm, useRelationSearch } from '@swirls/spools/react'

import { spool } from '../spool'

export const Route = createFileRoute('/new')({
  loader: ({ context: { queryClient, queries } }) =>
    queryClient.ensureQueryData(queries.query('session.get')),
  component: NewContact,
})

/** The fields this form asks for, of the ones the config gives a contact. */
const ASKED = ['name', 'email', 'status', 'company']

function NewContact() {
  const { queries } = Route.useRouteContext()
  const navigate = Route.useNavigate()
  const session = useSuspenseQuery(queries.query('session.get'))
  const object = session.data.config?.objects['contacts']

  if (!object) {
    return <p>Sign in to add a contact.</p>
  }

  return <ContactForm object={object} onSaved={() => void navigate({ to: '/' })} />
}

type FormObject = Parameters<typeof useRecordForm>[0]['object']

function ContactForm({ object, onSaved }: { object: FormObject; onSaved: () => void }) {
  const { queries } = Route.useRouteContext()
  // The operation by name: what the form sends is checked by the server, whatever it is.
  const create = useMutation(queries.mutation('records.create'))

  // The config says what a contact is: its fields, which are required, a select's options.
  // The server checks every one of them again when the form is sent.
  const form = useRecordForm({
    object,
    onSubmit: (values) => create.mutateAsync({ objectKey: 'contacts', values }),
  })

  return (
    <>
      <h1>New contact</h1>

      <form
        onSubmit={(event) => {
          event.preventDefault()
          void form.submit().then((saved) => saved && onSaved())
        }}
      >
        {ASKED.map((key) => {
          const field = form.field(key)

          return (
            <label key={key}>
              {field.label}
              {field.required ? ' *' : ''}

              {field.type === 'relation' && field.to ? (
                <CompanyPicker to={field.to} onPick={(id) => field.set(id)} />
              ) : field.type === 'select' ? (
                <select
                  value={field.value?.toString() ?? ''}
                  onChange={(event) => field.set(event.target.value || null)}
                >
                  <option value="">None</option>
                  {field.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label ?? option.value}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={field.type === 'email' ? 'email' : 'text'}
                  value={field.value?.toString() ?? ''}
                  onChange={(event) => field.set(event.target.value)}
                />
              )}

              {field.problem && <span className="problem">{field.problem}</span>}
            </label>
          )
        })}

        {form.error && <p className="problem">{form.error}</p>}

        <button type="submit" disabled={form.submitting}>
          {form.submitting ? 'Saving' : 'Save contact'}
        </button>
      </form>
    </>
  )
}

/** Finds a company as you type. The server narrows the list, so the page never holds every company. */
function CompanyPicker({ to, onPick }: { to: string; onPick: (id: string | null) => void }) {
  const [picked, setPicked] = useState<string>()
  const search = useRelationSearch({ client: spool, objectKey: to, enabled: picked === undefined })

  if (picked !== undefined) {
    return (
      <span>
        {picked}{' '}
        <button
          type="button"
          onClick={() => {
            setPicked(undefined)
            onPick(null)
          }}
        >
          Change
        </button>
      </span>
    )
  }

  return (
    <span className="picker">
      <input
        type="search"
        placeholder="Search companies"
        value={search.term}
        onChange={(event) => search.setTerm(event.target.value)}
      />
      <ul>
        {search.options.map((option) => (
          <li key={option.id}>
            <button
              type="button"
              onClick={() => {
                setPicked(option.title)
                onPick(option.id)
              }}
            >
              {option.title}
            </button>
          </li>
        ))}
      </ul>
    </span>
  )
}
