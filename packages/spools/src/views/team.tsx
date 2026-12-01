import { getRouteApi, useRouter } from '@tanstack/react-router'
import { Users } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import { Avatar, Button, cx, inputClass } from '../crm/ui/kit'
import { TopBar } from '../crm/ui/shell'
import { useCrmConfig } from '../crm/ui/use-crm'
import { setRolesFn, type teamFn } from '../server/roles.functions'

const route = getRouteApi('/_crm/team')

type Person = Awaited<ReturnType<typeof teamFn>>['people'][number]

function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="bg-c-hov text-c-fg2 rounded-md px-1.5 py-0.5 text-[11px]">{children}</span>
  )
}

/** One box for each role: ticking or clearing it saves at once. */
function RoleBoxes({
  email,
  held,
  onChange,
  disabled,
}: {
  email: string
  held: readonly string[]
  onChange: (roles: string[]) => void
  disabled: boolean
}) {
  const roles = useCrmConfig().roles ?? {}

  return (
    <fieldset className="flex flex-wrap gap-x-4 gap-y-1" disabled={disabled}>
      <legend className="sr-only">Roles of {email}</legend>
      {Object.entries(roles).map(([key, role]) => (
        <label key={key} className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={held.includes(key)}
            onChange={(e) =>
              onChange(e.target.checked ? [...held, key] : held.filter((r) => r !== key))
            }
          />
          {role.label}
        </label>
      ))}
    </fieldset>
  )
}

export function Team(): ReactNode {
  const { people, managedIn, writable } = route.useLoaderData()
  // Roles this page can't write (a provider with no way in, the app's own code) are shown here and set there.
  const readOnly = !writable
  // Only the CRM's own table is by email: a provider's roles are on an account, which has to exist.
  const byEmail = managedIn === null
  const router = useRouter()
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string>()
  const [email, setEmail] = useState('')
  const [adding, setAdding] = useState<string[]>([])

  const save = async (who: string, roles: string[]) => {
    setSaving(who)
    setError(undefined)

    try {
      await setRolesFn({ data: { email: who, roles } })
      await router.invalidate()
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the roles')
      return false
    } finally {
      setSaving(null)
    }
  }

  const row = (p: Person) => (
    <li
      key={p.email}
      className="border-c-line flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3 last:border-b-0"
    >
      <span className="flex min-w-0 flex-1 basis-56 items-center gap-2.5">
        <Avatar name={p.name} size="sm" />
        <span className="min-w-0">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-medium">{p.name}</span>
            {p.admin && <Tag>Admin</Tag>}
            {!p.signedIn && <Tag>Not signed in yet</Tag>}
          </span>
          {p.signedIn && <span className="text-c-fg3 block truncate text-xs">{p.email}</span>}
        </span>
      </span>
      <RoleBoxes
        email={p.email}
        held={p.roles}
        disabled={readOnly || saving !== null}
        onChange={(roles) => void save(p.email, roles)}
      />
    </li>
  )

  return (
    <>
      <TopBar icon={<Users className="text-c-fg2 size-3.5" />} title="Team" />
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <div className="mx-auto max-w-3xl space-y-3">
          <p className="text-c-fg2 px-1">
            A role decides what someone&rsquo;s Home and sidebar show. It doesn&rsquo;t change what
            they can open. Someone with no role sees everything.
          </p>

          {managedIn !== null && (
            <p className="border-c-line bg-c-raised text-c-fg2 rounded-xl border px-4 py-3">
              {readOnly
                ? `Roles are set in ${managedIn}. This page shows what each person holds.`
                : `Roles are kept in ${managedIn}. A change here is saved to the person's account there, once they have signed in.`}
            </p>
          )}

          {error && (
            <p role="alert" className="text-c-danger px-1">
              {error}
            </p>
          )}

          <section className="border-c-line bg-c-raised rounded-xl border" data-guide="team-people">
            <ul className={cx(people.length === 0 && 'hidden')}>{people.map(row)}</ul>
            {people.length === 0 && (
              <p className="text-c-fg3 px-4 py-5 text-center">Nobody has signed in yet.</p>
            )}
          </section>

          {byEmail && !readOnly && (
            <form
              data-guide="team-add"
              className="border-c-line bg-c-raised space-y-3 rounded-xl border p-4"
              onSubmit={async (e) => {
                e.preventDefault()

                if (await save(email, adding)) {
                  setEmail('')
                  setAdding([])
                }
              }}
            >
              <div>
                <h2 className="font-medium">Give someone a role before they sign in</h2>
                <p className="text-c-fg2">
                  Their Home is ready the first time they do. The address must be one the CRM lets
                  in.
                </p>
              </div>
              <label className="block">
                <span className="sr-only">Email address</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className={cx(inputClass, 'max-w-sm')}
                />
              </label>
              <RoleBoxes
                email={email || 'the new person'}
                held={adding}
                disabled={saving !== null}
                onChange={setAdding}
              />
              <Button
                type="submit"
                variant="primary"
                disabled={saving !== null || adding.length === 0}
              >
                Add
              </Button>
            </form>
          )}
        </div>
      </div>
    </>
  )
}
