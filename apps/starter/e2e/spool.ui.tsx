import { useState } from 'react'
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
 * A component of the app's own that stays at the bottom of the page, as a panel with a form's
 * button in it does, and whose every press is refused: the alert saying so stays up, and the
 * button has to be reachable all the same (e2e/tests/alerts.e2e.ts).
 */
const SignOff = defineLayoutComponent({
  name: 'SignOff',
  description: 'A button at the bottom of the page that is refused, and says so.',
  props: z.object({}),
  Component: () => {
    const alerts = useAlerts()
    const [tries, setTries] = useState(0)

    const signOff = () => {
      setTries((now) => now + 1)
      alerts.show({ tone: 'danger', text: 'Not signed off', detail: 'A deal is still open.' })
    }

    return (
      <div
        style={{
          position: 'sticky',
          bottom: 0,
          display: 'flex',
          justifyContent: 'center',
          pointerEvents: 'none',
        }}
      >
        <button
          type="button"
          data-own="sign-off"
          data-tries={tries}
          style={{ pointerEvents: 'auto' }}
          onClick={signOff}
        >
          Sign off
        </button>
      </div>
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
  components: [DealCount, Nudge, SignOff],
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
