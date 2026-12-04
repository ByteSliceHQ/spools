import { createServerFn } from '@tanstack/react-start'

import * as crm from './operations/crm'
import { crmHandler, publicHandler } from './runtime/boundary'

/**
 * The interface's way in to records, search and the session. What each does
 * is an operation (src/server/operations/crm.ts), shared with the HTTP API;
 * here it is only bound to TanStack Start. Every function re-checks the
 * session and the config access allowlist (`crmHandler`).
 */

export const getCrmSession = createServerFn({ method: 'GET' }).handler(
  publicHandler(crm.session.name, crm.session.run),
)

export const getBrandFn = createServerFn({ method: 'GET' }).handler(
  publicHandler(crm.brand.name, crm.brand.run),
)

export const searchIndexFn = createServerFn({ method: 'GET' })
  .validator(crm.searchIndex.input)
  .handler(
    crmHandler(crm.searchIndex.name, crm.searchIndex.run, { headers: crm.searchIndex.headers }),
  )

export const searchDeepFn = createServerFn({ method: 'GET' })
  .validator(crm.searchDeep.input)
  .handler(crmHandler(crm.searchDeep.name, crm.searchDeep.run, { headers: crm.searchDeep.headers }))

export const changedSinceFn = createServerFn({ method: 'GET' })
  .validator(crm.changedSince.input)
  .handler(
    crmHandler(crm.changedSince.name, crm.changedSince.run, { headers: crm.changedSince.headers }),
  )

export const suggestValuesFn = createServerFn({ method: 'GET' })
  .validator(crm.suggestValues.input)
  .handler(
    crmHandler(crm.suggestValues.name, crm.suggestValues.run, {
      headers: crm.suggestValues.headers,
    }),
  )

export const deleteRecordsFn = createServerFn({ method: 'POST' })
  .validator(crm.deleteRecords.input)
  .handler(crmHandler(crm.deleteRecords.name, crm.deleteRecords.run))

export const getRecordFn = createServerFn({ method: 'GET' })
  .validator(crm.getRecord.input)
  .handler(crmHandler(crm.getRecord.name, crm.getRecord.run))

export const searchRelationFn = createServerFn({ method: 'GET' })
  .validator(crm.searchRelation.input)
  .handler(crmHandler(crm.searchRelation.name, crm.searchRelation.run))

export const relationTitlesFn = createServerFn({ method: 'GET' })
  .validator(crm.relationTitles.input)
  .handler(crmHandler(crm.relationTitles.name, crm.relationTitles.run))

export const heldLinksFn = createServerFn({ method: 'GET' })
  .validator(crm.heldLinks.input)
  .handler(crmHandler(crm.heldLinks.name, crm.heldLinks.run))

export const createRecordFn = createServerFn({ method: 'POST' })
  .validator(crm.createRecord.input)
  .handler(crmHandler(crm.createRecord.name, crm.createRecord.run))

export const updateRecordFn = createServerFn({ method: 'POST' })
  .validator(crm.updateRecord.input)
  .handler(crmHandler(crm.updateRecord.name, crm.updateRecord.run))

export const deleteRecordFn = createServerFn({ method: 'POST' })
  .validator(crm.deleteRecord.input)
  .handler(crmHandler(crm.deleteRecord.name, crm.deleteRecord.run))

export const runActionFn = createServerFn({ method: 'POST' })
  .validator(crm.runAction.input)
  .handler(crmHandler(crm.runAction.name, crm.runAction.run))

export const dashboardFn = createServerFn({ method: 'GET' }).handler(
  crmHandler(crm.dashboard.name, crm.dashboard.run),
)
