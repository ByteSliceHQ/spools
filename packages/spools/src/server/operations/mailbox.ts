import { Effect } from 'effect'

import { mailboxStatus, syncMine } from '../sync'
import { nothing, staff } from './define'

/**
 * The signed-in teammate's own mailboxes. Each is defined once here
 * (operations/define.ts) and reached by the HTTP API and the server's own code alike.
 */

/** The signed-in teammate's Google and Microsoft accounts, and what the Spool can do with each. */
export const status = staff('mailbox.status', {
  feature: 'mailbox',
  kind: 'read',
  summary:
    "The signed-in teammate's Google and Microsoft accounts, and what the Spool can do with each.",
  input: nothing,
  run: ({ user }) => Effect.map(mailboxStatus(user), (accounts) => ({ accounts })),
})

/** Read the teammate's own mailbox and calendar now. */
export const syncMailbox = staff('mailbox.sync', {
  feature: 'mailbox',
  kind: 'write',
  summary: "Read the signed-in teammate's own mailbox and calendar into the Spool now.",
  input: nothing,
  run: ({ user }) => syncMine(user),
})
