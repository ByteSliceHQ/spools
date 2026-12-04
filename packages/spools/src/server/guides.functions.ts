import { createServerFn } from '@tanstack/react-start'

import * as guides from './operations/guides'
import { crmHandler } from './runtime/boundary'

/**
 * The interface's way in to a person's own progress through the guides. What
 * each does is an operation (src/server/operations/guides.ts), shared with the
 * HTTP API; here it is only bound to TanStack Start.
 */

/** A guide was finished or dismissed: don't offer it to this person again. */
export const markGuideFn = createServerFn({ method: 'POST' })
  .validator(guides.markGuide.input)
  .handler(crmHandler(guides.markGuide.name, guides.markGuide.run))

/** Stop offering this person guides, or start again. */
export const setGuideOffersFn = createServerFn({ method: 'POST' })
  .validator(guides.setGuideOffers.input)
  .handler(crmHandler(guides.setGuideOffers.name, guides.setGuideOffers.run))
