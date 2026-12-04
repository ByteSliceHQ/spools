import { createServerFn } from '@tanstack/react-start'

import * as mailbox from './operations/mailbox'
import { crmHandler } from './runtime/boundary'

/**
 * The interface's way in to the signed-in teammate's own mailboxes. What each
 * does is an operation (src/server/operations/mailbox.ts), shared with the
 * HTTP API; here it is only bound to TanStack Start.
 */

/** The signed-in teammate's Google and Microsoft accounts, and what the CRM can do with each. */
export const mailboxStatusFn = createServerFn({ method: 'GET' }).handler(
  crmHandler(mailbox.status.name, mailbox.status.run),
)

/** Read the teammate's own mailbox and calendar now. */
export const syncMailboxFn = createServerFn({ method: 'POST' }).handler(
  crmHandler(mailbox.syncMailbox.name, mailbox.syncMailbox.run),
)
