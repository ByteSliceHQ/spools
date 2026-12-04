import { createFileRoute } from '@tanstack/react-router'

import { serveApi } from '@swirls/spools/api/http'

export const Route = createFileRoute('/api/v1/$')({ server: { handlers: serveApi() } })
