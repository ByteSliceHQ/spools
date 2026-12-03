import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

import { whereSchema } from '../crm/openui/where'
import { layoutRecords, MAX_LAYOUT_ROWS } from './layouts'
import { crmHandler } from './runtime/boundary'
import { crmConfig } from './spool'

/**
 * What a layout's `records` tool reads (src/crm/ui/openui/tools.ts): a page of
 * an object's records by `where`, with how many match (src/server/layouts.ts).
 * Everything else a layout does goes through the server functions the CRM's
 * own pages use.
 */

const objectKey = z.string().refine((k) => Object.hasOwn(crmConfig().objects, k), 'Unknown object')

export const layoutRecordsFn = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      objectKey,
      where: whereSchema.optional(),
      q: z
        .string()
        .transform((q) => q.slice(0, 200))
        .optional(),
      sort: z.object({ field: z.string(), dir: z.enum(['asc', 'desc']).default('asc') }).optional(),
      // A limit nobody could mean is the default, not an error.
      limit: z.number().int().positive().max(MAX_LAYOUT_ROWS).catch(50).default(50),
    }),
  )
  .handler(crmHandler('layouts.records', ({ data, user }) => layoutRecords(data, user.id)))
