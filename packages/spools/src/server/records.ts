import { Clock, Effect, Predicate as Is } from 'effect'
import { z } from 'zod'

import type { SpoolObject } from '../core/config-schema'
import { titleKey } from '../core/csv'
import {
  fieldInputSchema,
  isTextLike,
  type LinksChange,
  linksChangeSchema,
} from '../core/field-types'
import {
  ACTIVITY_KINDS,
  CONTACT_KINDS,
  cleanSort,
  type Condition,
  type Filters,
  fieldOf,
  resolveTarget,
  type Sort,
  SYSTEM_COLUMNS,
} from '../core/filters'
import { countKey, idsKey, inverseOf, LINKS_READ } from '../core/links'
import { fieldLabel } from '../core/naming'
import { reconcileDependents, touchesDependents } from '../core/options'
import { conditionsHold, isLocked, valueKey } from '../core/rules'
import { compileFilters, containsText } from './filter-query'
import { hiddenObjects, mustEdit, mustSee } from './object-access'
import {
  changeRefusal,
  clashOr,
  frozenLinks,
  frozenMessage,
  mustBeUnique,
  type Readable,
  rowOf,
  rulesNeedPrevious,
} from './record-rules'
import { SystemWork } from './runtime/access'
import { Invalid } from './runtime/errors'
import { asSystem } from './scopes'
import { touchHanging, touchRecord } from './signals'
import { spoolConfig, getObject, objectTable } from './spool'
import { holdAll, type Wanted } from './store/hold'
import {
  type SpoolRecord,
  type SpoolValue,
  type LinkSide,
  type LinkTable,
  linkSide,
  linkTables,
  objectTables,
} from './store/objects'
import {
  and,
  asc,
  desc,
  eq,
  not,
  type Order,
  oneOf,
  or,
  type Predicate,
  type Query,
  type Scalar,
} from './store/query'
import { Store } from './store/store'
import { Activity, RecordFolder } from './store/tables'

/**
 * Generic, config-driven record access. An object's table comes from the config
 * (store/objects.ts); values are validated on the way in by Zod schemas derived
 * from spool.config.json.
 *
 * Every function is an Effect on the `Store` service. Values that don't
 * satisfy the config fail with `Invalid`, whose message names each field.
 */

export type { SpoolRecord, SpoolValue } from './store/objects'

/** A value that is neither a list nor a related record. */
const scalarValue = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.date(),
  z.null(),
  z.undefined(),
])

/** Any value a row can hold, lists and related records included. */
const storedValue: z.ZodType<SpoolValue> = z.lazy(() =>
  z.union([scalarValue, z.array(storedValue), z.record(z.string(), storedValue)]),
)

const relatedValue = z.record(z.string(), storedValue)

/**
 * A stored value as text, the way `String` writes it, so titles, summaries and
 * comparisons read the same as they always have. A related record has no text
 * of its own and reads as nothing, rather than "[object Object]".
 */
export function valueText(value: SpoolValue): string {
  if (Array.isArray(value)) {
    // As `join` writes a list: an empty item is an empty string.
    return value
      .map((item) => (item === null || item === undefined ? '' : valueText(item)))
      .join(',')
  }

  const scalar = scalarValue.safeParse(value)
  return scalar.success ? String(scalar.data) : ''
}

/** The related record a row carries for a relation (the whole record, or its id and title), if `value` is one. */
export const relatedRecord = (value: SpoolValue) => relatedValue.safeParse(value).data

/** One field of the related record a row carries for a relation. */
export const relatedField = (value: SpoolValue, key: string): SpoolValue =>
  relatedRecord(value)?.[key]

const relationFields = (obj: SpoolObject) =>
  Object.entries(obj.fields)
    .filter(([, f]) => f.type === 'relation')
    .map(([k]) => k)

/**
 * How much of each related record comes back with a row:
 * - `full`: the whole related record (a single record's page, hooks, the assistant);
 * - `titles`: its id and title only, which is all a list, a board or an export shows;
 * - `none`: nothing, for work that only reads the row's own columns.
 */
export type Relations = 'full' | 'titles' | 'none'

function related(
  obj: SpoolObject,
  relations: Relations = 'full',
  only?: string[],
  /** Objects kept from whoever asks (object-access.ts): a relation to one brings back nothing but its id. */
  hidden: readonly string[] = [],
): Query<SpoolRecord>['include'] {
  if (relations === 'none') {
    return {}
  }

  const keys = relationFields(obj).filter((key) => {
    const field = obj.fields[key]
    return (
      (!only || only.includes(key)) && !(field?.type === 'relation' && hidden.includes(field.to))
    )
  })

  return Object.fromEntries(
    keys.map((key) => {
      const field = obj.fields[key]
      const title = field?.type === 'relation' ? getObject(field.to).titleField : 'id'
      return [key, relations === 'full' ? ('all' as const) : [title]]
    }),
  )
}

/** Field problems as one message, a line per field: what staff read. */
const issuesMessage = (issues: { path: PropertyKey[]; message: string }[]) =>
  issues.map((i) => `${i.path.map(String).join('.') || 'value'}: ${i.message}`).join('\n')

/** The schema submitted values are checked against: an entry for each of the object's fields. */
function inputSchema(obj: SpoolObject, partial: boolean) {
  const shape: Record<string, z.ZodType> = {}

  for (const [key, field] of Object.entries(obj.fields)) {
    const k =
      field.type === 'relation' ? `${key}Id` : field.type === 'relations' ? idsKey(key) : key

    const s = fieldInputSchema(field)
    shape[k] = partial ? s.optional() : s
  }

  return z.object(shape).strip()
}

/**
 * Values as they are submitted for a record (a form, an import, a hook, the
 * assistant), keyed by field and not yet checked: the object's schema decides
 * which of them are kept.
 */
export type RecordInput = z.input<ReturnType<typeof inputSchema>>

/** Submitted values once the object's schema has checked them. */
export type RecordValues = z.output<ReturnType<typeof inputSchema>>

/**
 * What is wrong with submitted values, field by field; empty when they satisfy
 * the config. For code that wants to fix values rather than refuse them (an
 * import that moves a value it can't use into the notes).
 */
export function inputIssues(
  objectKey: string,
  data: RecordInput,
  partial = false,
): { path: PropertyKey[]; message: string }[] {
  const result = inputSchema(getObject(objectKey), partial).safeParse(data)
  return result.success ? [] : result.error.issues
}

/** Validate submitted values against the object's fields. Unknown keys are dropped. */
export const parseInput = (
  objectKey: string,
  data: RecordInput,
  partial = false,
): Effect.Effect<RecordValues, Invalid> => {
  const result = inputSchema(getObject(objectKey), partial).safeParse(data)
  return result.success
    ? Effect.succeed(result.data)
    : Effect.fail(new Invalid({ message: issuesMessage(result.error.issues) }))
}

/** The column a scoped object's records hold their scope in, if the object is scoped. */
const scopeColumn = (objectKey: string): string[] => {
  const marker = spoolConfig().scopes ? objectTable(objectKey).scope : undefined
  return marker?.kind === 'own' ? [marker.column] : []
}

export type ListQuery = {
  objectKey: string
  q?: string
  /** One column or several: records equal on the first are ordered by the next. A relation sorts by its record's title. */
  sort?: Sort | Sort[]
  /** Exact matches. Keys are field keys; relations accept either `company` or `companyId`. */
  where?: Record<string, string | number | boolean | null>
  /** Conditions with operators, as lists build them (src/core/filters.ts). Applied as well as `where`. */
  filters?: Filters
  /** Who is asking: what "Me" means in a teammate filter. */
  viewerId?: string
  limit?: number
  offset?: number
  /** How much of each related record to bring back. Defaults to `full`. */
  relations?: Relations
  /** How many related records each `relations` field brings back for a row. Defaults to `LINKS_READ`. */
  links?: number
  /**
   * Bring back only these fields of each row (with its id and timestamps), for
   * views that show a few of them on many rows. A system column may be named
   * too. Unknown keys are ignored, and a `relations` field that isn't named
   * has none of its links read.
   */
  fields?: string[]
}

/** A `where` key as a filterable column, or why it can't be one. */
function whereColumn(obj: SpoolObject, key: string): { column: string } | { problem: string } {
  if (key === 'id' || key === 'createdBy') {
    return { column: key }
  }

  const base =
    key.endsWith('Id') &&
    Object.hasOwn(obj.fields, key.slice(0, -2)) &&
    obj.fields[key.slice(0, -2)]?.type === 'relation'
      ? key.slice(0, -2)
      : key

  const field = Object.hasOwn(obj.fields, base) ? obj.fields[base] : undefined

  if (!field) {
    return { problem: `Unknown field "${key}"` }
  }

  if (field.encrypted) {
    return { problem: `"${key}" is encrypted; use the text query instead` }
  }

  if (field.type === 'relations') {
    return {
      problem: `"${key}" holds many records; use filters instead (anyOf, allOf, noneOf)`,
    }
  }

  return { column: field.type === 'relation' ? `${base}Id` : base }
}

/** `where` with its keys turned into columns, or `Invalid` naming the first that can't be one. */
function whereColumns(
  obj: SpoolObject,
  where: ListQuery['where'],
): Effect.Effect<Record<string, Scalar>, Invalid> {
  const columns: Record<string, Scalar> = {}

  for (const [key, value] of Object.entries(where ?? {})) {
    const found = whereColumn(obj, key)

    if ('problem' in found) {
      return Effect.fail(new Invalid({ message: found.problem }))
    }

    columns[found.column] = value
  }

  return Effect.succeed(columns)
}

/**
 * Whether a condition looks into an object kept from whoever asks
 * (object-access.ts): a field of a related record of it (`source.path`), the
 * records of it that point here (`~ledger.job`), or a relation or relations
 * field that holds its records. Such a condition would say whether a record
 * kept from them exists, or what it holds.
 */
export function reachesHidden(
  objectKey: string,
  condition: Condition,
  hidden: readonly string[],
): boolean {
  const target = resolveTarget(spoolConfig().objects, objectKey, condition.field)

  if (!target) {
    return false
  }

  if (hidden.includes(target.objectKey)) {
    return true
  }

  // "Has …" conditions look at the other object's records, through their own fields.
  if ((condition.where ?? []).some((inner) => reachesHidden(target.objectKey, inner, hidden))) {
    return true
  }

  const field = target.kind === 'field' ? target.field : undefined
  return (field?.type === 'relation' || field?.type === 'relations') && hidden.includes(field.to)
}

/**
 * Filters without the conditions that look into an object kept from whoever
 * asks: for them there is no such condition, as there is no such object.
 * Taking one out of a group widens that group, over records they may read.
 */
const withoutHidden = (
  objectKey: string,
  filters: Filters | undefined,
  hidden: readonly string[],
): Filters | undefined =>
  filters && hidden.length > 0
    ? filters.map((group) =>
        group.filter((condition) => !reachesHidden(objectKey, condition, hidden)),
      )
    : filters

/** A query's conditions and text search, as one condition. Shared by listing and counting. */
function matches(
  objectKey: string,
  { q, filters, viewerId }: Pick<ListQuery, 'q' | 'filters' | 'viewerId'>,
  hidden: readonly string[] = [],
): Predicate | undefined {
  const obj = getObject(objectKey)

  const parts = [
    compileFilters(objectKey, withoutHidden(objectKey, filters, hidden), { userId: viewerId }),
    matchingText(obj, searchableFields(obj), q),
  ].filter((p): p is Predicate => p !== undefined)

  return parts.length > 1 ? and(...parts) : parts[0]
}

/** The fields free-text search reads. The config only lets text-like fields whose encryption allows matching be searchable. */
export const searchableFields = (obj: SpoolObject) =>
  Object.entries(obj.fields)
    .filter(([, f]) => f.searchable)
    .map(([k]) => k)

export const MAX_SEARCH_WORDS = 8

/** Keep a phone number together even when it contains spaces. */
export function searchWords(q: string) {
  const search = q.trim()

  if (!search) {
    return []
  }

  return /^[\d\s().+-]+$/.test(search) ? [search] : search.split(/\s+/)
}

/**
 * Rows where, for every word typed, some one of `fields` contains it, whatever
 * its case: "smith easton" finds the Smith in Easton. Undefined when nothing
 * was typed, or there is nothing to search.
 */
export function matchingText(
  obj: SpoolObject,
  fields: string[],
  q: string | undefined,
): Predicate | undefined {
  const search = q?.trim()

  if (!search || fields.length === 0) {
    return undefined
  }

  const words = searchWords(search).slice(0, MAX_SEARCH_WORDS)
  return and(...words.map((word) => or(...fields.map((f) => containsText(f, obj.fields[f], word)))))
}

export const listRecords = Effect.fn('records.listRecords')(function* ({
  objectKey,
  q,
  sort,
  where,
  filters,
  viewerId,
  limit = 50,
  offset = 0,
  relations = 'full',
  links,
  fields,
}: ListQuery) {
  yield* mustSee(objectKey)
  const obj = getObject(objectKey)
  const columns = yield* whereColumns(obj, where)
  const hidden = yield* hiddenObjects

  const order = cleanSort(spoolConfig().objects, objectKey, sort).map(({ field, dir }): Order => {
    const def = fieldOf(obj, field)

    // A relation to records kept from whoever asks sorts by their ids, which say nothing: by their
    // titles the order would spell them out.
    if (def?.type === 'relation' && hidden.includes(def.to)) {
      return { by: `${field}Id`, dir, nulls: 'last' }
    }

    // Empty values go last whichever way the column is sorted. A relation sorts by its record's title.
    return {
      by: def?.type === 'relation' ? [field, getObject(def.to).titleField] : field,
      dir,
      nulls: 'last',
    }
  })

  if (order.length === 0) {
    order.push(desc('createdAt'))
  }

  const wanted = fields?.filter((f) => Object.hasOwn(obj.fields, f))

  // A relations field has no column: its records are read from its links, below.
  const own = wanted?.flatMap((f) => {
    const type = obj.fields[f]?.type
    return type === 'relations' ? [] : [type === 'relation' ? `${f}Id` : f]
  })

  const system = fields?.filter((f) => Object.hasOwn(SYSTEM_COLUMNS, f)) ?? []
  const store = yield* Store

  const rows = yield* store.find(objectTable(objectKey), {
    where: columns,
    filter: matches(objectKey, { q, filters, viewerId }, hidden),
    // Without a list of fields, every column comes back. A scoped object's records always say
    // their scope: the page shows a record's edit controls by it (`writeReach`).
    select: own && [
      ...new Set(['id', 'createdAt', 'updatedAt', ...scopeColumn(objectKey), ...system, ...own]),
    ],
    include: related(obj, relations, wanted, hidden),
    // The id settles ties, so paging never shows a record twice or skips one.
    order: [...order, asc('id')],
    limit: Math.min(limit, 500),
    offset,
  })

  const found =
    relations === 'none' ? rows : yield* withLinks(objectKey, rows, { only: wanted, links })

  return found
})

/** How many records match a query (ignores paging). */
export const countMatching = Effect.fn('records.countMatching')(function* (
  query: Pick<ListQuery, 'objectKey' | 'q' | 'where' | 'filters' | 'viewerId'>,
) {
  yield* mustSee(query.objectKey)
  const where = yield* whereColumns(getObject(query.objectKey), query.where)
  const store = yield* Store
  return yield* store.count(objectTable(query.objectKey), {
    where,
    filter: matches(query.objectKey, query, yield* hiddenObjects),
  })
})

export type RelatedGroup = { objectKey: string; field: string; rows: SpoolRecord[] }

/**
 * Records in other objects that point at this record through a relation field,
 * or hold it in a relations field that has no inverse here.
 */
export const relatedRecords = Effect.fn('records.relatedRecords')(function* (
  objectKey: string,
  id: string,
  limit = 25,
) {
  yield* mustSee(objectKey)
  const hidden = yield* hiddenObjects
  const pointers: { objectKey: string; field: string; many: boolean }[] = []

  for (const [otherKey, other] of Object.entries(spoolConfig().objects)) {
    // Records of an object kept from whoever asks are not listed, nor counted.
    if (hidden.includes(otherKey)) {
      continue
    }

    for (const [field, def] of Object.entries(other.fields)) {
      if (def.type === 'relation' && def.to === objectKey) {
        pointers.push({ objectKey: otherKey, field, many: false })
      }

      // A relations field that holds this record, unless this object shows the same links itself (an inverse).
      if (
        def.type === 'relations' &&
        def.to === objectKey &&
        def.inverse === undefined &&
        inverseOf(spoolConfig().objects, otherKey, field) === undefined
      ) {
        pointers.push({ objectKey: otherKey, field, many: true })
      }
    }
  }

  return yield* Effect.forEach(
    pointers,
    ({ many, ...p }) =>
      Effect.map(
        listRecords({
          objectKey: p.objectKey,
          ...(many
            ? { filters: [[{ field: p.field, op: 'anyOf', value: [id] }]] }
            : { where: { [`${p.field}Id`]: id } }),
          limit,
          relations: 'titles',
        }),
        (rows): RelatedGroup => ({ ...p, rows }),
      ),
    { concurrency: 'unbounded' },
  )
})

/**
 * The titles of many records of one object, by id, in one query per 500 ids.
 * Ids that match nothing are simply absent from the result.
 */
export const recordTitlesOf = Effect.fn('records.recordTitlesOf')(function* (
  objectKey: string,
  ids: string[],
) {
  const obj = getObject(objectKey)
  const store = yield* Store
  const titles = new Map<string, string>()

  // A record kept from whoever asks has no title for them: never one that leaks through a relation.
  if ((yield* hiddenObjects).includes(objectKey)) {
    return titles
  }

  const unique = [...new Set(ids)]
  const chunks: string[][] = []

  for (let at = 0; at < unique.length; at += 500) {
    chunks.push(unique.slice(at, at + 500))
  }

  yield* Effect.forEach(
    chunks,
    (chunk) =>
      Effect.map(
        store.find(objectTable(objectKey), {
          filter: oneOf('id', chunk),
          select: ['id', obj.titleField],
        }),
        (rows) => {
          for (const r of rows) {
            titles.set(r.id, valueText(r[obj.titleField] ?? 'Untitled'))
          }
        },
      ),
    { concurrency: 'unbounded', discard: true },
  )

  return titles
})

export const getRecord = Effect.fn('records.getRecord')(function* (objectKey: string, id: string) {
  yield* mustSee(objectKey)
  const store = yield* Store

  const record = yield* store.first(objectTable(objectKey), {
    where: { id },
    include: related(getObject(objectKey), 'full', undefined, yield* hiddenObjects),
  })

  return record ? yield* withItsLinks(objectKey, record) : null
})

// ── Many-to-many relations ──────────────────────────────────────────────────
//
// A `relations` field has no column: what it holds are rows of its links table
// (store/objects.ts), read and written here through the store like any other
// table, with ordinary conditions. Nothing else reaches a links table.

type LinkField = { key: string; label: string; side: LinkSide }

/** An object's relations fields, each with the links it reads and writes. */
function linkFields(objectKey: string, only?: readonly string[]): LinkField[] {
  const obj = getObject(objectKey)

  return Object.entries(obj.fields).flatMap(([key, field]) => {
    const side =
      field.type === 'relations' && (!only || only.includes(key))
        ? linkSide(spoolConfig(), objectKey, key)
        : undefined

    return side ? [{ key, label: fieldLabel(key, field), side }] : []
  })
}

const chunked = <T>(items: readonly T[], size = 500): T[][] => {
  const chunks: T[][] = []

  for (let at = 0; at < items.length; at += size) {
    chunks.push(items.slice(at, at + size))
  }

  return chunks
}

/** Titles in the order people read them, whatever their case; the id settles ties. */
const byTitle = (a: TitleOption, b: TitleOption) => {
  const [x, y] = [a.title.toLowerCase(), b.title.toLowerCase()]
  return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Rows with what their relations fields hold: under `<field>` the related
 * records (id and title, in title order), under `<field>Ids` their ids, and
 * under `<field>Count` how many there are. A row brings back at most `links`
 * of them (the ones linked first), so a tag on ten thousand contacts costs a
 * list no more than a tag on a hundred: the count says when there are more.
 *
 * Two reads of a field's links for every 500 rows, however many each row
 * holds: how many links each row has, then the first `links` of each row's
 * (`perGroup`). After them come the titles of the records they lead to, from
 * the related object's own table, 500 to a read.
 */
const withLinks = Effect.fn('records.withLinks')(function* (
  objectKey: string,
  rows: SpoolRecord[],
  options: { only?: readonly string[] | undefined; links?: number | undefined } = {},
) {
  const hidden = yield* hiddenObjects
  // Links to records kept from whoever asks are not read: the field is left off each row.
  const fields = linkFields(objectKey, options.only).filter(({ side }) => !hidden.includes(side.to))

  if (rows.length === 0 || fields.length === 0) {
    return rows
  }

  const limit = Math.max(1, options.links ?? LINKS_READ)
  const store = yield* Store
  const ids = rows.map((row) => row.id)

  yield* Effect.forEach(
    fields,
    ({ key, side }) =>
      Effect.gen(function* () {
        const { table } = side.link
        const counts = new Map<string, number>()
        const held = new Map<string, string[]>()

        for (const chunk of chunked(ids)) {
          const found = yield* store.countValues(table, side.near, {
            filter: oneOf(side.near, chunk),
            atLeast: 1,
          })

          for (const { value, count } of found) {
            counts.set(value, count)
          }

          const linked = chunk.filter((id) => counts.has(id))

          if (linked.length === 0) {
            continue
          }

          // The first of each row's links, whether a row has three or thirty thousand.
          const first = yield* store.find(table, {
            filter: oneOf(side.near, linked),
            order: [asc('createdAt'), asc('id')],
            perGroup: { by: side.near, limit },
          })

          for (const link of first) {
            const sofar = held.get(link[side.near])

            if (sofar) {
              sofar.push(link[side.far])
            } else {
              held.set(link[side.near], [link[side.far]])
            }
          }
        }

        const titles = yield* recordTitlesOf(side.to, [...held.values()].flat())
        const titleField = getObject(side.to).titleField

        for (const row of rows) {
          const shown = (held.get(row.id) ?? [])
            .flatMap((id): TitleOption[] => {
              const title = titles.get(id)
              return title === undefined ? [] : [{ id, title }]
            })
            .toSorted(byTitle)

          row[key] = shown.map(({ id, title }) => ({ id, [titleField]: title }))
          row[idsKey(key)] = shown.map(({ id }) => id)
          row[countKey(key)] = counts.get(row.id) ?? 0
        }
      }),
    { discard: true },
  )

  return rows
})

/** One row with what its relations fields hold (`withLinks`). */
const withItsLinks = (objectKey: string, record: SpoolRecord) =>
  Effect.as(withLinks(objectKey, [record]), record)

/**
 * Which of these records a record holds in one of its relations fields. A read
 * brings back the first of its links only (`LINKS_READ`), so a picker over a
 * record that holds more asks here about the ones it lists.
 */
export const linkedAmong = Effect.fn('records.linkedAmong')(function* (
  objectKey: string,
  id: string,
  fieldKey: string,
  ids: readonly string[],
) {
  yield* mustSee(objectKey)
  const [field] = linkFields(objectKey, [fieldKey])

  if (!field || ids.length === 0) {
    return []
  }

  const { side } = field
  const store = yield* Store

  const found = yield* store.find(side.link.table, {
    filter: and(eq(side.near, id), oneOf(side.far, ids)),
  })

  return found.map((link) => link[side.far])
})

/** What a write did to one relations field: the records it linked and the ones it let go. */
export type LinksChanged = { field: string; added: TitleOption[]; removed: TitleOption[] }

/** The changes to relations fields among checked values, and the values that are columns. */
function splitLinks(objectKey: string, input: RecordValues) {
  const values: RecordValues = { ...input }
  const changes: { field: LinkField; change: LinksChange }[] = []

  for (const field of linkFields(objectKey)) {
    const change = linksChangeSchema.safeParse(values[idsKey(field.key)]).data
    delete values[idsKey(field.key)]

    if (change) {
      changes.push({ field, change })
    }
  }

  return { values, changes }
}

/**
 * Change the records one relations field of a record holds. Only the links
 * that differ are written: rows are added for records newly held and removed
 * for ones let go. Call it in a transaction, with the record and the records
 * the change names held (`holdRecord`, given the same values): two changes
 * that link the same pair then happen one after the other, and the second
 * finds the link already there. The links table holds each pair once, and on
 * Postgres a statement that breaks that rule ends its whole transaction, so the
 * duplicate is kept from being written, not caught afterwards.
 *
 * A record is never linked to itself: a person is not their own mentor.
 *
 * A set that replaces lets go of records the change doesn't name, which are
 * not held. Their links are, by `holdLinks`, before any field is written
 * (`changeRecord`), once `replaceable` has said the set is small enough.
 */
const writeLinks = Effect.fn('records.writeLinks')(function* (
  objectKey: string,
  id: string,
  { key, label, side }: LinkField,
  change: LinksChange,
  /** Why this field's links may not change (record-rules.ts `frozenLinks`), when they may not. */
  frozen?: string,
) {
  const store = yield* Store
  const { table } = side.link
  const name = idsKey(key)
  const mine = eq(side.near, id)
  let add: string[]
  let remove: string[]

  // Only a relation to the record's own object can name the record itself.
  if (side.to === objectKey && ('set' in change ? change.set : change.add).includes(id)) {
    return yield* new Invalid({
      message: `${name}: a ${getObject(objectKey).label.toLowerCase()} can't be linked to itself under ${label}. Take its own id (${id}) out of the list.`,
    })
  }

  if ('set' in change) {
    const held = (yield* store.find(table, { filter: mine })).map((link) => link[side.far])
    const [has, wants] = [new Set(held), new Set(change.set)]
    add = change.set.filter((other) => !has.has(other))
    remove = held.filter((other) => !wants.has(other))
  } else {
    const leaving = new Set(change.remove)
    const wanted = change.add.filter((other) => !leaving.has(other))
    const named = [...new Set([...wanted, ...change.remove])]

    const held = new Set(
      named.length === 0
        ? []
        : (yield* store.find(table, { filter: and(mine, oneOf(side.far, named)) })).map(
            (link) => link[side.far],
          ),
    )

    add = wanted.filter((other) => !held.has(other))
    remove = change.remove.filter((other) => held.has(other))
  }

  if (frozen !== undefined && add.length + remove.length > 0) {
    return yield* new Invalid({ message: frozen })
  }

  // Looked up in the related object's own table: an id that names none of its records is refused here.
  const titles = yield* recordTitlesOf(side.to, [...add, ...remove])
  const unknown = add.filter((other) => !titles.has(other))

  if (unknown.length > 0) {
    return yield* new Invalid({
      message: `${name}: no ${getObject(side.to).label.toLowerCase()} with id ${unknown.slice(0, 3).join(', ')}${unknown.length > 3 ? ` (and ${unknown.length - 3} more)` : ''}`,
    })
  }

  if (remove.length > 0) {
    yield* store.remove(table, { filter: and(mine, oneOf(side.far, remove)) })
  }

  for (const other of add) {
    yield* store.insert(
      table,
      side.near === 'sourceId'
        ? { sourceId: id, targetId: other }
        : { sourceId: other, targetId: id },
    )
  }

  const titled = (others: string[]) =>
    others
      .map((other): TitleOption => ({ id: other, title: titles.get(other) ?? '' }))
      .toSorted(byTitle)

  const changed: LinksChanged = { field: key, added: titled(add), removed: titled(remove) }
  return changed
})

/**
 * Refuses a set that replaces what a relations field holds when the record
 * holds more than a read brings back: whoever sent it can't have seen what
 * they would be removing. Otherwise, says how many it holds.
 */
const replaceable = Effect.fn('records.replaceable')(function* (
  id: string,
  { key, label, side }: LinkField,
) {
  const store = yield* Store
  const count = yield* store.count(side.link.table, { filter: eq(side.near, id) })

  if (count > LINKS_READ) {
    return yield* new Invalid({
      message: `${idsKey(key)}: ${label} holds ${count} records here, more than one write can replace. Send { "add": [...], "remove": [...] } to change some of them.`,
    })
  }

  return count
})

/** Rows of a links table, by a condition on it. */
type LinkRows = { table: LinkTable; rows: Predicate }

/**
 * Holds rows of links tables until the transaction this is called in ends,
 * always in the one order (`inHoldOrder` in store/hold.ts): after every record,
 * table by table in the order of the tables' names, and within a table by id,
 * everything wanted of one table in one statement (`lock`). It is for links
 * whose other end is not held: the ones a set that replaces lets go of, and all
 * of a record that is being deleted. Two changes that meet over several such
 * links (a pair joined by two fields, emptied from both sides; two records that
 * hold each other, deleted together) then take them the same way round,
 * whichever field or record each started from.
 *
 * Call it with the records held (`holdRecords`), and before the first link is
 * written.
 */
const holdLinks = Effect.fn('records.holdLinks')(function* (wanted: readonly LinkRows[]) {
  const store = yield* Store

  yield* holdAll(
    store.lock,
    wanted.map(({ table, rows }) => ({ links: table, rows })),
  )
})

/** Every link to or from a record: its rows of each links table it has an end in. */
const linksOf = (objectKey: string, id: string): LinkRows[] =>
  linkTables(spoolConfig()).flatMap((link): LinkRows[] => {
    const ends = [
      ...(link.source.objectKey === objectKey ? [eq('sourceId', id)] : []),
      ...(link.target.objectKey === objectKey ? [eq('targetId', id)] : []),
    ]

    return ends.length > 0 ? [{ table: link.table, rows: or(...ends) }] : []
  })

/**
 * Remove every link to or from a record, on each links table it has an end in.
 * Call it with the record held (`deleteRecord`). The records at the other ends
 * are not held, so the links are (`holdLinks`), all of them before the first is
 * removed.
 */
const removeLinks = Effect.fn('records.removeLinks')(function* (objectKey: string, id: string) {
  const store = yield* Store
  const mine = linksOf(objectKey, id)
  yield* holdLinks(mine)

  for (const { table, rows } of mine) {
    yield* store.remove(table, { filter: rows })
  }
})

/** Apply `dependsOn` rules to parsed input, turning a mismatch into `Invalid`. */
function withDependents(
  obj: SpoolObject,
  input: RecordValues,
  previous?: SpoolRecord,
  readable: Readable = null,
): Effect.Effect<RecordValues, Invalid> {
  // Values are only compared and copied there, so a stored record and checked input mix.
  const { values, issues } = reconcileDependents<unknown>(obj.fields, input, previous)

  // Whoever can't read a field is not told what it holds, nor its name.
  const worded = issues.map((issue) => {
    const field = obj.fields[issue.field]
    const control = field?.type === 'select' ? field.dependsOn : undefined
    const hidden = readable !== null && control !== undefined && !readable.has(control)

    return {
      path: [issue.field],
      message: hidden
        ? `That ${fieldLabel(issue.field, field).toLowerCase()} can't be set here`
        : issue.message,
    }
  })

  return issues.length > 0
    ? Effect.fail(new Invalid({ message: issuesMessage(worded) }))
    : Effect.succeed(values)
}

/** Create a record. */
export const createRecord = Effect.fn('records.createRecord')(function* (
  objectKey: string,
  data: RecordInput,
  actorId: string,
  /**
   * The id it is made with, for a record that others written with it point at
   * before it exists (`service.writeTogether`). Without one the store makes it.
   */
  id?: string,
) {
  // A teammate's role access (object-access.ts).
  yield* mustEdit(objectKey)
  return yield* createChecked(objectKey, data, actorId, id)
})

const createChecked = Effect.fn('records.createChecked')(function* (
  objectKey: string,
  data: RecordInput,
  actorId: string,
  id?: string,
) {
  const obj = getObject(objectKey)
  const input = yield* parseInput(objectKey, data)

  // Apply config defaults for fields the caller left empty. Selects that depend on
  // another field are settled afterwards, once that field has its value.
  for (const [key, field] of Object.entries(obj.fields)) {
    if (field.type === 'select' && field.dependsOn) {
      continue
    }

    if (
      'default' in field &&
      field.default !== undefined &&
      (input[key] === null || input[key] === undefined)
    ) {
      input[key] = field.default
    }
  }

  const { values: columns, changes } = splitLinks(objectKey, input)
  const values = yield* withDependents(obj, columns, undefined, null)
  const store = yield* Store

  // The object's uniqueness rules (src/core/rules.ts), said first in staff's words. Two writes that
  // race past this are told apart by the database's unique index, and said the same way.
  yield* mustBeUnique(objectKey, rowOf(values))

  const row = { ...values, createdBy: actorId }

  // Made with the id it was promised under (`service.writeTogether`); otherwise the store makes one.
  const insert = store
    .insert(objectTable(objectKey), id === undefined ? row : { ...row, id })
    .pipe(Effect.catchTag('DatabaseError', clashOr(objectKey, Effect.succeed(rowOf(values)))))

  const linked = changes.filter(({ change }) => !('set' in change) || change.set.length > 0)
  const parentKey = obj.parentLock ? valueKey(obj, obj.parentLock.on) : null

  // Held by its parent's state (`parentLock`): asked with the parent held, in the insert's transaction.
  if (parentKey !== null && linked.length === 0) {
    const made = yield* store.transaction(
      Effect.andThen(mustParentAllow(objectKey, [values[parentKey]], 'add'), insert),
    )

    yield* touchRecord(objectKey, made.id, made)
    return yield* withItsLinks(objectKey, made)
  }

  if (linked.length === 0) {
    const made = yield* insert
    // Pages showing it, its object or what `signals.also` names hear of it once it is kept.
    yield* touchRecord(objectKey, made.id, made)
    return yield* withItsLinks(objectKey, made)
  }

  // The record and its links: all of it is kept, or none.
  const record = yield* store.transaction(
    Effect.gen(function* () {
      // The records it points at (with record scopes) and will be linked to are held first, in
      // the order every change holds them. Linked one by one in the order they were given, this
      // would wait for a change that holds the same records the other way round, and that
      // change for this.
      yield* holdRecords(namedBy(objectKey, input))

      if (parentKey !== null) {
        yield* mustParentAllow(objectKey, [values[parentKey]], 'add')
      }

      const made = yield* insert

      for (const { field, change } of linked) {
        yield* writeLinks(objectKey, made.id, field, change)
      }

      yield* touchRecord(objectKey, made.id, made)
      return made
    }),
  )

  return yield* withItsLinks(objectKey, record)
})

/**
 * Change a record, and say what became of its relations fields: `links` has an
 * entry for each one the change named, with the records it linked and let go
 * (for the timeline). Null when there is no such record.
 */
export const changeRecord = Effect.fn('records.changeRecord')(function* (
  objectKey: string,
  id: string,
  data: RecordInput,
  heldTimestamp?: Date,
) {
  yield* mustEdit(objectKey)
  return yield* changeChecked(objectKey, id, data, heldTimestamp)
})

const changeChecked = Effect.fn('records.changeChecked')(function* (
  objectKey: string,
  id: string,
  data: RecordInput,
  heldTimestamp?: Date,
) {
  const obj = getObject(objectKey)
  const table = objectTable(objectKey)
  const store = yield* Store
  const parsed = splitLinks(objectKey, yield* parseInput(objectKey, data, true))
  let input = parsed.values
  const replaced = parsed.changes.filter(({ change }) => 'set' in change)

  const ruled = rulesNeedPrevious(obj)
  // A record whose relations tell other pages of its changes (`signals.also`) is read first, so the
  // record a relation pointed at before the change hears of it too.
  const signalled = (obj.signals?.also ?? []).length > 0

  const change = Effect.gen(function* () {
    // Refused before anything is held or written.
    for (const { field } of replaced) {
      yield* replaceable(id, field)
    }

    const dependents = touchesDependents(obj.fields, Object.keys(input))
    const reads = ruled || dependents || signalled
    const previous = reads ? yield* store.first(table, { where: { id } }) : null

    if (reads && !previous) {
      return null
    }

    const readable: Readable = null

    if (previous && dependents) {
      input = yield* withDependents(obj, input, previous, readable)
    }

    // Held by its parent's state (`parentLock`): the parent it is on, and one it is moved to, asked held.
    if (previous && obj.parentLock) {
      const key = valueKey(obj, obj.parentLock.on)
      yield* mustParentAllow(objectKey, [previous[key], input[key]], 'change')
    }

    // The object's record rules (src/core/rules.ts): what may change, and what must stay unique.
    if (previous && ruled) {
      const refused = changeRefusal(objectKey, previous, input, readable)

      if (refused) {
        return yield* refused
      }

      yield* mustBeUnique(objectKey, { ...previous, ...rowOf(input) }, id)
    }

    const written = rowOf(input)

    const now = Effect.map(
      store.first(table, { where: { id } }),
      (row) => row && { ...row, ...written },
    )

    // A change to its links is a change to the record: `updatedAt` moves either way.
    // Two writes under the service lock can share a millisecond, even across hosts.
    const changes = heldTimestamp
      ? {
          ...input,
          updatedAt: new Date(
            Math.max(heldTimestamp.getTime() + 1, yield* Clock.currentTimeMillis),
          ),
        }
      : input

    const updated = yield* store
      .update(table, { where: { id } }, changes)
      .pipe(Effect.catchTag('DatabaseError', clashOr(objectKey, now, id)))

    if (updated === 0) {
      return null
    }

    // The links a set that replaces may let go of are held before any field is written, all
    // fields' together and in one order: field by field, a change from the other side of two
    // of them would take them the other way round.
    yield* holdLinks(
      replaced.map(({ field }) => ({
        table: field.side.link.table,
        rows: eq(field.side.near, id),
      })),
    )

    const links: LinksChanged[] = []
    const frozen = ruled ? frozenLinks(objectKey, previous) : new Set<string>()

    for (const { field, change: wanted } of parsed.changes) {
      const refusal = frozen.has(field.key) ? frozenMessage(objectKey, field.key) : undefined
      links.push(yield* writeLinks(objectKey, id, field, wanted, refusal))
    }

    const [record] = yield* withLinks(
      objectKey,
      yield* store.find(table, { where: { id }, limit: 1 }),
    )

    yield* touchRecord(objectKey, id, previous, record)
    return record ? { record, links } : null
  })

  // The columns and the links: all of the change is kept, or none. A record held by its parent's
  // state is changed inside the transaction that holds the parent.
  return yield* parsed.changes.length > 0 || obj.parentLock ? store.transaction(change) : change
})

/**
 * The row a write would leave, for saying which uniqueness rule a write the
 * database refused broke (`clashOr` in record-rules.ts): the values checked
 * against the object, over the record as it is now when it is a change. Null
 * when the values don't check, or the record is gone.
 */
export const rowAfter = Effect.fn('records.rowAfter')(function* (
  objectKey: string,
  data: RecordInput,
  id?: string,
) {
  const parsed = yield* Effect.option(parseInput(objectKey, data, id !== undefined))

  if (parsed._tag === 'None') {
    return null
  }

  const written = rowOf(splitLinks(objectKey, parsed.value).values)

  if (id === undefined) {
    return written
  }

  const store = yield* Store
  const now = yield* store.first(objectTable(objectKey), { where: { id } })
  return now && { ...now, ...written }
})

export const updateRecord = Effect.fn('records.updateRecord')(function* (
  objectKey: string,
  id: string,
  data: RecordInput,
) {
  return (yield* changeRecord(objectKey, id, data))?.record ?? null
})

/**
 * The records the values about to be written name, each with the table it is
 * in: the ones at the other end of each link a relations field adds or removes
 * and, in a Spool with record scopes, the scoped records its relation fields
 * point at, which the guard holds while it checks them (store/scope.ts).
 */
function namedBy(objectKey: string, data: RecordInput): Wanted[] {
  const obj = getObject(objectKey)
  const named: Wanted[] = []

  for (const { key, side } of linkFields(objectKey)) {
    const field = obj.fields[key]
    const sent = data[idsKey(key)]

    // What can't be read is refused when the change is checked (`changeRecord`); nothing is held for it.
    const change =
      field && sent !== undefined
        ? linksChangeSchema.safeParse(fieldInputSchema(field).safeParse(sent).data).data
        : undefined

    if (change) {
      const table = objectTable(side.to)

      for (const id of 'set' in change ? change.set : [...change.add, ...change.remove]) {
        named.push({ table, id })
      }
    }
  }

  if (spoolConfig().scopes) {
    for (const [key, field] of Object.entries(obj.fields)) {
      const id =
        field.type === 'relation' ? z.string().min(1).safeParse(data[`${key}Id`]).data : undefined

      if (field.type === 'relation' && id !== undefined && scopeColumn(field.to).length > 0) {
        named.push({ table: objectTable(field.to), id })
      }
    }
  }

  return named
}

/**
 * Holds records until the transaction this is called in ends, always in the
 * one order everything holds rows in (`inHoldOrder` in store/hold.ts): object
 * by object in the order of their tables' names, and within a table by id.
 * Everything that writes links (creating, changing and deleting a record)
 * holds what it needs through here before it writes, and the scope guard holds
 * what it checks in the same order, so no two of them can each hold a record
 * the other is waiting for.
 */
const holdRecords = Effect.fn('records.holdRecords')(function* (wanted: readonly Wanted[]) {
  const store = yield* Store
  yield* holdAll(store.lock, wanted)
})

/**
 * Holds a record until the transaction this is called in ends, and says whether
 * it exists. Two changes to one record then happen one after the other.
 *
 * Given the values about to be written (`data`), it also holds every record
 * they name (`namedBy`): the one at the other end of each link and, with record
 * scopes, the scoped records its relations point at. All of them are taken in
 * one order, whichever record the change is to (`holdRecords`). A tag added to
 * a person and that person added to the tag, at the same moment, then wait for
 * each other in turn. Held any other way (each change its own record first)
 * they would each wait for the other for ever, and the database would end one.
 * What the scope guard takes afterwards is held already.
 */
export const holdRecord = Effect.fn('records.holdRecord')(function* (
  objectKey: string,
  id: string,
  data: RecordInput = {},
) {
  const store = yield* Store
  const own = objectTable(objectKey)
  yield* holdRecords([{ table: own, id }, ...namedBy(objectKey, data)])

  // Held already, if it is there: this only asks whether it is.
  return (yield* store.lock(own, { where: { id } })) > 0
})

/** One write of several made together (`service.writeTogether`), for saying what it will hold. */
export type HeldWrite =
  | { readonly create: string; readonly values: RecordInput }
  | { readonly change: string; readonly id: string; readonly values: RecordInput }
  | { readonly delete: string; readonly id: string }

/**
 * The rows a write holds while it is made, as far as its values say them: the
 * record itself (a change, a delete), the records its values name (`namedBy`),
 * the links a set that replaces may let go of, and every link of a record that
 * is deleted. Each write holds these itself, in the one order (`holdRecord`,
 * `holdLinks`). Several writes in one transaction would each hold in that order
 * and still take them out of it between them (the first's links before the
 * second's records), so whoever makes several together holds all of theirs
 * first, in one go (`holdRows`): what each write then holds is held already.
 *
 * Not said here, because only a read finds them: the parent a `parentLock`
 * asks, and the records a locked parent's delete takes with it. Those are held
 * when their write reaches them, as they are for a write on its own.
 */
export function heldBy(write: HeldWrite): Wanted[] {
  if ('delete' in write) {
    return [
      { table: objectTable(write.delete), id: write.id },
      ...linksOf(write.delete, write.id).map(({ table, rows }) => ({ links: table, rows })),
    ]
  }

  if ('create' in write) {
    return namedBy(write.create, write.values)
  }

  const obj = getObject(write.change)

  // As `changeChecked` finds them: a field sent a list that replaces what it holds.
  const replaced = linkFields(write.change).flatMap(({ key, side }): Wanted[] => {
    const field = obj.fields[key]
    const sent = write.values[idsKey(key)]

    const change =
      field && sent !== undefined
        ? linksChangeSchema.safeParse(fieldInputSchema(field).safeParse(sent).data).data
        : undefined

    return change && 'set' in change
      ? [{ links: side.link.table, rows: eq(side.near, write.id) }]
      : []
  })

  return [
    { table: objectTable(write.change), id: write.id },
    ...namedBy(write.change, write.values),
    ...replaced,
  ]
}

/**
 * Holds rows until the transaction this is called in ends, in the one order
 * everything holds rows in (`inHoldOrder` in store/hold.ts): for several writes
 * made together, given what each will hold (`heldBy`).
 */
export const holdRows = Effect.fn('records.holdRows')(function* (wanted: readonly Wanted[]) {
  const store = yield* Store
  yield* holdAll(store.lock, wanted)
})

/**
 * Refuses adding, changing or deleting a record of an object with a
 * `parentLock` when a parent it points at (or is being moved to or from)
 * meets the lock's `when`. Each parent is held first, so a change to the
 * parent (which holds it) and this happen one after the other: a closeout
 * submitted while one of its answers is being edited either sees the edit
 * done, or the edit sees it submitted. Call it inside the write's transaction.
 * The parent is the server's to read: whoever writes is told no more of it
 * than the lock's own words.
 */
export const mustParentAllow = Effect.fn('records.mustParentAllow')(function* (
  objectKey: string,
  parents: readonly unknown[],
  what: 'add' | 'change' | 'delete',
) {
  const obj = getObject(objectKey)
  const rule = obj.parentLock
  const on = rule ? obj.fields[rule.on] : undefined

  if (!rule || on?.type !== 'relation') {
    return undefined
  }

  const ids = [...new Set(parents.filter((id): id is string => Is.isString(id) && id !== ''))]

  if (ids.length === 0) {
    return undefined
  }

  const parentObject = getObject(on.to)
  const table = objectTable(on.to)
  const store = yield* Store

  const locked = yield* asSystem(
    Effect.gen(function* () {
      yield* holdRecords(ids.map((id) => ({ table, id })))
      const rows = yield* store.find(table, { filter: oneOf('id', ids) })
      return rows.some((row) => conditionsHold(parentObject, rule.when, row))
    }),
  )

  if (!locked) {
    return undefined
  }

  const parent = parentObject.label.toLowerCase()
  const verb = what === 'add' ? 'added to' : what === 'change' ? 'changed' : 'deleted'

  return yield* new Invalid({
    message:
      rule.message ??
      `This ${obj.label.toLowerCase()} can't be ${verb} now: its ${parent} is locked.`,
  })
})

/**
 * The objects whose records must have one of this object's: each has a
 * relation to it that is `required`, which the database keeps with ON DELETE
 * RESTRICT. By the label staff know the object by, and the column that holds the key.
 */
const requiredBy = (objectKey: string) => {
  const own = objectTable(objectKey)
  const tables = Object.entries(objectTables(spoolConfig()))

  return Object.values(own.relations).flatMap((back) => {
    if (back.kind !== 'many') {
      return []
    }

    const from = back.table()

    // A relation an object's scope is kept in is the scope guard's to refuse, in its own words
    // and for everyone (store/scope.ts).
    const keyed = from.scope?.kind === 'own' && from.scope.column === back.column

    const needs =
      !keyed &&
      Object.values(from.relations).some(
        (relation) =>
          relation.kind === 'one' &&
          relation.column === back.column &&
          relation.table() === own &&
          relation.onDelete === 'restrict',
      )

    const key = tables.find(([, table]) => table === from)?.[0]
    return needs && key !== undefined ? [{ from, column: back.column, key }] : []
  })
}

/**
 * Refuses a delete the database would refuse: a record that others must have
 * (a `required` relation) can't go while any of them points at it. Said here in
 * words for staff, since the database's own name its foreign key. The record is
 * held by the caller, so nothing new is pointed at it between this and the
 * delete: the database makes whoever adds one wait, and then refuses it.
 *
 * Counted as the system. A record that needs this one may be out of the
 * deleter's reach, and it holds the delete back all the same: the message says
 * which kind of record is in the way, as the other refusals of a delete do, and
 * never how many or which.
 */
const mustNotBeNeeded = Effect.fn('records.mustNotBeNeeded')(function* (
  objectKey: string,
  id: string,
) {
  const store = yield* Store

  for (const { from, column, key } of requiredBy(objectKey)) {
    if ((yield* asSystem(store.count(from, { where: { [column]: id } }))) > 0) {
      return yield* new Invalid({
        message: `This ${getObject(objectKey).label.toLowerCase()} can't be deleted while ${getObject(key).labelPlural.toLowerCase()} need it. Move or delete those first.`,
      })
    }
  }

  return undefined
})

/** Who a delete is put down to, for the line on the records it pointed at. */
type DeletedBy = { readonly id: string; readonly name: string | null } | null

/**
 * The records of other objects held by this one's state (`parentLock`) and
 * pointing at it: removed with it when the server's own work deletes it, as
 * nothing else may remove them while it holds them.
 */
const lockedChildren = Effect.fn('records.lockedChildren')(function* (
  objectKey: string,
  parent: SpoolRecord,
) {
  const store = yield* Store
  const found: { objectKey: string; id: string }[] = []

  for (const [key, child] of Object.entries(spoolConfig().objects)) {
    const rule = child.parentLock
    const on = rule ? child.fields[rule.on] : undefined

    if (!rule || on?.type !== 'relation' || on.to !== objectKey) {
      continue
    }

    if (!conditionsHold(getObject(objectKey), rule.when, parent)) {
      continue
    }

    const rows = yield* asSystem(
      store.find(objectTable(key), {
        where: { [valueKey(child, rule.on)]: parent.id },
        select: ['id'],
      }),
    )

    found.push(...rows.map((row) => ({ objectKey: key, id: row.id })))
  }

  return found
})

/** Removes one held record with its links, its timeline and its folder's row. */
const removeHeld = Effect.fn('records.removeHeld')(function* (objectKey: string, id: string) {
  const store = yield* Store
  const also = getObject(objectKey).signals?.also ?? []

  // What its `signals.also` relations point at hears it went, once it has.
  const gone =
    also.length > 0 ? yield* store.first(objectTable(objectKey), { where: { id } }) : null

  yield* touchRecord(objectKey, id, gone)

  // Held while it is asked whether other records need it, so none is pointed at it meanwhile.
  yield* mustNotBeNeeded(objectKey, id)
  // Its links, on every links table it has an end in. (The foreign keys would delete them too.)
  yield* removeLinks(objectKey, id)
  yield* store.remove(objectTable(objectKey), { where: { id } })
  // Activities aren't foreign-keyed (they span every object), so clear them explicitly.
  yield* store.remove(Activity, { where: { objectKey, recordId: id } })

  // Forget which folder was the record's. The folder and its files stay in the file store
  // (see files.ts). In a Spool with record scopes the row is kept: it is what says whose the
  // folder is, and without it the folder and its files would be everyone's.
  if (!spoolConfig().scopes) {
    yield* store.remove(RecordFolder, { where: { objectKey, recordId: id } })
  }
})

/**
 * A line on each surviving record a locked record pointed at: who removed it,
 * and that it was the server's own work, since its own timeline goes with it.
 */
const noteSystemRemoval = Effect.fn('records.noteSystemRemoval')(function* (
  objectKey: string,
  row: SpoolRecord,
  by: DeletedBy,
  removed: ReadonlySet<string>,
) {
  const obj = getObject(objectKey)
  const title = valueText(row[obj.titleField] ?? 'Untitled')

  for (const [key, field] of Object.entries(obj.fields)) {
    const target = field.type === 'relation' ? row[`${key}Id`] : undefined

    if (field.type !== 'relation' || !Is.isString(target) || removed.has(`${field.to}:${target}`)) {
      continue
    }

    yield* addActivity({
      objectKey: field.to,
      recordId: target,
      kind: 'system',
      summary: `deleted a locked ${obj.label.toLowerCase()} (a system removal): ${title}`,
      actor: by?.name ?? 'The server',
      actorId: by?.id ?? null,
    })
  }
})

/**
 * Delete a record, with its links, its timeline and the row that says which
 * folder was its own: all of it, or none. The record is held before anything
 * of it is removed, as a change to it holds it: removing its links first would
 * leave a change from the other side of one of them (which holds the record,
 * then wants the link) and this (which has the link, then wants the record)
 * each waiting for the other.
 *
 * A record its `lock` holds, or its parent's (`parentLock`, asked with the
 * parent held), is deleted only by the server's own work (`asSystem`): a
 * person, the assistant and code with nobody said are refused, and so is
 * their delete of a record whose state locks others. The server's delete of
 * such a parent takes with it, in the same hold, the records its state locks; the surviving records they pointed at say on their timeline who
 * removed them (`by`) and that it was a system removal. False when the record
 * was not deleted.
 */
export const deleteRecord = Effect.fn('records.deleteRecord')(function* (
  objectKey: string,
  id: string,
  by: DeletedBy = null,
) {
  yield* mustEdit(objectKey)
  const store = yield* Store
  const obj = getObject(objectKey)
  const system = yield* SystemWork

  // All of it, or none: with record scopes the guard may refuse the record's delete once its
  // links are gone (a link out of the deleter's reach is left, and counted).
  return yield* store.transaction(
    Effect.gen(function* () {
      const before = yield* store.first(objectTable(objectKey), { where: { id } })
      const children = before ? yield* lockedChildren(objectKey, before) : []

      // The record and the records it locks, in one hold, in the one order everything holds rows in.
      yield* holdRecords([
        { table: objectTable(objectKey), id },
        ...children.map((child) => ({ table: objectTable(child.objectKey), id: child.id })),
      ])

      const ruled = obj.lock !== undefined || obj.parentLock !== undefined
      const held = ruled ? yield* store.first(objectTable(objectKey), { where: { id } }) : null
      const lockedHere = held !== null && isLocked(obj, held)

      // Held by its parent's state (`parentLock`): asked with the parent held too, unless the
      // server's own work deletes it.
      if (held && obj.parentLock && !system) {
        yield* mustParentAllow(objectKey, [held[valueKey(obj, obj.parentLock.on)]], 'delete')
      }

      if (lockedHere && !system) {
        return yield* new Invalid({
          message: `This ${obj.label.toLowerCase()} is locked, so it can't be deleted here.`,
        })
      }

      // Records its state locks would be left pointing at nothing, unlocked: only the server's own
      // work deletes it, and them with it.
      const [locking] = children

      if (locking && !system) {
        return yield* new Invalid({
          message: `This ${obj.label.toLowerCase()} holds ${getObject(locking.objectKey).labelPlural.toLowerCase()} that it locks, so it can't be deleted here.`,
        })
      }

      const removed = new Set([
        `${objectKey}:${id}`,
        ...children.map((child) => `${child.objectKey}:${child.id}`),
      ])

      for (const child of children) {
        const row = yield* store.first(objectTable(child.objectKey), { where: { id: child.id } })
        yield* removeHeld(child.objectKey, child.id)

        if (row) {
          yield* noteSystemRemoval(child.objectKey, row, by, removed)
        }
      }

      yield* removeHeld(objectKey, id)

      const parentLocked =
        held !== null &&
        obj.parentLock !== undefined &&
        system &&
        (yield* parentHolds(objectKey, held))

      if (system && held && (lockedHere || parentLocked)) {
        yield* noteSystemRemoval(objectKey, held, by, removed)
      }

      return true
    }),
  )
})

/** Whether a record's parent meets its `parentLock` now: the record is held by its parent's state. */
const parentHolds = Effect.fn('records.parentHolds')(function* (
  objectKey: string,
  row: SpoolRecord,
) {
  const obj = getObject(objectKey)
  const rule = obj.parentLock
  const on = rule ? obj.fields[rule.on] : undefined
  const parentId = rule ? row[valueKey(obj, rule.on)] : undefined

  if (!rule || on?.type !== 'relation' || !Is.isString(parentId)) {
    return false
  }

  const store = yield* Store
  const parent = yield* asSystem(store.first(objectTable(on.to), { where: { id: parentId } }))
  return parent !== null && conditionsHold(getObject(on.to), rule.when, parent)
})

export type TitleOption = { id: string; title: string }

/** How many titles a relation picker is given at a time. */
export const TITLE_PAGE = 50

/**
 * One page of an object's records for a relation picker: id and title, in title
 * order. `q` narrows it the way the list search does (every `searchable` field),
 * and always by the title itself. `more` says the page is not everything that
 * matches, so the picker can ask for a narrower search instead of pretending
 * the list is complete.
 */
export const searchTitles = Effect.fn('records.searchTitles')(function* (
  objectKey: string,
  q = '',
  limit = TITLE_PAGE,
) {
  yield* mustSee(objectKey)
  const obj = getObject(objectKey)
  const title = obj.fields[obj.titleField]
  const fields = new Set(searchableFields(obj))

  if (title && isTextLike(title.type)) {
    fields.add(obj.titleField)
  }

  const size = Math.max(1, Math.min(limit, 100))
  const store = yield* Store

  const rows = yield* store.find(objectTable(objectKey), {
    filter: matchingText(obj, [...fields], q),
    select: ['id', obj.titleField],
    order: [asc(obj.titleField)],
    limit: size + 1,
  })

  return {
    options: rows
      .slice(0, size)
      .map((r): TitleOption => ({ id: r.id, title: valueText(r[obj.titleField] ?? 'Untitled') })),
    more: rows.length > size,
  }
})

/**
 * The records of an object that a CSV import's relation cells name: by id, or by
 * title the way `titleKey` compares them (case, spaces and punctuation ignored).
 * Reads every title of the object, a page at a time, so a record is found
 * however many there are.
 */
export const matchTitles = Effect.fn('records.matchTitles')(function* (
  objectKey: string,
  values: string[],
  page = 1000,
) {
  yield* mustSee(objectKey)
  const obj = getObject(objectKey)
  const store = yield* Store
  const ids = new Set(values)
  const keys = new Set(values.map(titleKey))
  const found: TitleOption[] = []

  for (let offset = 0; ; offset += page) {
    const rows = yield* store.find(objectTable(objectKey), {
      select: ['id', obj.titleField],
      order: [asc('id')],
      limit: page,
      offset,
    })

    for (const r of rows) {
      const title = valueText(r[obj.titleField] ?? '')

      if (ids.has(r.id) || keys.has(titleKey(title))) {
        found.push({ id: r.id, title })
      }
    }

    if (rows.length < page) {
      return found
    }
  }
})

export const countRecords = Effect.fn('records.countRecords')(function* () {
  const store = yield* Store

  const hidden = yield* hiddenObjects

  const entries = yield* Effect.forEach(
    Object.keys(spoolConfig().objects).filter((key) => !hidden.includes(key)),
    (key) => Effect.map(store.count(objectTable(key)), (n) => [key, n] as const),
    { concurrency: 'unbounded' },
  )

  return Object.fromEntries(entries)
})

// ── Activities ──────────────────────────────────────────────────────────────

export type ActivityInput = {
  objectKey: string
  recordId: string
  kind: string
  summary: string
  body?: string | null
  /** The name shown on the timeline. */
  actor?: string | null
  /** The teammate behind it, when a person did this. Per-person reports group by it. */
  actorId?: string | null
  /** When it happened, if not now (a call logged afterwards). */
  occurredAt?: Date | null
  outcome?: string | null
  /** Where a synced activity came from (an email's Message-ID, a calendar event). */
  externalId?: string | null
  /** For a change: the key of the field it changed. */
  field?: string | null
}

export const addActivity = Effect.fn('records.addActivity')(function* (a: ActivityInput) {
  const store = yield* Store
  const activity = yield* store.insert(Activity, a)
  // A record's timeline changed: pages showing it hear of it once the line is kept.
  yield* touchHanging(a.objectKey, a.recordId)

  if (ACTIVITY_KINDS.some((kind) => kind === a.kind)) {
    yield* refreshStats(a.objectKey, a.recordId)
  }

  return activity
})

/**
 * Work out a record's "last activity", "last contacted" and "next task due"
 * from its activities and open tasks, and store them on the record so lists
 * can filter and sort by them. Runs after an activity or task is written;
 * without `recordId` it does every record of the object (a backfill).
 * It doesn't count as a change to the record: `updatedAt` stays as it was.
 */
export const refreshStats = Effect.fn('records.refreshStats')(function* (
  objectKey: string,
  recordId?: string,
) {
  if (!Object.hasOwn(spoolConfig().objects, objectKey)) {
    return
  }

  const store = yield* Store
  const kinds = { activity: ACTIVITY_KINDS, contact: CONTACT_KINDS }
  const run = store.refreshDates(objectTable(objectKey), objectKey, kinds, recordId)

  // Refreshing every record is a job someone ran on purpose: it must be seen to fail.
  if (recordId === undefined) {
    yield* run
    return
  }

  // For one record, the activity or task is already saved; a stale date is better than losing it.
  yield* run.pipe(
    Effect.catchTag('DatabaseError', (error) =>
      Effect.logError(`[records] could not refresh stats for ${objectKey}`, error.message),
    ),
  )
})

/**
 * Add an activity that came from somewhere else, unless this record already has
 * it. Returns false when it was already there, so a sync can run any number of
 * times, from any number of mailboxes, and log each email once.
 */
export const addActivityOnce = Effect.fn('records.addActivityOnce')(function* (
  a: ActivityInput & { externalId: string },
) {
  const { objectKey, recordId, externalId } = a
  const store = yield* Store
  const existing = store.first(Activity, { where: { objectKey, recordId, externalId } })

  if (yield* existing) {
    return false
  }

  return yield* addActivity(a).pipe(
    Effect.as(true),
    // Two syncs raced; the unique index kept one copy.
    Effect.catchTag('DatabaseError', (error) =>
      Effect.flatMap(existing, (found) => (found ? Effect.succeed(false) : Effect.fail(error))),
    ),
  )
})

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

/** The timeline line for an email. One wording, so the Spool's own entry and the mailbox's copy match. */
export const emailSummary = (direction: 'sent' | 'received', subject: string) =>
  `${direction} an email: ${clip(subject.trim() || '(no subject)', 200)}`

/** How close a mailbox's copy of an email must be to the Spool's own entry to count as the same one. */
const ADOPT_WINDOW_MS = 15 * 60 * 1000

/**
 * An email sent from the Spool through a teammate's mailbox is logged at once,
 * before the mailbox has given it an id. When the sync later meets that same
 * message in the mailbox, give the existing entry its id instead of logging the
 * email twice. Returns true when an entry was claimed.
 */
export const adoptSentEmail = Effect.fn('records.adoptSentEmail')(function* (a: {
  objectKey: string
  recordId: string
  actorId: string
  summary: string
  at: Date
  externalId: string
}) {
  const { objectKey, recordId, externalId } = a
  const store = yield* Store

  // Already claimed or logged on an earlier run.
  if (yield* store.first(Activity, { where: { objectKey, recordId, externalId } })) {
    return true
  }

  const candidates = yield* store.find(Activity, {
    where: {
      objectKey: a.objectKey,
      recordId: a.recordId,
      kind: 'email',
      actorId: a.actorId,
      outcome: 'sent',
      externalId: null,
    },
    order: [desc('createdAt')],
    limit: 20,
  })

  const match = candidates.find(
    (c) =>
      c.summary === a.summary &&
      Math.abs((c.occurredAt ?? c.createdAt).getTime() - a.at.getTime()) <= ADOPT_WINDOW_MS,
  )

  if (!match) {
    return false
  }

  yield* store.update(Activity, { where: { id: match.id } }, { externalId: a.externalId })
  return true
})

export const listActivities = Effect.fn('records.listActivities')(function* (
  objectKey: string,
  recordId: string,
) {
  yield* mustSee(objectKey)
  const store = yield* Store
  return yield* store.find(Activity, {
    where: { objectKey, recordId },
    order: [desc('createdAt')],
    limit: 100,
  })
})

export const recentActivities = Effect.fn('records.recentActivities')(function* (limit = 20) {
  const store = yield* Store
  const hidden = yield* hiddenObjects

  const order = [desc('createdAt')]

  // The timelines of records kept from whoever asks are left out.
  return yield* hidden.length > 0
    ? store.find(Activity, { filter: not(oneOf('objectKey', hidden)), order, limit })
    : store.find(Activity, { order, limit })
})
