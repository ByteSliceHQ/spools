import { createServerFn } from '@tanstack/react-start'

import * as layouts from './operations/layouts'
import { crmHandler } from './runtime/boundary'

/**
 * The interface's way in to what a layout's `records` and `summary` tools read
 * (src/crm/ui/openui/tools.ts). What each does is an operation
 * (src/server/operations/layouts.ts), shared with the HTTP API; here it is only
 * bound to TanStack Start.
 */

export const layoutRecordsFn = createServerFn({ method: 'GET' })
  .validator(layouts.records.input)
  .handler(crmHandler(layouts.records.name, layouts.records.run))

export const layoutSummaryFn = createServerFn({ method: 'GET' })
  .validator(layouts.summary.input)
  .handler(crmHandler(layouts.summary.name, layouts.summary.run))
