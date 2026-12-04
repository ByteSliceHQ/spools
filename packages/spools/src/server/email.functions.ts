import { createServerFn } from '@tanstack/react-start'

import * as email from './operations/email'
import { publicHandler } from './runtime/boundary'

/**
 * The interface's way in to unsubscribing, for people who aren't signed in.
 * What it does is an operation (src/server/operations/email.ts), shared with
 * the HTTP API; here it is only bound to TanStack Start.
 */

/** The Unsubscribe button on /unsubscribe. */
export const unsubscribeFn = createServerFn({ method: 'POST' })
  .validator(email.unsubscribe.input)
  .handler(publicHandler(email.unsubscribe.name, email.unsubscribe.run))
