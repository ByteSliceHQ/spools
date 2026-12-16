import type {
  AnswerOf,
  AnyObjects,
  CallOptions,
  createClient,
  InputOf,
  Objects,
  OperationName,
} from './client'

/**
 * A Spool's operations as query and mutation options, for TanStack Query on
 * any framework. Each is a plain object (`queryKey` and `queryFn`, or
 * `mutationKey` and `mutationFn`), so it is handed as it is to `useQuery`,
 * `useSuspenseQuery`, `queryClient.ensureQueryData` in a route's loader, or
 * `useMutation`:
 *
 *   const spool = createQueries(createClient<SpoolObjects>({ baseUrl: '/api/v1' }), { queryClient })
 *
 *   const deals = useQuery(spool.records('deals').list({ q: 'renewal' }))
 *   const save = useMutation(spool.records('deals').update())
 *   save.mutate({ id, values: { stage: 'won' } })
 *
 * Nothing here imports TanStack Query or the server: it is made from the typed
 * client (src/client.ts), and only types cross.
 */

/** The part of a `QueryClient` this uses: saying that what was read is stale. */
export type Invalidator = {
  invalidateQueries(filters: { queryKey: readonly unknown[] }): Promise<void>
}

/** A client made by `createClient`. */
export type Client<C extends Objects = AnyObjects> = ReturnType<typeof createClient<C>>

export type QueriesOptions = {
  /**
   * The app's `QueryClient`. With it, every mutation made here marks what was
   * read from this Spool stale once it succeeds, so the lists and records on
   * screen are read again. Without it nothing is marked, and that is yours to do
   * (`changed`, `keys`).
   */
  readonly queryClient?: Invalidator
  /** What every key starts with. `spools` unless it says, for an app that calls two Spools. */
  readonly prefix?: string
}

/** What TanStack Query hands a `queryFn`. */
type Asking = { readonly signal?: AbortSignal }

/** What a write may be sent with, beside its input. */
export type WriteOptions = Pick<CallOptions, 'idempotencyKey'>

const during = (signal: AbortSignal | undefined): CallOptions | undefined =>
  signal ? { signal } : undefined

/** Query and mutation options for the operations of the Spool that `client` calls. */
export const createQueries = <C extends Objects = AnyObjects>(
  client: Client<C>,
  options: QueriesOptions = {},
) => {
  const prefix = options.prefix ?? 'spools'

  /** The keys answers are kept under, for marking them stale or reading the cache yourself. */
  const keys = {
    /** Everything read from this Spool. */
    all: (): readonly unknown[] => [prefix],
    /** Every answer of one operation, or its one answer to `input`. */
    operation: <N extends OperationName>(name: N, input?: InputOf<N>): readonly unknown[] =>
      input === undefined ? [prefix, name] : [prefix, name, input],
    /** Everything read about one object's records through `records(key)`. */
    object: (objectKey: string): readonly unknown[] => [prefix, 'records', objectKey],
  }

  /**
   * Marks everything read from this Spool stale. A change to one record can
   * show in any list, count or related record, so all of it is read again, as
   * the Spool's own pages do after a change.
   */
  const changed = async (): Promise<void> => {
    await options.queryClient?.invalidateQueries({ queryKey: keys.all() })
  }

  /** An operation that reads, as query options. */
  const query = <N extends OperationName>(
    name: N,
    // An operation that takes nothing is asked for with the name alone.
    ...[input]: undefined extends InputOf<N> ? [input?: InputOf<N>] : [input: InputOf<N>]
  ) => ({
    queryKey: keys.operation(name, input),
    queryFn: ({ signal }: Asking): Promise<AnswerOf<N>> => client.ask(name, input, during(signal)),
  })

  /** An operation that writes, as mutation options: `mutate(input)`. */
  const mutation = <N extends OperationName>(name: N, more?: WriteOptions) => ({
    mutationKey: keys.operation(name),
    mutationFn: (input: InputOf<N>): Promise<AnswerOf<N>> => client.ask(name, input, more),
    onSuccess: changed,
  })

  /** One object's records, typed by its fields: lists and a record to read, and the three changes. */
  const records = <K extends keyof C & string>(objectKey: K) => {
    const of = client.records(objectKey)
    type Query = NonNullable<Parameters<typeof of.list>[0]>
    type Values = Parameters<typeof of.create>[0]

    return {
      /** A page of records: searched, filtered and sorted as `asked` says. */
      list: (asked: Query = {}) => ({
        queryKey: [...keys.object(objectKey), 'list', asked],
        queryFn: ({ signal }: Asking) => of.list(asked, during(signal)),
      }),
      /** A record with its timeline, related records, tasks and notes. */
      get: (id: string) => ({
        queryKey: [...keys.object(objectKey), 'get', id],
        queryFn: ({ signal }: Asking) => of.get(id, during(signal)),
      }),
      /** `mutate(values)` makes a record. */
      create: (more?: WriteOptions) => ({
        mutationKey: [...keys.object(objectKey), 'create'],
        mutationFn: (values: Values) => of.create(values, more),
        onSuccess: changed,
      }),
      /** `mutate({ id, values })` changes the fields given and leaves the rest. */
      update: (more?: WriteOptions) => ({
        mutationKey: [...keys.object(objectKey), 'update'],
        mutationFn: (change: {
          id: string
          values: Partial<Values>
          expected?: Partial<C[K]['record']> & InputOf<'records.update'>['expected']
        }) => of.update(change.id, change.values, { ...more, expected: change.expected }),
        onSuccess: changed,
      }),
      /** `mutate(id)` deletes a record. */
      delete: (more?: WriteOptions) => ({
        mutationKey: [...keys.object(objectKey), 'delete'],
        mutationFn: (id: string) => of.delete(id, more),
        onSuccess: changed,
      }),
    }
  }

  return { keys, changed, query, mutation, records }
}
