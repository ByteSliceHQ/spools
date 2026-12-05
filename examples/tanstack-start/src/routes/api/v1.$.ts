import { createFileRoute } from '@tanstack/react-router'

import { serveApi } from '@swirls/spools/api/http'

// And every operation under it: POST /api/v1/records.list, and so on.
export const Route = createFileRoute('/api/v1/$')({ server: { handlers: serveApi() } })
