/// <reference types="vite/client" />

import type { QueryClient } from '@tanstack/react-query'
import {
  createRootRouteWithContext,
  HeadContent,
  Link,
  Outlet,
  Scripts,
} from '@tanstack/react-router'

import type { Queries } from '../spool'

import css from '../styles.css?url'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient; queries: Queries }>()({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Contacts' },
    ],
    links: [{ rel: 'stylesheet', href: css }],
  }),
  component: Root,
})

function Root() {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <nav>
          <Link to="/">Contacts</Link>
          <Link to="/new">New contact</Link>
        </nav>
        <main>
          <Outlet />
        </main>
        <Scripts />
      </body>
    </html>
  )
}
