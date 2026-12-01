import { lazyRouteComponent } from '@tanstack/react-router'

import { teamFn } from '../server/roles.functions'

/** The Team page: who holds which role (`roles` in crm.config.json). For `access.admins`. */
export const teamPage = {
  loader: () => teamFn(),
  component: lazyRouteComponent(() => import('../views/team'), 'Team'),
}
