/**
 * The server: `bun run dev`, and `bun run start` in production. One handler
 * answers everything a Spool answers except pages (the API at /api/v1, sign-in,
 * files, the assistant, webhooks, cron), and starts its schedules.
 */
import './spool.server'
import { headlessServer } from '@swirls/spools/headless'
import { clientIp } from '@swirls/spools/server/client-ip'
import { disposeRuntime } from '@swirls/spools/server/runtime'

const spools = headlessServer({
  // A front end on another site than this server sends each person's sign-in token as a
  // bearer token. Name its origin in both, and the server takes its tokens and lets its
  // pages call:
  //   tokens: { authorizedParties: ['https://app.example.com'] },
  //   origins: ['https://app.example.com'],
  //
  // A script or another service calls with an API key (`bunx spools keys create`). Keys are
  // taken only when this says so, and are kept sealed by the vault:
  //   keys: true,
  //
  // An endpoint of your own is a path and its handlers, each behind a handler from
  // `@swirls/spools/handlers` (`apiRoute`, `cronRoute`, `publicRoute`):
  //   routes: { '/api/hello': { GET: hello } },
})

const trustedHops = Math.max(0, Number.parseInt(process.env['TRUST_PROXY'] ?? '0', 10) || 0)

const server = Bun.serve({
  port: Number(process.env['PORT'] ?? 3000),
  hostname:
    process.env['HOST'] ?? (process.env['NODE_ENV'] === 'production' ? '0.0.0.0' : 'localhost'),
  fetch(request) {
    // Proxies append to X-Forwarded-For, so everything left of the hops we trust is the
    // caller's to make up: keep the one address TRUST_PROXY hops from the right.
    const headers = new Headers(request.headers)

    const ip = clientIp(
      request.headers.get('x-forwarded-for'),
      server.requestIP(request)?.address,
      trustedHops,
    )

    if (ip) {
      headers.set('x-forwarded-for', ip)
    } else {
      headers.delete('x-forwarded-for')
    }

    return spools.fetch(new Request(request, { headers }))
  },
})

console.log(`The API is on http://${server.hostname}:${server.port}/api/v1`)

// Stop taking requests, then let go of the database.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    void server
      .stop()
      .then(() => disposeRuntime())
      .finally(() => process.exit(0))
  })
}
