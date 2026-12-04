import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { AnswerOf, AnyObjects, createClient, Objects as ClientObjects } from './client'
import type { Condition, Filters, Objects, Sort } from './crm/filters'
import {
  addCondition,
  asSaved,
  changesView,
  filterBy,
  type ListAddress,
  listInput,
  type ListState,
  readListState,
  removeCondition,
  searchFor,
  showView,
  sortBy,
  toggleSort,
  toPage,
  writeListState,
} from './crm/list-state'
import { fieldLabel } from './crm/naming'
import {
  changedFields,
  fieldsOffered,
  type FormObject,
  type FormValue,
  type FormValues,
  optionsFor,
  problems as problemsOf,
  type SentValues,
  setValue,
  startValues,
  valuesToSend,
} from './crm/record-state'
import type { RuleRow } from './crm/rules'

/**
 * React hooks for a front end of your own: the state behind a list, a record's
 * form and a relation picker, with no markup and no styles. Each holds what
 * the CRM's own pages hold and follows the same rules, and draws nothing: what
 * a list, a form or a picker looks like is yours.
 *
 * They need React and nothing else. Reading is left to whatever the app reads
 * with: `useListState` gives the input for `records.list`, which goes to the
 * query options (src/query.ts) or the client (src/client.ts).
 */

export * from './crm/list-state'
export * from './crm/record-state'

// ── A list ──────────────────────────────────────────────────────────────────

export type ListStateOptions = {
  objectKey: string
  /**
   * The page's address, as the router gives it (`Route.useSearch()`), and how to
   * change it (`(search) => navigate({ search })`). Given both, the address is
   * the state: a filtered list can be linked to, and Back undoes a filter.
   * Without them the hook keeps the state itself.
   */
  address?: unknown
  onAddressChange?: (address: ListAddress) => void
  /** The config's objects (`session.get`'s `config.objects`), to cut filters and sort back to what it allows. */
  objects?: Objects
  /**
   * What the list filters and sorts by when the address says nothing: the
   * view's own, as `records.list` answers them. Adding a condition adds to
   * these, and a column's heading starts from this sort.
   */
  view?: { filters?: Filters; sort?: readonly Sort[] }
}

/** The state of a list: what it shows, the input to ask for it, and the changes a person makes. */
export function useListState(options: ListStateOptions) {
  const { objectKey, objects, address, onAddressChange, view } = options
  const [own, setOwn] = useState<ListAddress>({})
  const routed = onAddressChange !== undefined
  const held = routed ? address : own

  const state = useMemo(
    () => readListState(held, objects ? { objects, objectKey } : undefined),
    [held, objects, objectKey],
  )

  const change = useCallback(
    (next: ListState) => {
      const written = writeListState(next)

      if (onAddressChange) {
        onAddressChange(written)
      } else {
        setOwn(written)
      }
    },
    [onAddressChange],
  )

  const input = useMemo(() => listInput(objectKey, state), [objectKey, state])

  return {
    state,
    /** What to ask `records.list` for: `queries.query('records.list', input)`. */
    input,
    /** Whether the address changes what the view shows: there is something to clear. */
    changed: changesView(state),
    search: (q: string) => change(searchFor(state, q)),
    toPage: (page: number) => change(toPage(state, page)),
    showView: (id: string | undefined) => change(showView(state, id)),
    filterBy: (filters: Filters | undefined) => change(filterBy(state, filters)),
    addCondition: (condition: Condition, group?: number) =>
      change(addCondition(state, condition, { group, from: view?.filters })),
    removeCondition: (group: number, index: number) =>
      change(removeCondition(state, { group, index }, { from: view?.filters })),
    sortBy: (sort: readonly Sort[] | undefined) => change(sortBy(state, sort)),
    toggleSort: (field: string) => change(toggleSort(state, field, { from: view?.sort })),
    /** Back to the view as it was saved. */
    reset: () => change(asSaved(state)),
  }
}

// ── A record's form ─────────────────────────────────────────────────────────

export type RecordFormOptions<Saved = void> = {
  /** The object, from the config (`session.get`'s `config.objects[key]`). */
  object: FormObject
  /** The record being changed, as `records.get` gave it. Leave out for a new record. */
  record?: RuleRow | undefined
  /** Values a new record starts with, over the config's defaults. */
  preset?: FormValues
  /**
   * Saves what the form holds: `(values) => crm.records('deals').update(id, values)`,
   * or a mutation's `mutateAsync`. What it throws is shown as `error`.
   */
  onSubmit: (values: SentValues) => Promise<Saved>
}

const REFUSED = 'Could not save. Try again.'

/** The state of a form for one record: its fields, their values, what is missing, and saving. */
export function useRecordForm<Saved = void>(options: RecordFormOptions<Saved>) {
  const { object, record, preset, onSubmit } = options
  // A form starts once: a preset written inline is a new object on every render.
  const [start, setStart] = useState(() => startValues(object, record, preset))
  const [values, setValues] = useState(start)
  const [touched, setTouched] = useState<readonly string[]>([])
  const [submitted, setSubmitted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string>()

  // Another record, or the same one read again holding something else, is a fresh
  // form. It is told by what the record holds, not by the object it arrived as:
  // a record written inline, or handed over anew by a query, is the same record.
  const fresh = startValues(object, record)
  const holds = JSON.stringify(fresh)
  const seen = useRef(holds)

  useEffect(() => {
    if (seen.current !== holds) {
      seen.current = holds
      setStart(fresh)
      setValues(fresh)
      setTouched([])
      setSubmitted(false)
      setError(undefined)
    }
    // `fresh` is what `holds` says, made again on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holds])

  const found = useMemo(() => problemsOf(object, values, record), [object, values, record])
  const offered = useMemo(() => fieldsOffered(object, record), [object, record])
  const changed = useMemo(() => changedFields(object, start, values), [object, start, values])

  const set = useCallback(
    (key: string, value: FormValue) => {
      setValues((now) => setValue(object, now, key, value))
      setTouched((now) => (now.includes(key) ? now : [...now, key]))
    },
    [object],
  )

  /** Everything a field's control needs. A problem shows once its field was touched or a save was tried. */
  const field = (key: string) => {
    const config = object.fields[key]

    return {
      key,
      label: fieldLabel(key, config),
      type: config?.type ?? 'text',
      required: config?.required === true,
      description: config?.description,
      value: values[key] ?? null,
      /** Whether a person may change it. A field that isn't is shown, not offered. */
      editable: offered.includes(key),
      /** For a select: the options that apply while the form holds what it holds. */
      options: optionsFor(object, values, key),
      /** For a relation or relations field: the object its records are of. */
      to: config && 'to' in config ? config.to : undefined,
      problem: submitted || touched.includes(key) ? found[key] : undefined,
      set: (value: FormValue) => set(key, value),
    }
  }

  const submit = async (): Promise<boolean> => {
    setSubmitted(true)

    if (Object.keys(found).length > 0 || submitting) {
      return false
    }

    setSubmitting(true)
    setError(undefined)

    try {
      await onSubmit(valuesToSend(object, start, values, record))
      // What was saved is what the form now starts from.
      setStart(values)
      return true
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : REFUSED)
      return false
    } finally {
      setSubmitting(false)
    }
  }

  return {
    values,
    /** The fields a person may change, in the config's order, each ready for a control. */
    fields: offered.map(field),
    /** One field by key, offered or not. */
    field,
    set,
    /** What stops a save, by field, whether or not it is shown yet. */
    problems: found,
    valid: Object.keys(found).length === 0,
    /** Whether anything differs from what the form started with. */
    dirty: changed.length > 0,
    submitting,
    /** What the server said when the last save was refused. */
    error,
    /** Saves. True when it was saved; false when something is missing or the server refused. */
    submit,
    /** Back to what the form started with. */
    reset: () => {
      setValues(start)
      setTouched([])
      setSubmitted(false)
      setError(undefined)
    },
  }
}

// ── A relation picker ───────────────────────────────────────────────────────

/** A client made by `createClient` or `startClient`. */
type Client<C extends ClientObjects = AnyObjects> = Pick<ReturnType<typeof createClient<C>>, 'ask'>

type TitlePage = AnswerOf<'records.searchTitles'>

export type RelationSearchOptions<C extends ClientObjects = AnyObjects> = {
  client: Client<C>
  /** The object whose records are picked from: a relation field's `to`. */
  objectKey: string
  /** How long to wait after a keystroke before asking, in milliseconds. 150 unless it says. */
  wait?: number
  /** False keeps it from asking, for a picker that is closed. */
  enabled?: boolean
}

/**
 * What a relation picker offers as someone types: one page of the object's
 * record titles, narrowed by the server. It never holds the whole list, waits
 * out fast typing, and shows the answer to what was typed last, whatever order
 * the answers come back in.
 */
export function useRelationSearch<C extends ClientObjects = AnyObjects>(
  options: RelationSearchOptions<C>,
) {
  const { client, objectKey, wait = 150, enabled = true } = options
  const [term, setTerm] = useState('')
  const [page, setPage] = useState<TitlePage>({ options: [], more: false })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!enabled) {
      return undefined
    }

    const asking = new AbortController()
    setLoading(true)

    const ask = async () => {
      try {
        const answer = await client.ask(
          'records.searchTitles',
          { objectKey, q: term },
          { signal: asking.signal },
        )

        if (!asking.signal.aborted) {
          setPage(answer)
          setError(undefined)
          setLoading(false)
        }
      } catch (caught) {
        if (!asking.signal.aborted) {
          setError(caught instanceof Error ? caught.message : 'Could not search. Try again.')
          setLoading(false)
        }
      }
    }

    const timer = setTimeout(() => void ask(), wait)

    // A newer keystroke, or the picker going away, gives up on this one.
    return () => {
      clearTimeout(timer)
      asking.abort()
    }
  }, [client, objectKey, term, wait, enabled])

  return {
    term,
    setTerm,
    /** The records to offer: `{ id, title }`, in title order. */
    options: page.options,
    /** Whether more match than are offered: say so, and let typing narrow it. */
    more: page.more,
    loading,
    error,
  }
}
