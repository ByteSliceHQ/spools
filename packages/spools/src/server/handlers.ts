import type { Duration } from 'effect'

import * as boundary from './runtime/boundary'
import type { RouteInput } from './runtime/boundary'
import { fromHook } from './runtime/errors'
import type { StaffUser } from './users'

/**
 * For an app's own server functions and endpoints. Each of these checks who is
 * asking before your code runs, gives it the person, stops when the browser goes
 * away, and shows the page the message of an error you throw. They are the
 * framework's own (runtime/boundary.ts), taking plain functions.
 *
 *   import { createServerFn } from '@tanstack/react-start'
 *   import { staffHandler } from '@swirls/spools/handlers'
 *
 *   export const stockFn = createServerFn({ method: 'GET' })
 *     .validator(z.object({ sku: z.string() }))
 *     .handler(staffHandler('stock', async ({ data, user }) => lookUp(data.sku)))
 *
 * The lint rules a new Spool comes with refuse a handler that goes without one,
 * and a server refuses to start with a route whose handler no adapter made.
 */

export type { StaffUser, RouteInput }

/** A server function for signed-in teammates. */
export const staffHandler = <I, A>(
  name: string,
  answer: (input: { data: I; user: StaffUser }) => A | PromiseLike<A>,
  options?: { headers?: Record<string, string> },
) =>
  boundary.staffHandler(
    name,
    (input: { data: I; user: StaffUser }) => fromHook(name, () => answer(input)),
    options,
  )

/** A server function that answers anyone, signed in or not. Nothing staff-only belongs here. */
export const publicHandler = <I, A>(
  name: string,
  answer: (input: { data: I }) => A | PromiseLike<A>,
) => boundary.publicHandler(name, (input: { data: I }) => fromHook(name, () => answer(input)))

/** An endpoint for signed-in teammates. With `idempotency`, a write sent with an `Idempotency-Key` runs once. */
export const apiRoute = <P>(
  name: string,
  answer: (input: RouteInput<P>) => Response | PromiseLike<Response>,
  options?: Parameters<typeof boundary.apiRoute>[2],
) => boundary.apiRoute(name, (input: RouteInput<P>) => fromHook(name, () => answer(input)), options)

/**
 * An endpoint that proves who is calling some other way than the session: check
 * the signature of a webhook, or the token in a link, before anything else.
 */
export const publicRoute = (
  name: string,
  answer: (request: Request) => Response | PromiseLike<Response>,
) => boundary.publicRoute(name, (request) => fromHook(name, () => answer(request)))

/** A scheduled job's endpoint: refuses anyone without `CRON_SECRET`, and answers 504 after `limit`. */
export const cronRoute = (
  name: string,
  answer: (request: Request) => Response | PromiseLike<Response>,
  options?: { limit?: Duration.Input },
) => boundary.cronRoute(name, (request) => fromHook(name, () => answer(request)), options)
