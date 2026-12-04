import { Effect } from 'effect'
import { z } from 'zod'

import { cleanFilters } from '../crm/filters'
import {
  MAX_SUMMARY_FIELDS,
  MAX_SUMMARY_TOP,
  summarise,
  summaryProblem,
} from '../crm/openui/summary'
import { type Where, whereFilters, whereQuestions } from '../crm/openui/where'
import * as records from './records'
import { Invalid } from './runtime/errors'
import { crmConfig, getObject } from './spool'
import { Users } from './users'

/**
 * What a layout's `records` tool reads: a page of an object's records by
 * `where`, with how many match. And its `summary` tool: every record that
 * matches, counted and added up by a field.
 *
 * Each is a list like any other: `listRecords` checks role access and record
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

/**
 * `where` as the filters a list is read with. A field the object hasn't, or a
 * question a field can't be asked, is refused: dropped, the list would be
 * every record, and a page would show a total that isn't the one it names.
 */
const filtersFor = Effect.fn('layouts.filtersFor')(function* (
  objectKey: string,
  where: Where | undefined,
) {
  const obj = getObject(objectKey)
  const unknown = Object.keys(where ?? {}).find((key) => !Object.hasOwn(obj.fields, key))

  if (unknown !== undefined) {
    return yield* new Invalid({ message: `"${unknown}" is not a field of ${objectKey}` })
  }

  const filters = cleanFilters(crmConfig().objects, objectKey, whereFilters(obj, where))
  const kept = filters.flat()

  const dropped = whereQuestions(where).find(
    (question) => !kept.some((c) => c.field === question.field && c.op === question.op),
  )

  if (dropped !== undefined) {
    return yield* new Invalid({
      message: `"${dropped.field}" of ${objectKey} can't be asked "${dropped.op}" with that value`,
    })
  }

  return filters
})

export const layoutRecords = Effect.fn('layouts.records')(function* (
  input: LayoutRecordsInput,
  viewerId: string,
) {
  const filters = yield* filtersFor(input.objectKey, input.where)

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

/** The most records a summary counts. A page that needs more than this needs a report of its own. */
export const MAX_SUMMARY_ROWS = 10_000

const SUMMARY_PAGE = 500

export type LayoutSummaryInput = {
  readonly objectKey: string
  /** The field whose values are the groups. */
  readonly by?: string | undefined
  /** A number or currency field to add up. */
  readonly sum?: string | undefined
  readonly where?: Where | undefined
  /** How many of each group's records come with it, largest first. */
  readonly top?: number | undefined
  /** Fields of those records to bring, beside the title and the ones counted by. */
  readonly fields?: readonly string[] | undefined
}

const plain = z.union([z.string(), z.number()])

/** One value or a list of them, as the texts a select's options are known by. */
const plainValues = z.union([
  plain.transform((one) => [String(one)]),
  z.array(plain).transform((list) => list.map(String)),
])

/** The plain values `where` keeps of one field, when that is how it is asked. */
const namedValues = (where: Where | undefined, key: string | undefined): string[] | undefined =>
  key === undefined ? undefined : plainValues.safeParse(where?.[key]).data

/**
 * Every record of an object that `where` keeps, counted and added up by a
 * field: what a pipeline, a set of tiles or a table by person is drawn from.
 * Read a page at a time with only the fields it counts by, through
 * `listRecords`, so it sees what whoever asks may see and nothing else.
 * `capped` says the records were more than `MAX_SUMMARY_ROWS`: the numbers are
 * then of the newest so many, and the page should say so.
 */
export const layoutSummary = Effect.fn('layouts.summary')(function* (
  input: LayoutSummaryInput,
  viewerId: string,
) {
  const obj = getObject(input.objectKey)
  const problem = summaryProblem(obj, input.objectKey, input)

  if (problem !== null) {
    return yield* new Invalid({ message: problem })
  }

  const filters = yield* filtersFor(input.objectKey, input.where)
  const query = { objectKey: input.objectKey, filters, viewerId }
  const top = Math.max(0, Math.min(Math.trunc(input.top ?? 0), MAX_SUMMARY_TOP))
  const by = input.by === undefined ? undefined : obj.fields[input.by]

  // Only what is counted by, and what a group's own records are shown with.
  const fields = [
    ...new Set([
      ...(input.by === undefined ? [] : [input.by]),
      ...(input.sum === undefined ? [] : [input.sum]),
      ...(top > 0 ? [obj.titleField, ...(input.fields ?? []).slice(0, MAX_SUMMARY_FIELDS)] : []),
    ]),
  ].filter((key) => Object.hasOwn(obj.fields, key))

  const total = yield* records.countMatching(query)
  const rows: records.CrmRecord[] = []

  for (let offset = 0; offset < Math.min(total, MAX_SUMMARY_ROWS); offset += SUMMARY_PAGE) {
    const page = yield* records.listRecords({
      ...query,
      fields,
      limit: SUMMARY_PAGE,
      offset,
      // A related record's title names its group, and a row's own relations when rows are shown.
      relations: by?.type === 'relation' || top > 0 ? 'titles' : 'none',
      links: 1,
    })

    rows.push(...page)

    if (page.length < SUMMARY_PAGE) {
      break
    }
  }

  // Teammates by name, for a field that holds one: an id says nothing to a reader.
  const team = by?.type === 'user' ? yield* Users.use((users) => users.team) : []

  const summary = summarise(obj, rows, {
    by: input.by,
    sum: input.sum,
    top,
    only: namedValues(input.where, input.by),
    names: new Map(team.map((person) => [person.id, person.name])),
    relatedTitle: by?.type === 'relation' ? getObject(by.to).titleField : undefined,
  })

  return { ...summary, capped: total > MAX_SUMMARY_ROWS }
})
