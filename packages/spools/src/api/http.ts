import { httpApi, type HttpApiOptions } from '../server/http'

/**
 * The HTTP API (src/server/http.ts) as an endpoint's handlers, for a Spool on
 * TanStack Start or an app that has brought a Spool into its own. Two route
 * files mount it, the list of operations and everything under it:
 *
 *   // src/routes/api/v1.ts
 *   export const Route = createFileRoute('/api/v1')({ server: { handlers: serveApi() } })
 *
 *   // src/routes/api/v1.$.ts
 *   export const Route = createFileRoute('/api/v1/$')({ server: { handlers: serveApi() } })
 *
 * Who is asking is decided by the API itself, as it is on any server: the
 * session cookie from this site's own pages, a sign-in token from a front end
 * named in `tokens`, or an API key with `keys: true`.
 */
export const serveApi = (options: HttpApiOptions = {}) => {
  const api = httpApi(options)
  const answer = ({ request }: { request: Request }) => api(request)
  return { GET: answer, POST: answer, OPTIONS: answer }
}
