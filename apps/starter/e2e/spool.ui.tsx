import { z } from 'zod'

import { devAuthClient } from '@swirls/spools/auth/dev/ui'
import { useAlerts } from '@swirls/spools/ui/alerts'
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

/** A component of the app's own that raises alerts of its own (`useAlerts`), one of them while work goes on. */
const Nudge = defineLayoutComponent({
  name: 'Nudge',
  description: 'A button that nudges the team, and says so.',
  props: z.object({}),
  Component: () => {
    const alerts = useAlerts()

    const nudge = () =>
      alerts.during(new Promise<number>((resolve) => setTimeout(() => resolve(3), 900)), {
        doing: 'Nudging the team',
        done: (reached) => `Nudged ${reached} people`,
      })

    return (
      <button type="button" data-own="nudge" onClick={() => void nudge()}>
        Nudge the team
      </button>
    )
  },
})

/**
 * The example Approvals module's panels and sidebar link. One build serves
 * every server of the browser tests, so it is here for all of them; it shows
 * only on the one whose Spool uses the module (`E2E_MODULES=1`), where its
 * objects are (modules.e2e.ts). And layout components of the app's own.
 */
export const ui = defineSpoolUi({
  modules: [approvalsUi],
  components: [DealCount, Nudge],
  // Every alert the CRM raises is heard here: the tests read what was (e2e/tests/alerts.e2e.ts).
  onAlert: (alert) => {
    const heard = document.documentElement.dataset['alertsHeard']

    document.documentElement.dataset['alertsHeard'] = [
      heard,
      `${alert.tone ?? 'info'}: ${alert.text}`,
    ]
      .filter(Boolean)
      .join('\n')
  },
})
