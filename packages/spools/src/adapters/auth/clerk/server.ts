import { auth, clerkClient, clerkMiddleware } from '@clerk/tanstack-react-start/server'

import type { AuthAdapter } from '../../../server/runtime/auth'
import { type ClerkOptions, clerkIn, middlewareParties } from './core'

export * from './core'

/**
 * Sign-in with Clerk in a Spool on TanStack Start: Clerk's middleware reads the
 * session, and `auth()` hands it over. The adapter itself is core.ts; a Spool
 * with no web framework uses backend.ts instead.
 */
export const clerk = (options: ClerkOptions = {}): AuthAdapter =>
  clerkIn(
    {
      client: () => clerkClient(),
      // Read on each request: the environment is the server's, not the build's.
      middleware: clerkMiddleware(() => ({ authorizedParties: middlewareParties(options) })),
      session: () => auth(),
    },
    options,
  )
