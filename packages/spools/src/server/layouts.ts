import { Effect } from 'effect'

import { cleanFilters } from '../crm/filters'
import { type Where, whereFilters } from '../crm/openui/where'
import * as records from './records'
import { Invalid } from './runtime/errors'
import { crmConfig, getObject } from './spool'

/**
 * What a layout's `records` tool reads: a page of an object's records by
 * `where`, with how many match.
 *
 * It is a list like any other: `listRecords` checks role access and record
 * scopes, and `cleanFilters` drops what the config doesn't allow.
 */

/** The most rows a layout is given at once. */
export const MAX_LAYOUT_ROWS = 200

export type LayoutRecordsInput = {
  readonly objectKey: string
  readonly where?: Where | undefined
  readonly q?: string | undefined
  readonly sort?: { readonly field: string; readonly dir: 'asc' | 'desc' } | undefined
  readonly limit: number
}

export const layoutRecords = Effect.fn('layouts.records')(function* (
  input: LayoutRecordsInput,
  viewerId: string,
) {
  const obj = getObject(input.objectKey)
  const unknown = Object.keys(input.where ?? {}).find((key) => !Object.hasOwn(obj.fields, key))

  // A field the object hasn't would be dropped, and the list would be every record.
  if (unknown !== undefined) {
    return yield* new Invalid({
      message: `"${unknown}" is not a field of ${input.objectKey}`,
    })
  }

  const filters = cleanFilters(crmConfig().objects, input.objectKey, whereFilters(obj, input.where))

  const query = { objectKey: input.objectKey, q: input.q, filters, viewerId }

  const [rows, total] = yield* Effect.all(
    [
      records.listRecords({
        ...query,
        sort: input.sort ? [input.sort] : undefined,
        limit: Math.min(input.limit, MAX_LAYOUT_ROWS),
        // A list shows a related record's title and links to it; it needs no more of it.
        relations: 'titles',
      }),
      records.countMatching(query),
    ],
    { concurrency: 'unbounded' },
  )

  return { rows, total }
})
