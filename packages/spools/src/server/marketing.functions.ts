import { createServerFn } from '@tanstack/react-start'

import * as marketing from './operations/marketing'
import { crmHandler } from './runtime/boundary'

/**
 * The interface's way in to the Marketing page. What each does is an operation
 * (src/server/operations/marketing.ts), shared with the HTTP API; here it is
 * only bound to TanStack Start.
 */

/** Everything the page shows, or `null` when the config has no `marketing`. */
export const getMarketingFn = createServerFn({ method: 'GET' }).handler(
  crmHandler(marketing.getMarketing.name, marketing.getMarketing.run),
)

export const scanSiteFn = createServerFn({ method: 'POST' }).handler(
  crmHandler(marketing.scanSite.name, marketing.scanSite.run),
)

export const profileSiteFn = createServerFn({ method: 'POST' }).handler(
  crmHandler(marketing.profileSite.name, marketing.profileSite.run),
)

export const draftPostFn = createServerFn({ method: 'POST' })
  .validator(marketing.draftPost.input)
  .handler(crmHandler(marketing.draftPost.name, marketing.draftPost.run))

export const schedulePostFn = createServerFn({ method: 'POST' })
  .validator(marketing.schedulePost.input)
  .handler(crmHandler(marketing.schedulePost.name, marketing.schedulePost.run))

export const unschedulePostFn = createServerFn({ method: 'POST' })
  .validator(marketing.unschedulePost.input)
  .handler(crmHandler(marketing.unschedulePost.name, marketing.unschedulePost.run))

export const publishPostFn = createServerFn({ method: 'POST' })
  .validator(marketing.publishPost.input)
  .handler(crmHandler(marketing.publishPost.name, marketing.publishPost.run))

export const releasePostFn = createServerFn({ method: 'POST' })
  .validator(marketing.releasePost.input)
  .handler(crmHandler(marketing.releasePost.name, marketing.releasePost.run))

export const deletePostFn = createServerFn({ method: 'POST' })
  .validator(marketing.deletePost.input)
  .handler(crmHandler(marketing.deletePost.name, marketing.deletePost.run))

export const syncAdsFn = createServerFn({ method: 'POST' }).handler(
  crmHandler(marketing.syncAds.name, marketing.syncAds.run),
)
