import {
  type AnyRequestMiddleware,
  createCsrfMiddleware,
  createIsomorphicFn,
  createMiddleware,
} from '@tanstack/react-start'
import { getRequest, setResponseHeader, setResponseStatus } from '@tanstack/react-start/server'

import { installHost } from './server/runtime/host'
import { spool } from './server/spool'

declare module './server/runtime/auth' {
  interface HostMiddleware {
    /** A TanStack Start request middleware (Clerk's, which reads its session there). */
    start: AnyRequestMiddleware
  }
}

/**
 * A Spool's binding to TanStack Start: the request middleware every Spool on it
 * needs, for `createStart` in the app's src/start.ts, and how the boundary
 * reaches the request a server function is serving (server/runtime/host.ts).
 * Besides the server functions themselves (server/*.functions.ts), this is the
 * only file on the server's side that imports TanStack Start.
 */

// This file is loaded in the browser too (src/start.ts is), so the server's half
// is said in a way the compiler takes out of the browser's copy, imports and all.
const bindHost = createIsomorphicFn().server(() => {
  installHost({
    request: getRequest,
    setHeader: setResponseHeader,
    setStatus: setResponseStatus,
  })
})

bindHost()

/**
 * Reject cross-site requests to anything a signed-in browser can call with its
 * session cookie: server functions and the assistant chat endpoint. Other /api
 * routes authenticate with a bearer token or a signature, not the cookie.
 */
export const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) =>
    ctx.handlerType === 'serverFn' ||
    new URL(ctx.request.url).pathname.startsWith('/api/assistant'),
})

/** Runs the auth adapter's own middleware, if it has one (Clerk reads its session there). */
export const authMiddleware = createMiddleware().server((ctx) => {
  const own = spool().auth.middleware?.options.server
  return own ? own(ctx) : ctx.next()
})
