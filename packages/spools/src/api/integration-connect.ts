import { Effect } from 'effect'

import { toPage } from '../server/front-end'
import { createAuthRequest, isProvider, OAUTH_COOKIE } from '../server/integrations'
import { apiRoute, type RouteInput } from '../server/runtime/boundary'
import * as config from '../server/runtime/config'

const back = (error: string) => toPage('integrations', { error })

/**
 * Start connecting an account as the signed-in teammate: sets a short-lived
 * cookie that ties the flow to this browser, then redirects to the provider's
 * consent screen. For a provider shared by group, `?group=` says which group
 * the connection is for; it is checked and signed into the `state` here, and
 * the callback reads it from there.
 */
export const integrationConnectHandlers = {
  GET: apiRoute(
    'integrations.connect',
    ({ request, params, user }: RouteInput<{ provider: string }>) => {
      // Only our own pages may start a connection for someone: this origin's, or the front end's
      // when it is on another host of the same site (app.acme.com beside api.acme.com).
      const site = request.headers.get('sec-fetch-site')

      if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') {
        return Effect.succeed(new Response('Forbidden', { status: 403 }))
      }

      if (!isProvider(params.provider)) {
        return Effect.succeed(new Response('Unknown provider', { status: 404 }))
      }

      return Effect.gen(function* () {
        const group = new URL(request.url).searchParams.get('group')

        const { url, cookie } = yield* createAuthRequest(
          params.provider,
          user,
          undefined,
          group === null ? {} : { group },
        )

        const secure = ((yield* config.variable('APP_URL')) ?? '').startsWith('https://')
          ? '; Secure'
          : ''

        return new Response(null, {
          status: 302,
          headers: {
            location: url,
            'set-cookie': `${OAUTH_COOKIE}=${cookie}; Path=/api/integrations; Max-Age=600; HttpOnly; SameSite=Lax${secure}`,
            'cache-control': 'no-store',
          },
        })
      }).pipe(Effect.catchTag('IntegrationError', (error) => Effect.succeed(back(error.message))))
    },
    { signedOut: () => toPage('signIn') },
  ),
}
