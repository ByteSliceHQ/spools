/**
 * The typed client, as a front end or a script of yours would use it:
 *
 *   bun run dev                 # in one terminal
 *   bun examples/client.ts      # in another
 *
 * `SpoolObjects` is generated from spool.config.json (`bun run gen`), so each object's
 * fields are known here: rename a field in the config and this stops compiling.
 */
import { createClient, SpoolsError } from '@swirls/spools/client'

import type { SpoolObjects } from '../src/spool.types'

const spool = createClient<SpoolObjects>({
  baseUrl: process.env['SPOOL_URL'] ?? 'http://localhost:3000/api/v1',
  // From a script or a service: an API key (`bunx spools keys create --name ... --as <email>`).
  // From a front end on another site: the signed-in person's token.
  token: () => process.env['SPOOL_API_KEY'] ?? null,
})

try {
  const { user } = await spool.call('session.get')
  console.log(user ? `Signed in as ${user.name || user.email}` : 'Nobody is signed in')

  const contacts = spool.records('contacts')
  const { id } = await contacts.create({ name: 'Ada Lovelace', email: 'ada@example.com' })

  await contacts.update(id, { status: 'qualified' })

  const { record, activities } = await contacts.get(id)
  console.log(
    `${record?.name} is ${record?.status}, with ${activities.length} lines on the timeline`,
  )

  const { rows, total } = await contacts.list({ q: 'ada' })
  console.log(
    `${total} contacts match "ada":`,
    rows.map((row) => row.name),
  )

  await contacts.delete(id)
} catch (error) {
  if (error instanceof SpoolsError) {
    console.error(`${error.status} ${error.code}: ${error.message}`)
    process.exit(1)
  }

  throw error
}
