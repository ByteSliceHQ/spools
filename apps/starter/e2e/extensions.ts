import { defineExtensions, type IntegrationProvider } from '@swirls/spools/extensions'

import app from '../src/app/extensions'
import { TAGGER, TESS } from './sections'

/**
 * The app's extensions, with three services to connect on the Integrations
 * page when a stand-in provider is running (e2e/provider.ts, at
 * `E2E_PROVIDER_URL`): one of each kind a connection can be. Without that
 * variable (`bun run demo`, `bun run dev:e2e`) these are the app's own.
 */
const acmeUrl = process.env['E2E_PROVIDER_URL'] ?? ''

const acme = (label: string, description: string): IntegrationProvider => ({
  label,
  description,
  clientId: 'E2E_OAUTH_CLIENT_ID',
  clientSecret: 'E2E_OAUTH_CLIENT_SECRET',
  authUrl: `${acmeUrl}/oauth/authorize`,
  tokenUrl: `${acmeUrl}/oauth/token`,
  scopes: ['invoices.write'],
  revokeUrl: `${acmeUrl}/oauth/revoke`,
  // Acme names the company in the callback's address. It is asked whether the new token is for that company.
  account: async ({ get, query }) => {
    const named = query.get('companyId')

    return named
      ? (await get<{ id: string }>(`${acmeUrl}/api/companies/${encodeURIComponent(named)}`)).id
      : undefined
  },
})

const integrations = {
  // The company's books: connected once for everyone, and only the person who runs the CRM manages it.
  acme_books: {
    ...acme('Acme Books', 'Create invoices from won deals'),
    shared: 'team',
    canManage: ['dev@example.com'],
  },
  // One set of books for each branch, which any teammate may connect.
  acme_branch_books: {
    ...acme('Acme Branch Books', "Create invoices from a branch's own books"),
    shared: 'group',
    groups: [
      { key: 'north', label: 'North branch' },
      { key: 'south', label: 'South branch' },
    ],
  },
  // Each person's own.
  acme_phone: acme('Acme Phone', 'Log your calls'),
} satisfies Record<string, IntegrationProvider>

/** Tess holds the role the browser tests of record page sections are about (e2e/sections.ts); nobody else holds one. */
const roles = { held: (user: { id: string }) => (user.id === TESS ? [TAGGER] : []) }

export default defineExtensions(acmeUrl ? { ...app, integrations, roles } : { ...app, roles })
