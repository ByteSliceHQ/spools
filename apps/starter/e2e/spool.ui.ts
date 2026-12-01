import { devAuthClient } from '@swirls/spools/auth/dev/ui'
import { defineSpoolUi } from '@swirls/spools/ui/slots'

import { approvalsUi } from '../../../examples/modules/approvals/ui'

/** The browser half of e2e/spool.server.ts. */
export const authClients = [devAuthClient]

/**
 * The example Approvals module's panels and sidebar link. One build serves
 * every server of the browser tests, so it is here for all of them; it shows
 * only on the one whose Spool uses the module (`E2E_MODULES=1`), where its
 * objects are (modules.e2e.ts).
 */
export const ui = defineSpoolUi({ modules: [approvalsUi] })
