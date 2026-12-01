import { clerkClient } from '@swirls/spools/auth/clerk/ui'
import { devAuthClient } from '@swirls/spools/auth/dev/ui'
import { defineSpoolUi } from '@swirls/spools/ui/slots'

/** The browser halves of the auth adapters spool.server.ts may choose. The page uses the one the server chose. */
export const authClients = [clerkClient, devAuthClient]

/**
 * The browser halves of the modules spool.server.ts lists, in the same order, and
 * panels and sidebar links of your own. See docs/modules.md.
 */
export const ui = defineSpoolUi({ modules: [] })
