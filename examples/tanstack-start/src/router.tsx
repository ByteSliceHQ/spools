import { QueryClient } from '@tanstack/react-query'
import { createRouter } from '@tanstack/react-router'
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query'

import { routeTree } from './routeTree.gen'
import { queriesFor } from './spool'

export function getRouter() {
  const queryClient = new QueryClient()

  const router = createRouter({
    routeTree,
    context: { queryClient, queries: queriesFor(queryClient) },
    defaultPreload: 'intent',
    scrollRestoration: true,
    defaultNotFoundComponent: () => <p>There is no page here.</p>,
  })

  // What a loader read on the server is handed to the browser, which starts from it.
  setupRouterSsrQueryIntegration({ router, queryClient })
  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
