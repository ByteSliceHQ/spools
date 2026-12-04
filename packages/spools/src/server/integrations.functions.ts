import { createServerFn } from '@tanstack/react-start'

import * as integrations from './operations/integrations'
import { crmHandler } from './runtime/boundary'

/**
 * The interface's way in to the Integrations page. What each does is an
 * operation (src/server/operations/integrations.ts), shared with the HTTP API;
 * here it is only bound to TanStack Start.
 */

/** What the teammate can connect, what they and the team have connected, and their mailboxes. */
export const listIntegrationsFn = createServerFn({ method: 'GET' }).handler(
  crmHandler(integrations.listIntegrations.name, integrations.listIntegrations.run),
)

export const disconnectIntegrationFn = createServerFn({ method: 'POST' })
  .validator(integrations.disconnectIntegration.input)
  .handler(
    crmHandler(integrations.disconnectIntegration.name, integrations.disconnectIntegration.run),
  )
