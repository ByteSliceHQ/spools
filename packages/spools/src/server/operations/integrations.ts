import { Effect } from 'effect'
import { z } from 'zod'

import { hasFeature } from '../features'
import { connectionsOverview, disconnect, setupProblems } from '../integrations'
import { mailboxStatus } from '../sync'
import { nothing, staff } from './define'

/**
 * A front end's integrations page. A teammate is sent their own connections and the ones
 * shared with the team, never another person's, and tokens are never returned.
 * Removing one is for whoever it belongs to: its teammate, or for a shared one
 * whoever may manage it. Each is defined once here (operations/define.ts) and
 * reached by the HTTP API and the server's own code alike.
 */

/** What the teammate can connect, what they and the team have connected, and their mailboxes. */
export const listIntegrations = staff('integrations.list', {
  kind: 'read',
  summary:
    'What the signed-in teammate can connect, what they and the team have connected, and their mailboxes.',
  input: nothing,
  run: ({ user }) =>
    Effect.gen(function* () {
      const [overview, mailboxes, problems] = yield* Effect.all(
        [
          connectionsOverview(user),
          // No mailbox is used without the mailbox module.
          hasFeature('mailbox') ? mailboxStatus(user) : Effect.succeed([]),
          setupProblems,
        ],
        { concurrency: 'unbounded' },
      )

      return {
        /** Why accounts can't be connected on this deployment yet; empty when they can. */
        problems,
        ...overview,
        /** Every mailbox the Spool uses for this teammate: the sign-in account and the connected ones. */
        mailboxes,
      }
    }),
})

export const disconnectIntegration = staff('integrations.disconnect', {
  kind: 'write',
  summary: 'Remove a connected account, for whoever it belongs to or may manage it.',
  input: z.object({ id: z.string().uuid() }),
  run: ({ data, user }) => Effect.map(disconnect(user, data.id), (removed) => ({ removed })),
})
