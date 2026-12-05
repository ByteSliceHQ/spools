import { assistantHandlers } from './api/assistant'
import { assistantStreamHandlers } from './api/assistant-stream'
import { authHandlers } from './api/auth'
import { emailWebhookHandlers } from './api/email-webhook'
import { fileHandlers } from './api/file'
import { integrationCallbackHandlers } from './api/integration-callback'
import { integrationConnectHandlers } from './api/integration-connect'
import { mailSyncHandlers } from './api/mail-sync'
import { marketingHandlers } from './api/marketing'
import { sequencesHandlers } from './api/sequences'
import { toolsHandlers } from './api/tools'
import { unsubscribeHandlers } from './api/unsubscribe'
import { uploadHandlers } from './api/upload'
import { warmHandlers } from './api/warm'
import type { Feature } from './core/features'
import { bootSpool } from './server/entry'
import { hasFeature } from './server/features'
import { withSecurityHeaders } from './server/headers'
import { fromThisSite, httpApi, type HttpApiOptions } from './server/http'
import { madeByAdapter } from './server/runtime/boundary'

/**
 * A whole Spool as one handler, with no web framework: the server a front end
 * talks to. For `Bun.serve` or anything else that speaks `Request` and
 * `Response`:
 *
 *   // after src/spool.server.ts has defined the Spool
 *   const spools = headlessServer()
 *   Bun.serve({ port: 3000, fetch: (request) => spools.fetch(request) })
 *
 * It answers:
 *
 *   /api/v1/*                    every operation (src/server/http.ts)
 *   /api/auth/*                  the auth adapter's own sign-in, when it has one
 *   /api/files/*                 downloads, and uploads relayed through the server
 *   /api/assistant*              the assistant's chat
 *   /api/integrations/*          connecting an account (OAuth)
 *   /api/swirls/tools/*          the tool API workflows and the assistant call
 *   /api/webhooks/email          bounces and complaints from the email service
 *   /api/cron/*                  what a scheduler calls on a serverless host
 *   /unsubscribe  (POST)         one-click unsubscribe from an email
 *   /healthz
 *
 * and starts what a Spool's server starts (the schedules, the start-up checks).
 * The pages those addresses lead back to (after sign-in, after connecting an
 * account, the unsubscribe page) are the front end's to draw. An app inside a
 * web framework mounts the same handlers in its own routes instead (src/api).
 */

export type HeadlessOptions = HttpApiOptions & {
  /**
   * Endpoints of the app's own or of its modules, by address: `:name` for a
   * part that varies, which the handler gets in `params`.
   *
   *   routes: { '/api/approvals/:id': approvalHandlers }
   *
   * Looked at after the Spool's own addresses, which they can't take.
   */
  routes?: Readonly<Record<string, Handlers<Found>>>
}

type Found = Readonly<Record<string, string>>
type Answer = (request: Request, found: Found) => Promise<Response>

/** The methods a route answers, each given the request and the route's own params. */
type Handlers<P> = Partial<
  Record<string, (input: { request: Request; params: P }) => Promise<Response>>
>

/**
 * A route: an address with `:name` for a part that varies and a trailing `*`
 * for the rest, and the handlers that answer there (src/api), given their
 * params as they name them.
 */
const route = <P>(
  pattern: string,
  handlers: Handlers<P>,
  params: (found: Found) => P,
  feature?: Feature,
) => {
  const source = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/:(\w+)/g, '(?<$1>[^/]+)')
    .replace(/\/\*$/, '/(?<rest>.*)')

  const address = new RegExp(`^${source}$`)

  const answer: Answer = (request, found) => {
    const handler = handlers[request.method]

    return handler
      ? handler({ request, params: params(found) })
      : Promise.resolve(
          new Response('Method not allowed', {
            status: 405,
            headers: { Allow: Object.keys(handlers).join(', ') },
          }),
        )
  }

  return { address, answer, feature }
}

const none = () => ({})

/** A part of the address, decoded. One that isn't an address at all is no part: nothing answers to "". */
const part = (found: Found, name: string) => {
  try {
    return decodeURIComponent(found[name] ?? '')
  } catch {
    return ''
  }
}

const built = [
  route('/api/auth/*', authHandlers, none),
  route('/api/assistant', assistantHandlers, none),
  route('/api/assistant/:sessionId/stream', assistantStreamHandlers, (found) => ({
    sessionId: part(found, 'sessionId'),
  })),
  route('/api/files/uploads/:id', uploadHandlers, (found) => ({ id: part(found, 'id') })),
  route('/api/files/:id', fileHandlers, (found) => ({ id: part(found, 'id') })),
  route('/api/integrations/:provider/connect', integrationConnectHandlers, (found) => ({
    provider: part(found, 'provider'),
  })),
  route('/api/integrations/:provider/callback', integrationCallbackHandlers, (found) => ({
    provider: part(found, 'provider'),
  })),
  route('/api/swirls/tools/:tool', toolsHandlers, (found) => ({ tool: part(found, 'tool') })),
  route('/api/webhooks/email', emailWebhookHandlers, none, 'sequences'),
  route('/api/cron/mail-sync', mailSyncHandlers, none, 'mailbox'),
  route('/api/cron/sequences', sequencesHandlers, none, 'sequences'),
  route('/api/cron/marketing', marketingHandlers, none, 'marketing'),
  route('/api/cron/warm', warmHandlers, none),
  route('/unsubscribe', unsubscribeHandlers, none, 'sequences'),
]

/**
 * The addresses a signed-in browser's cookie alone opens for a change, besides
 * the HTTP API (which checks for itself): another site's page must not reach
 * them through someone's browser. Inside TanStack Start its CSRF middleware does this
 * (src/start.ts).
 */
const cookieOnly = (path: string) => path === '/api/assistant' || path.startsWith('/api/assistant/')

/** A Spool's server with no web framework. Call once, after src/spool.server.ts has defined the Spool. */
export function headlessServer(options: HeadlessOptions = {}) {
  const base = (options.basePath ?? '/api/v1').replace(/\/+$/, '')
  const api = httpApi(options)

  bootSpool()

  const unchecked = Object.entries(options.routes ?? {}).flatMap(([pattern, handlers]) =>
    Object.entries(handlers)
      .filter(([, handler]) => !madeByAdapter(handler))
      .map(([method]) => `${method} ${pattern}`),
  )

  if (unchecked.length > 0) {
    // Refused before the server takes a request: such a handler would answer anyone.
    throw new Error(
      `These routes have a handler that no route adapter made, so nothing checks who is calling: ${unchecked.join(', ')}. Wrap each in apiRoute, cronRoute or publicRoute from @swirls/spools/handlers (docs/extending.md#endpoints-of-your-own).`,
    )
  }

  const routes = [
    // A built-in feature's addresses are there only in a Spool that has the feature.
    ...built.filter(({ feature }) => feature === undefined || hasFeature(feature)),
    ...Object.entries(options.routes ?? {}).map(([pattern, handlers]) =>
      route(pattern, handlers, (found) => found),
    ),
  ]

  const answer = (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname

    if (path === '/healthz') {
      return Promise.resolve(new Response('ok'))
    }

    if (path === base || path.startsWith(`${base}/`)) {
      return api(request)
    }

    if (cookieOnly(path) && !fromThisSite(request)) {
      return Promise.resolve(new Response('Forbidden', { status: 403 }))
    }

    for (const { address, answer: answerAt } of routes) {
      const found = address.exec(path)

      if (found) {
        return answerAt(request, found.groups ?? {})
      }
    }

    return Promise.resolve(Response.json({ error: 'Not found' }, { status: 404 }))
  }

  return {
    fetch: async (request: Request): Promise<Response> => {
      try {
        return withSecurityHeaders(await answer(request))
      } catch (error) {
        // Whoever asked went away: nobody is waiting for an answer.
        if (request.signal.aborted) {
          return new Response(null, { status: 499 })
        }

        throw error
      }
    },
  }
}
