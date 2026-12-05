import { Effect } from 'effect'
import { z } from 'zod'

import { cleanFilters, cleanSort, type Filters, type Sort } from '../core/filters'
import { canEdit, mustSee } from './object-access'
import { countMatching, listRecords } from './records'
import { CurrentAccess } from './runtime/access'
import { Invalid, NotFound } from './runtime/errors'
import { scopesOn } from './scopes'
import { spoolConfig, getObject } from './spool'
import { asc } from './store/query'
import { Store } from './store/store'
import { SavedView } from './store/tables'

/**
 * Views: named sets of an object's records, by the filters that pick them and
 * the order they come in. Views declared in spool.config.json are the starting
 * point; one a person changes or makes is stored in the `saved_views` table.
 * How a view is drawn is the front end's: nothing here says.
 */

export type { Sort }
export type Calculation = 'sum' | 'avg' | 'min' | 'max' | 'filled' | 'empty'

export type ViewSettings = {
  /** Up to three levels; empty means newest first. */
  sort: Sort[]
  /** Groups of conditions (src/core/filters.ts): a record matches every condition of any one group. */
  filters: Filters
  /** A view only the person who made it sees. */
  private?: boolean
}

/** A change to a view: any of its settings, and its name. */
export type ViewPatch = Partial<ViewSettings> & { label?: string }

/** A view's settings as stored or declared: older ones hold one sort and a map of exact values to filter by. */
type RawSettings = { sort?: unknown; filters?: unknown; private?: boolean | undefined }

/**
 * Stored settings as JSON holds them. A setting that isn't what it should be is
 * dropped on its own, so the rest of the view survives; `sanitise` then checks
 * what is left against the config.
 */
const storedSettings: z.ZodType<RawSettings> = z.object({
  sort: z.unknown().optional(),
  filters: z.unknown().optional(),
  private: z.boolean().optional().catch(undefined),
})

export type ResolvedView = {
  /** A config view id, or the saved view's uuid. */
  id: string
  label: string
  /** `config` views can be customised and reset but not deleted. */
  source: 'config' | 'saved'
  customised: boolean
  settings: ViewSettings
}

/** Drop anything that no longer matches the config, so a config change can't break a saved view. */
export function sanitise(objectKey: string, raw: RawSettings): ViewSettings {
  return {
    sort: cleanSort(spoolConfig().objects, objectKey, raw.sort),
    filters: cleanFilters(spoolConfig().objects, objectKey, raw.filters),
    private: raw.private ? true : undefined,
  }
}

const parse = (json: string): RawSettings => {
  try {
    return storedSettings.safeParse(JSON.parse(json)).data ?? {}
  } catch {
    return {}
  }
}

/** The object's views. With `userId`, other people's private views are left out. */
export const resolveViews = Effect.fn('views.resolveViews')(function* (
  objectKey: string,
  userId?: string,
) {
  // An object kept from whoever asks has no views for them (object-access.ts).
  yield* mustSee(objectKey)
  const obj = getObject(objectKey)
  const store = yield* Store
  const saved = yield* store.find(SavedView, { where: { objectKey }, order: [asc('createdAt')] })
  const overrides = new Map(saved.flatMap((s) => (s.key ? [[s.key, s] as const] : [])))

  const fromConfig: ResolvedView[] = obj.views.map((v) => {
    const base: RawSettings = { sort: v.sort, filters: v.filters }
    const override = overrides.get(v.id)

    return {
      id: v.id,
      label: override?.label ?? v.label,
      source: 'config',
      customised: !!override,
      settings: sanitise(objectKey, override ? { ...base, ...parse(override.settings) } : base),
    }
  })

  const custom: ResolvedView[] = saved
    .filter((s) => !s.key)
    .map((s) => ({
      id: s.id,
      label: s.label,
      source: 'saved' as const,
      customised: true,
      settings: sanitise(objectKey, parse(s.settings)),
      createdBy: s.createdBy,
    }))
    .filter((v) => !v.settings.private || userId === undefined || v.createdBy === userId)
    .map(({ createdBy: _createdBy, ...view }) => view)

  const views: ResolvedView[] = [...fromConfig, ...custom]
  return views
})

/**
 * Refuses a change to a view everyone shares, for someone who can change
 * nothing (record scopes: a read-only role, or nobody's role at all). A shared
 * view is what every scope's people open a list with: its name, its filters and
 * its being there are not a reader's to change. A view only its maker sees is
 * theirs, as a favourite is, and stays theirs to make, change and delete.
 * Role access (object-access.ts) keeps the same for an object someone may only
 * read: its shared views are not theirs to change either. Nothing to check in a
 * Spool without scopes or role access, or for the server's own work.
 */
const mustShare = Effect.fn('views.mustShare')(function* (objectKey: string, own: boolean) {
  const access = scopesOn() ? yield* CurrentAccess : null
  const readsOnly = !(yield* canEdit(objectKey))

  return own || (!readsOnly && (!access || access.write === 'all' || access.write.length > 0))
    ? undefined
    : yield* new Invalid({
        message:
          'You can look at these records, but not change the views everyone shares. Save a view only you see instead.',
      })
})

/** Merge a change into a view and persist it. Config views get an override row. */
export const saveView = Effect.fn('views.saveView')(function* (
  objectKey: string,
  viewId: string,
  patch: ViewPatch,
  userId: string,
) {
  // An object kept from whoever asks has no views for them (object-access.ts).
  yield* mustSee(objectKey)

  const view = yield* resolveViews(objectKey, userId).pipe(
    Effect.map((views) => views.find((v) => v.id === viewId)),
    Effect.filterOrFail(
      (found) => found !== undefined,
      () => new NotFound({ what: 'View' }),
    ),
  )

  // Other people's private views were left out above: one that is private here is this person's own.
  yield* mustShare(objectKey, view.source === 'saved' && view.settings.private === true)

  // Whether a view is private is settled when it is made: a change never makes one everyone's.
  const { label, private: _private, ...settingsPatch } = patch

  const settings = JSON.stringify(sanitise(objectKey, { ...view.settings, ...settingsPatch }))

  // A patch without a name keeps the one the view has.
  const changes = label ? { settings, label } : { settings }
  const store = yield* Store

  if (view.source === 'saved') {
    yield* store.update(SavedView, { where: { id: viewId } }, changes)
  } else {
    // A config view's change is kept in an override row.
    const existing = yield* store.first(SavedView, { where: { objectKey, key: viewId } })

    if (existing) {
      yield* store.update(SavedView, { where: { id: existing.id } }, changes)
    } else {
      yield* store.insert(SavedView, {
        objectKey,
        key: viewId,
        label: label ?? view.label,
        settings,
        createdBy: userId,
      })
    }
  }
})

export const createView = Effect.fn('views.createView')(function* (
  objectKey: string,
  input: {
    label: string
    copyFrom?: string
    /** Laid over the copied view. */
    settings?: Partial<Pick<ViewSettings, 'filters' | 'sort'>>
    private?: boolean
  },
  userId: string,
) {
  // An object kept from whoever asks has no views for them (object-access.ts).
  yield* mustSee(objectKey)
  yield* mustShare(objectKey, input.private === true)

  const source = input.copyFrom
    ? (yield* resolveViews(objectKey, userId)).find((v) => v.id === input.copyFrom)
    : undefined

  const settings = JSON.stringify(
    sanitise(objectKey, { ...source?.settings, ...input.settings, private: input.private }),
  )

  const store = yield* Store

  const row = yield* store.insert(SavedView, {
    objectKey,
    key: null,
    label: input.label,
    settings,
    createdBy: userId,
  })

  return row.id
})

/** Delete a saved view, or reset a customised config view to what the config says. */
export const deleteView = Effect.fn('views.deleteView')(function* (
  objectKey: string,
  viewId: string,
  userId: string,
) {
  // An object kept from whoever asks has no views for them (object-access.ts).
  yield* mustSee(objectKey)
  const store = yield* Store

  const saved = yield* store.first(SavedView, { where: { id: viewId, objectKey } }).pipe(
    // Someone else's private view can't be seen or changed; it can't be deleted either.
    Effect.filterOrFail(
      (row) => !row || !parse(row.settings).private || row.createdBy === userId,
      () => new NotFound({ what: 'View' }),
    ),
  )

  // A private view that got this far is this person's own. Anything else is everyone's, a
  // config view's override row included.
  yield* mustShare(objectKey, !!saved && parse(saved.settings).private === true)

  // A saved view goes; a config view loses its override row, which puts it back as the config says.
  yield* store.remove(SavedView, { where: saved ? { id: viewId } : { objectKey, key: viewId } })
})

/**
 * The filters and sort a list is read with: the ones the request carries when
 * it carries any, else the view's own (none, with no view). An empty list means
 * "none", which is different from not saying: clearing a view's last filter
 * must show everything, not put the saved filters back.
 */
export function activeSettings(
  objectKey: string,
  view: ResolvedView | undefined,
  asked: { filters?: unknown; sort?: unknown },
): Pick<ViewSettings, 'filters' | 'sort'> {
  return {
    filters:
      asked.filters === undefined
        ? (view?.settings.filters ?? [])
        : cleanFilters(spoolConfig().objects, objectKey, asked.filters),
    sort:
      asked.sort === undefined
        ? (view?.settings.sort ?? [])
        : cleanSort(spoolConfig().objects, objectKey, asked.sort),
  }
}

const CALCULATION_ROW_LIMIT = 5000

/** Totals over every record that matches (up to 5,000): a sum, an average, how many hold something. */
export const calculate = Effect.fn('views.calculate')(function* (
  objectKey: string,
  filter: { q?: string; filters?: Filters; viewerId?: string },
  calculations: Record<string, Calculation>,
) {
  const columns = Object.keys(calculations)
  const out: Record<string, number | null> = {}

  if (columns.length === 0) {
    return out
  }

  const total = yield* countMatching({ objectKey, ...filter })
  const rows = []

  for (let offset = 0; offset < Math.min(total, CALCULATION_ROW_LIMIT); offset += 500) {
    rows.push(
      // Only what is calculated: a relations field that isn't has none of its links read, and one
      // that is has one link of each row read, which is enough to say whether it holds anything.
      ...(yield* listRecords({
        objectKey,
        ...filter,
        limit: 500,
        offset,
        relations: 'titles',
        fields: columns,
        links: 1,
      })),
    )
  }

  for (const column of columns) {
    const values = rows.map((r) => r[column])

    // A relations field that holds nothing is an empty list.
    const present = values.filter(
      (v) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0),
    )

    const numbers = present.map(Number).filter((n) => Number.isFinite(n))
    const kind = calculations[column]

    if (kind === 'filled') {
      out[column] = present.length
    } else if (kind === 'empty') {
      out[column] = values.length - present.length
    } else if (numbers.length === 0) {
      out[column] = null
    } else if (kind === 'sum') {
      out[column] = numbers.reduce((a, b) => a + b, 0)
    } else if (kind === 'avg') {
      out[column] = numbers.reduce((a, b) => a + b, 0) / numbers.length
    } else if (kind === 'min') {
      out[column] = Math.min(...numbers)
    } else {
      out[column] = Math.max(...numbers)
    }
  }

  return out
})
