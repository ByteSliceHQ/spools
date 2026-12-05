import './spool.server'
import handler, { createServerEntry } from '@tanstack/react-start/server-entry'

import { serveSpool } from '@swirls/spools/server'

// TanStack Start's server entry. The Spool is defined before anything is served, and
// `serveSpool` starts its schedules (sequence emails, mailbox sync) beside the app.
export default createServerEntry(serveSpool(handler))
