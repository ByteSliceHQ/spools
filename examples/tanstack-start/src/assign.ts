import { createServerFn } from '@tanstack/react-start'
import { Effect } from 'effect'
import { z } from 'zod'

import type { StaffUser } from '@swirls/spools/handlers'
import { staffHandler } from '@swirls/spools/server/runtime/boundary'
import { updateRecord } from '@swirls/spools/server/service'

const snapshot = z.object({ id: z.uuid(), updatedAt: z.iso.datetime() })

// The owner comes only from the verified session. The Effect runs in the
// boundary's existing request fiber, including its scope and cancellation.
export const assignToMe = createServerFn({ method: 'POST' })
  .validator(snapshot)
  .handler(
    staffHandler(
      'contacts.assignToMe',
      ({ data, user }: { data: z.infer<typeof snapshot>; user: StaffUser }) =>
        updateRecord('contacts', data.id, { owner: user.id }, user, {
          updatedAt: data.updatedAt,
        }).pipe(
          Effect.map((record) => (record ? ('saved' as const) : ('missing' as const))),
          Effect.catchTag('Conflict', (error) =>
            error.rule === 'expected' ? Effect.succeed('conflict' as const) : Effect.fail(error),
          ),
        ),
    ),
  )
