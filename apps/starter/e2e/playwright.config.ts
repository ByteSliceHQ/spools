/**
 * Browser tests of the starter (`bun run test:e2e` from the repository root).
 *
 * They run against the harness build (vite.config.e2e.ts: the development
 * sign-in in place of the auth adapter), served the way a deployment is
 * (server.prod.ts). Who is signed in is decided when a server starts, so there
 * are five servers, each on a seeded database of its own (e2e/serve.ts):
 *
 *   staff         signed in as someone on the access list, assistant stubbed
 *   signed-out    nobody is signed in
 *   not-allowed   signed in as someone the access list refuses
 *   scoped        the starter with record scopes laid over its config
 *                 (e2e/scoped.ts), two branches' records, and a file store
 *                 standing in for the real one. Signed in as head office: a
 *                 test is someone else by the `e2e_as` cookie (e2e/spool.server.ts)
 *   modules       the starter using the example Approvals module, set to
 *                 approve deals: its panels and sidebar link (modules.e2e.ts)
 *
 * Another process stands in for a service to connect on the Integrations page
 * (e2e/provider.ts, an OAuth provider), which the staff and scoped servers are
 * set up to use: a vault key of their own, and three providers (e2e/extensions.ts).
 *
 * `E2E_PORT` moves the seven ports (default 4310 to 4316): the three servers
 * above take the first three, the provider the fourth, the scoped server the
 * fifth, its file store the sixth and the modules server the seventh. The tests
 * are named `*.e2e.ts`, not `*.spec.ts`, so that `bun test` leaves them alone.
 */
import { fileURLToPath } from 'node:url'

import { defineConfig, devices } from '@playwright/test'

const starter = fileURLToPath(new URL('..', import.meta.url))
const firstPort = Number(process.env['E2E_PORT'] || 4310)
const ci = !!process.env['CI']

const origin = (port: number) => `http://localhost:${port}`
const providerPort = firstPort + 3
const client = { E2E_OAUTH_CLIENT_ID: 'e2e-client', E2E_OAUTH_CLIENT_SECRET: 'e2e-secret' }

/**
 * What connecting an account needs, for the server at one port: the stand-in provider, where the
 * provider sends the browser back to, and no CipherStash credentials, so the vault's development
 * stand-in seals whatever a developer's own .env says. None of it is a secret: it is used here
 * and nowhere else.
 */
const connecting = (port: number) => ({
  ...client,
  E2E_PROVIDER_URL: origin(providerPort),
  APP_URL: origin(port),
  APP_SECRET: 'browser-tests-only-'.padEnd(40, '0'),
  CS_WORKSPACE_CRN: '',
  CS_CLIENT_ID: '',
  CS_CLIENT_KEY: '',
  CS_CLIENT_ACCESS_KEY: '',
})

const scopedPort = firstPort + 4
const filesPort = firstPort + 5
const modulesPort = firstPort + 6

/**
 * What the scoped server is given: who everyone is signed in as, and a file
 * store that is the stand-in the unit tests use, served for a browser. None of
 * it is a secret: the key is the stand-in's own, and is used nowhere else.
 */
const scoped = {
  E2E_SCOPES: '1',
  DEV_AUTH_EMAIL: 'hana@example.com',
  FLASHDRIVE_API_KEY: 'local-fake-key',
  FLASHDRIVE_DRIVE_ID: '2f0c1c7e-58a1-4d0e-9a53-0f6c1f8f4b11',
  FLASHDRIVE_BASE_URL: origin(filesPort),
  // Its people connect accounts too: a branch's books, which someone who writes nothing may not.
  ...connecting(scopedPort),
}

const servers = [
  { name: 'staff', port: firstPort, env: { E2E_ASSISTANT: 'stub', ...connecting(firstPort) } },
  { name: 'signed-out', port: firstPort + 1, env: { DEV_AUTH_SIGNED_OUT: '1' } },
  { name: 'not-allowed', port: firstPort + 2, env: { DEV_AUTH_EMAIL: 'otto@elsewhere.test' } },
  { name: 'scoped', port: scopedPort, env: scoped },
  { name: 'modules', port: modulesPort, env: { E2E_MODULES: '1' } },
] as const

/** The tests that are one server's alone. The staff server runs every other. */
const own = /(signed-out|not-allowed|scopes|modules)\.e2e\.ts$/

export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  // One at a time: the tests of one server share its database, and PGlite is one connection.
  workers: 1,
  forbidOnly: ci,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { outputFolder: './playwright-report', open: 'never' }]],
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  projects: servers.map(({ name, port }) => ({
    name,
    testMatch:
      name === 'staff'
        ? /\.e2e\.ts$/
        : name === 'scoped'
          ? /scopes\.e2e\.ts$/
          : new RegExp(`${name}\\.e2e\\.ts$`),
    testIgnore: name === 'staff' ? own : [],
    use: { baseURL: origin(port) },
  })),
  // Started one after another, so only the first has to build.
  webServer: [
    ...servers.map(({ name, port, env }, i) => ({
      name,
      command:
        i === 0
          ? 'bunx --bun vite build --config vite.config.e2e.ts && bun e2e/serve.ts'
          : 'bun e2e/serve.ts',
      cwd: starter,
      url: `${origin(port)}/healthz`,
      env: { ...env, E2E_NAME: name, PORT: String(port) },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore' as const,
      stderr: 'pipe' as const,
      gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 5000 },
    })),
    {
      name: 'files',
      // The file store the framework's own tests stand in for the real one with, served for a browser.
      command: `bun ../../packages/spools/src/testing/fake-file-store.ts ${filesPort}`,
      cwd: starter,
      // It answers anything without its key with 401, which is an answer.
      url: `${origin(filesPort)}/healthz`,
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: 'ignore' as const,
      stderr: 'pipe' as const,
      gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 5000 },
    },
    {
      name: 'provider',
      command: 'bun e2e/provider.ts',
      cwd: starter,
      url: `${origin(providerPort)}/healthz`,
      env: { ...client, PORT: String(providerPort) },
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: 'ignore' as const,
      stderr: 'pipe' as const,
      gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 5000 },
    },
  ],
})
