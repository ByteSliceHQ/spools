import type { QueryClient } from '@tanstack/react-query'

import { createQueries } from '@swirls/spools/query'
import { startClient } from '@swirls/spools/start/client'

import type { SpoolObjects } from '../../../apps/starter/src/spool.types'
import { beforeRequest } from './session'

/**
 * The typed client for the Spool in this app. In the browser it calls
 * /api/v1; in a loader on the server it asks the API in the same process, as
 * whoever the page is being drawn for. `SpoolObjects` is generated from
 * spool.config.json, so every field of every object is known here.
 */
export const spool = startClient<SpoolObjects>({ beforeRequest })

/** Every operation as query and mutation options. A change marks what was read stale. */
export const queriesFor = (queryClient: QueryClient) => createQueries(spool, { queryClient })

export type Queries = ReturnType<typeof queriesFor>
