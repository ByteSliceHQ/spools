import { createIsomorphicFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'

import { type AnyObjects, createClient, type Objects } from './client'
import { httpApi } from './server/http'

/**
 * The typed client (src/client.ts) for an app on TanStack Start that has a
 * Spool in it and its API mounted (src/api/http.ts). The same client works in
 * both places a Start app runs its code:
 *
 * - in the browser it calls the API at `basePath`, and the session cookie says
 *   who is asking;
 * - on the server, in a loader or a server function, it asks the API in this
 *   process, as whoever the request being served is from. There is no second
 *   HTTP request, and nothing to configure for it to find its own address.
 *
 * Either way it is the HTTP API that answers, with the checks it always makes.
 *
 *   export const spool = startClient<SpoolObjects>()
 *   export const queries = createQueries(spool, { queryClient })
 */

// This file is loaded in the browser too, so the server's half is said in a way
// the compiler takes out of the browser's copy, imports and all (as src/start.ts).
const sender = createIsomorphicFn()
  .client((_basePath: string) => (input: string, init: RequestInit) => fetch(input, init))
  .server((basePath: string) => {
    const api = httpApi({ basePath })

    return (input: string, init: RequestInit) => {
      const serving = getRequest()
      const headers = new Headers(init.headers)
      const cookie = serving.headers.get('cookie')

      // Whoever the page is being drawn for is who is asking. Nothing else of theirs is
      // passed on: a bearer token they sent the page is no token for the API.
      if (cookie) {
        headers.set('cookie', cookie)
      }

      // This call is the server's own, on its own site, which is what a browser's same-origin
      // request says of itself.
      headers.set('sec-fetch-site', 'same-origin')

      return api(
        new Request(new URL(input, serving.url), {
          method: init.method ?? 'POST',
          headers,
          body: init.body ?? null,
          signal: init.signal ?? serving.signal,
        }),
      )
    }
  })

export type StartClientOptions = {
  /** Where the API is mounted in this app. `/api/v1` unless it says. */
  readonly basePath?: string
  /** The record scope to work in, in a Spool that has them: a scope's key, or `*` for all of theirs. */
  readonly scope?: () => string | null
}

/** A client for the Spool in this TanStack Start app. Give it the app's generated `SpoolObjects` for typed records. */
export const startClient = <C extends Objects = AnyObjects>(options: StartClientOptions = {}) => {
  const basePath = (options.basePath ?? '/api/v1').replace(/\/+$/, '')

  return createClient<C>({
    baseUrl: basePath,
    fetch: sender(basePath),
    scope: options.scope ?? (() => null),
  })
}
