import { z } from 'zod'

import {
  cleanFilters,
  cleanSort,
  type Condition,
  type Filters,
  isOp,
  type Objects,
  type Scalar,
  type Sort,
} from './filters'

/**
 * What a list is showing, as its page address carries it: the view, what was
 * typed in search, the page, and any filters and sort that differ from the
 * view's own. Pure and shared: the CRM's own list page reads its address with
 * this (src/pages/list.tsx), and a front end of your own keeps the same state
 * with `useListState` (src/react.ts), so a link to a filtered list means the
 * same thing in both.
 */

const scalar = z.union([z.string(), z.number()])

const condition = z.object({
  field: z.string(),
  op: z.string(),
  value: z.union([scalar, z.array(scalar)]).optional(),
  where: z
    .array(
      z.object({
        field: z.string(),
        op: z.string(),
        value: z.union([scalar, z.array(scalar)]).optional(),
      }),
    )
    .optional(),
})

/** A list's address: the view, the search, the page and any unsaved filters and sort. */
export const listAddress = z.object({
  view: z.string().optional(),
  q: z.string().optional(),
  // A page number nobody could mean is the first page.
  page: z.number().int().positive().max(10_000).optional().catch(undefined),
  /**
   * Filters and sort that differ from the saved view's. They live in the page
   * address so a filtered list can be linked to, and so trying a filter doesn't
   * change the view for everyone. A link that doesn't parse shows the view as saved.
   */
  f: z.array(z.array(condition)).optional().catch(undefined),
  s: z
    .array(z.object({ field: z.string(), dir: z.enum(['asc', 'desc']) }))
    .optional()
    .catch(undefined),
})

/** A list's address, as a router hands it over. */
export type ListAddress = z.output<typeof listAddress>

/** What a list is showing. Anything left out is the view's own. */
export type ListState = {
  readonly view?: string | undefined
  readonly q?: string | undefined
  /** From 1. */
  readonly page: number
  /** Unsaved filters: undefined shows the view's. An empty list shows everything. */
  readonly filters?: Filters | undefined
  /** Unsaved sort: undefined is the view's. */
  readonly sort?: readonly Sort[] | undefined
}

/**
 * The state an address says. With the config's `objects` and the object's key,
 * filters and sort are cut back to what the config allows, as the server will
 * cut them: a link written by hand can't show a filter the list doesn't apply.
 */
export function readListState(
  address: unknown,
  known?: { objects: Objects; objectKey: string },
): ListState {
  const parsed = listAddress.safeParse(address)
  const read = parsed.success ? parsed.data : {}

  const filters =
    read.f === undefined
      ? undefined
      : known
        ? cleanFilters(known.objects, known.objectKey, read.f)
        : looseFilters(read.f)

  const sort =
    read.s === undefined
      ? undefined
      : known
        ? cleanSort(known.objects, known.objectKey, read.s)
        : read.s

  return { view: read.view, q: read.q || undefined, page: read.page ?? 1, filters, sort }
}

type Written = { field: string; op: string; value?: Scalar | Scalar[] | undefined }

/** A condition as an address wrote it, if its operator is one there is. */
const plain = (given: Written): Condition[] => {
  if (!isOp(given.op)) {
    return []
  }

  return given.value === undefined
    ? [{ field: given.field, op: given.op }]
    : [{ field: given.field, op: given.op, value: given.value }]
}

/** Filters as an address carries them, for a caller with no config to check them against: the server still does. */
const looseFilters = (groups: NonNullable<ListAddress['f']>): Filters =>
  groups
    .map((group) =>
      group.flatMap((given) =>
        plain(given).map((kept): Condition => {
          const where = given.where?.flatMap(plain) ?? []
          return where.length > 0 ? { ...kept, where } : kept
        }),
      ),
    )
    .filter((group) => group.length > 0)

/** The address for a state: nothing is written that says only what the view already does. */
export function writeListState(state: ListState): ListAddress {
  const address: ListAddress = {}

  if (state.view) {
    address.view = state.view
  }

  if (state.q) {
    address.q = state.q
  }

  if (state.page > 1) {
    address.page = state.page
  }

  if (state.filters) {
    address.f = state.filters
  }

  if (state.sort) {
    address.s = [...state.sort]
  }

  return address
}

/** What `records.list` is asked for a state. */
export const listInput = (objectKey: string, state: ListState) => ({
  objectKey,
  viewId: state.view,
  q: state.q,
  page: state.page,
  filters: state.filters,
  sort: state.sort ? [...state.sort] : undefined,
})

// Every change but turning the page goes back to the first page: page 4 of another list is rarely there.
const first = (state: ListState, change: Partial<ListState>): ListState => ({
  ...state,
  ...change,
  page: 1,
})

/** Searches for what was typed. */
export const searchFor = (state: ListState, q: string): ListState =>
  first(state, { q: q.trim() === '' ? undefined : q })

/** Turns to a page. */
export const toPage = (state: ListState, page: number): ListState => ({
  ...state,
  page: Math.max(1, Math.floor(page)),
})

/** Shows another view as it was saved: its own filters and sort. */
export const showView = (state: ListState, view: string | undefined): ListState =>
  first(state, { view, filters: undefined, sort: undefined })

/** Replaces the filters. Undefined goes back to the view's own. */
export const filterBy = (state: ListState, filters: Filters | undefined): ListState =>
  first(state, { filters })

/**
 * Adds a condition to a group (the first, unless it says). A record matches a
 * list when it meets every condition of any one group. `from` is what the list
 * filters by now, when the address carries none: the view's own filters, which
 * the new condition is added to and not put in place of.
 */
export function addCondition(
  state: ListState,
  added: Condition,
  options: { group?: number | undefined; from?: Filters | undefined } = {},
): ListState {
  const now = state.filters ?? options.from ?? []
  const at = Math.min(options.group ?? 0, now.length)
  const groups = now.map((group, index) => (index === at ? [...group, added] : group))
  return first(state, { filters: at === now.length ? [...groups, [added]] : groups })
}

/** Takes a condition out. A group left empty goes with it. */
export function removeCondition(
  state: ListState,
  at: { group: number; index: number },
  options: { from?: Filters | undefined } = {},
): ListState {
  const now = state.filters ?? options.from ?? []

  const groups = now
    .map((group, g) => (g === at.group ? group.filter((_, i) => i !== at.index) : group))
    .filter((group) => group.length > 0)

  return first(state, { filters: groups })
}

/** Replaces the sort. Undefined goes back to the view's own. */
export const sortBy = (state: ListState, sort: readonly Sort[] | undefined): ListState =>
  first(state, { sort })

/**
 * What clicking a column's heading does: sorts by it ascending, then
 * descending, then not at all. `from` is the sort in effect when the address
 * carries none (the view's own).
 */
export function toggleSort(
  state: ListState,
  field: string,
  options: { from?: readonly Sort[] | undefined } = {},
): ListState {
  const now = state.sort ?? options.from ?? []
  const held = now.find((level) => level.field === field)

  if (!held) {
    return first(state, { sort: [{ field, dir: 'asc' }] })
  }

  return first(state, { sort: held.dir === 'asc' ? [{ field, dir: 'desc' }] : [] })
}

/** Whether the address changes what the view shows, so there is something to clear or to save. */
export const changesView = (state: ListState): boolean =>
  state.filters !== undefined || state.sort !== undefined

/** Back to the view as it was saved, keeping the search. */
export const asSaved = (state: ListState): ListState =>
  first(state, { filters: undefined, sort: undefined })
