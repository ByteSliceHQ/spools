import { createStart } from '@tanstack/react-start'

import { authMiddleware, csrfMiddleware } from '@swirls/spools/start'
import { withBeforeRequest } from '@swirls/spools/start/client'

import { beforeRequest } from './session'

export const startInstance = createStart(() => ({
  // Keep csrfMiddleware first: it refuses a request before anything acts on it.
  serverFns: { fetch: withBeforeRequest(beforeRequest) },
  requestMiddleware: [csrfMiddleware, authMiddleware],
}))
