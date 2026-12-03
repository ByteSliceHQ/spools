import { z } from 'zod'

import { devAuthClient } from '@swirls/spools/auth/dev/ui'
import { defineLayoutComponent, defineSpoolUi } from '@swirls/spools/ui/slots'

import { approvalsUi } from '../../../examples/modules/approvals/ui'

/** The browser half of e2e/spool.server.ts. */
export const authClients = [devAuthClient]

/** A component of the app's own, for the layouts of e2e/layouts.ts: the kit hasn't one like it. */
const DealCount = defineLayoutComponent({
  name: 'DealCount',
  description: 'How many deals there are, in words.',
  props: z.object({ count: z.number() }),
  Component: ({ props }) => (
    <p data-own="deal-count">{props.count === 1 ? 'One deal' : `${props.count} deals`} in all</p>
  ),
})

/**
 * The example Approvals module's panels and sidebar link. One build serves
 * every server of the browser tests, so it is here for all of them; it shows
 * only on the one whose Spool uses the module (`E2E_MODULES=1`), where its
 * objects are (modules.e2e.ts). And a layout component of the app's own.
 */
export const ui = defineSpoolUi({ modules: [approvalsUi], components: [DealCount] })
