import { lazyRouteComponent } from '@tanstack/react-router'

/**
 * A page the Spool lays out itself (`ui.pages` in crm.config.json), at
 * `/pages/<key>`. The layout reads what it shows through its own queries, so
 * the route loads only when it was last asked to: every reload of the page (a
 * save somewhere, a live refresh) is a new moment, and the layout reads its
 * queries again. See docs/layouts.md.
 */
export const customPage = {
  loader: () => ({ at: Date.now() }),
  component: lazyRouteComponent(() => import('../views/custom'), 'CustomPage'),
}
