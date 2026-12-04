import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

import { MAX_SUMMARY_FIELDS, MAX_SUMMARY_TOP } from '../crm/openui/summary'
import { whereSchema } from '../crm/openui/where'
import { layoutRecords, layoutSummary, MAX_LAYOUT_ROWS } from './layouts'
import { crmHandler } from './runtime/boundary'
import { crmConfig } from './spool'

/**
 * What a layout's `records` tool reads (src/crm/ui/openui/tools.ts): a page of
 * an object's records by `where`, with how many match (src/server/layouts.ts).
 * And its `summary` tool: every matching record counted and added up by a
 * field. Everything else a layout does goes through the server functions the
 * CRM's own pages use.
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

const fieldKey = z.string().min(1).max(80)

export const layoutSummaryFn = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      objectKey,
      by: fieldKey.optional(),
      sum: fieldKey.optional(),
      where: whereSchema.optional(),
      // More than a summary hands over is the most it does, not an error.
      top: z.number().int().min(0).max(MAX_SUMMARY_TOP).catch(MAX_SUMMARY_TOP).optional(),
      fields: z.array(fieldKey).max(MAX_SUMMARY_FIELDS).optional(),
    }),
  )
  .handler(crmHandler('layouts.summary', ({ data, user }) => layoutSummary(data, user.id)))
