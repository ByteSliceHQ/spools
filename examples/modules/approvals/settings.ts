import { z } from 'zod'

import { defineModuleSettings } from '@swirls/spools/module'

/**
 * The module's settings: `modules.approvals` in spool.config.json.
 *
 *   "modules": { "approvals": { "object": "deals" } }
 */
export const settings = defineModuleSettings(
  'approvals',
  z.object({
    /** The object whose records are sent for approval. It gets an Approval field and a Request approval action. */
    object: z.string().regex(/^[a-z][a-zA-Z0-9]*$/, 'an object key, e.g. "deals"'),
  }),
)
