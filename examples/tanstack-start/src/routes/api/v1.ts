import { createFileRoute } from '@tanstack/react-router'

import { serveApi } from '@swirls/spools/api/http'

// The Spool's HTTP API, mounted in this app: the list of operations.
export const Route = createFileRoute('/api/v1')({ server: { handlers: serveApi() } })
