import type { Effect } from 'effect'
import { z } from 'zod'

import { expectedFields } from './core/expected'
import type { Operations } from './server/operations'

/**
 * A client for a Spool's HTTP API (src/server/http.ts), for a front end of your
 * own: any framework, a mobile app, a script. It knows every operation by
 * name, what each takes and what each answers, from the server's own
 * definitions, and imports none of the server: the types are all that cross.
 *
 *   const spool = createClient({ baseUrl: 'https://api.example.com/api/v1' })
 *   const { record } = await spool.call('records.get', { objectKey: 'contacts', id })
 *
 * On the Spool's own site the browser's session cookie says who is asking. From
 * anywhere else, give `token`: the sign-in token of whoever is using your
 * front end, which the server takes only from the front ends it names.
 */

/** A value as JSON carries it: a date arrives as text, and everything else as it was. */
export type Sent<T> = unknown extends T
  ? T
  : T extends Date
    ? string
    : T extends ReadonlyArray<infer Item>
      ? Sent<Item>[]
      : T extends object
        ? { [K in keyof T]: Sent<T[K]> }
        : T

/** The names of the operations. */
export type OperationName = keyof Operations

/** What an operation takes. */
export type InputOf<N extends OperationName> = z.input<Operations[N]['input']>

/** What an operation answers. */
export type AnswerOf<N extends OperationName> = Sent<
  Effect.Success<ReturnType<Operations[N]['run']>>
>

/** A value as JSON carries one. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json | undefined }

/** The fields of a record, by key, for a client not told what they are. */
export type Values = { [key: string]: Json | undefined }

/** What every record has, whatever its object. Moments are ISO text. */
export type RecordBase = {
  id: string
  createdAt: string
  updatedAt: string
  /** Who made it: a teammate's id, or what the server's own code said ("seed", an automation). */
  createdBy?: string | null
  lastActivityAt?: string | null
  lastContactedAt?: string | null
  nextTaskDue?: string | null
}

/** A record another points at: its id always, and as many of its fields as the answer brought. */
export type Related<R> = Partial<R> & { id: string }

/** A change to the records a many-to-many field holds, instead of the whole list. */
export type LinksChange = { add?: string[]; remove?: string[] }

/**
 * The objects of one Spool, by key: each one's record and the values a write
 * takes. `spools gen` writes it from the config as `SpoolObjects` (src/spool.types.ts).
 */
export type Objects = Record<string, { record: RecordBase; values: Values }>

/** A snapshot of stored scalar fields. Related objects and link arrays are not columns. */
type Scalar = string | number | boolean | null
export type ExpectedFor<R> = string extends keyof R
  ? Record<string, Scalar>
  : { [K in keyof R as Exclude<R[K], undefined> extends Scalar ? K : never]?: R[K] & Scalar }

type ListInput = Omit<InputOf<'records.list'>, 'objectKey'>
type ListFor<O> =
  | (ListInput & { strict?: false })
  | (Omit<ListInput, 'filters'> & {
      strict: true
      filters?: (NonNullable<ListInput['filters']>[number][number] &
        (O extends { condition: infer F } ? F : unknown))[][]
    })

/** Any Spool's objects, for a client not told which: records are loosely typed. */
export type AnyObjects = Record<string, { record: RecordBase & Values; values: Values }>

/** A record in a list: the fields the list asked for, which is rarely all of them. */
export type Listed<R> = Related<R>

/** A refusal or a failure, as the server said it: the HTTP status, a code to branch on, and words for a person. */
export class SpoolsError extends Error {
  override readonly name = 'SpoolsError'

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export type ClientOptions = {
  /** Where the API is mounted, with its base path: `https://api.example.com/api/v1`. */
  readonly baseUrl: string
  /** The sign-in token of whoever is asking, for a front end on another site than the Spool's. */
  readonly token?: () => string | null | Promise<string | null>
  /** The record scope to work in, in a Spool that has them: a scope's key, or `*` for all of theirs. */
  readonly scope?: () => string | null
  /** `fetch`, if not the global one (a test, a server that adds its own headers). */
  readonly fetch?: (input: string, init: RequestInit) => Promise<Response>
}

export type CallOptions = {
  /** Stops waiting for the answer. */
  readonly signal?: AbortSignal
  /** For a write: sent twice with one key, it runs once and answers the same. */
  readonly idempotencyKey?: string
}

/**
 * A client's mark of the objects it was made for, in types only, so that what
 * is made from a client (src/query.ts) knows each object's fields without being
 * told again. Nothing is kept under it.
 */
export type MadeFor<C extends Objects> = { readonly '~objects'?: C }

/** The two shapes the API answers in (src/server/http.ts). */
const refusalShape = z.object({ error: z.object({ code: z.string(), message: z.string() }) })
const answerShape = z.object({ data: z.any() })

/**
 * A client for the HTTP API at `baseUrl`. Given the app's generated `SpoolObjects`
 * (`createClient<SpoolObjects>(...)`), `records(key)` knows each object's fields.
 */
export const createClient = <C extends Objects = AnyObjects>(options: ClientOptions) => {
  const base = options.baseUrl.replace(/\/+$/, '')
  const send = options.fetch ?? ((input: string, init: RequestInit) => fetch(input, init))

  /**
   * Runs an operation, and gives its answer or throws a `SpoolsError`. `call`
   * with its input always in second place, for code that passes one on
   * (src/query.ts).
   */
  const ask = async <N extends OperationName>(
    name: N,
    input: InputOf<N> | undefined,
    more?: CallOptions,
  ): Promise<AnswerOf<N>> => {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    const token = await options.token?.()
    const scope = options.scope?.()

    if (token) {
      headers.set('Authorization', `Bearer ${token}`)
    }

    if (scope) {
      headers.set('X-Spools-Scope', scope)
    }

    if (more?.idempotencyKey) {
      headers.set('Idempotency-Key', more.idempotencyKey)
    }

    const response = await send(`${base}/${name}`, {
      method: 'POST',
      headers,
      body: input === undefined ? null : JSON.stringify(input),
      // The session cookie goes to the Spool's own site and nowhere else.
      credentials: 'same-origin',
      signal: more?.signal ?? null,
    })

    const body = await response.json().catch(() => null)

    if (!response.ok) {
      const refusal = refusalShape.safeParse(body)

      throw new SpoolsError(
        response.status,
        refusal.success ? refusal.data.error.code : 'failed',
        refusal.success ? refusal.data.error.message : `The server answered ${response.status}`,
      )
    }

    const answer = answerShape.safeParse(body)

    if (!answer.success) {
      throw new SpoolsError(
        response.status,
        'failed',
        'The server answered something that is not the API',
      )
    }

    // `name` is an operation of this server's, and an operation's answer is what its own definition says it
    // returns, as JSON carries it (`Sent`). Nothing here checks it again: the server is all that could differ.
    const data: AnswerOf<N> = answer.data.data
    return data
  }

  /** Runs an operation, and gives its answer or throws a `SpoolsError`. */
  const call = <N extends OperationName>(
    name: N,
    // An operation that takes nothing is called with the name alone.
    ...[input, more]: undefined extends InputOf<N>
      ? [input?: InputOf<N>, more?: CallOptions]
      : [input: InputOf<N>, more?: CallOptions]
  ): Promise<AnswerOf<N>> => ask(name, input, more)

  /** The records of one object, typed by its fields. Each is the operation of the same name. */
  const records = <K extends keyof C & string>(objectKey: K) => ({
    /** A record with its timeline, related records, tasks and notes. */
    get: async (id: string, more?: CallOptions) => {
      const answer: RecordAnswer<C[K]['record']> = await call(
        'records.get',
        { objectKey, id },
        more,
      )

      return answer
    },
    /** A page of records: searched, filtered and sorted as `query` says. */
    list: async (query: ListFor<C[K]> = {}, more?: CallOptions) => {
      const answer: ListAnswer<C[K]['record']> = await call(
        'records.list',
        { ...query, objectKey },
        more,
      )

      return answer
    },
    create: (values: C[K]['values'], more?: CallOptions) =>
      call('records.create', { objectKey, values }, more),
    update: async (
      id: string,
      values: Partial<C[K]['values']>,
      more?: CallOptions & {
        expected?: ExpectedFor<C[K]['record']>
      },
    ) => {
      const expected = expectedFields.optional().safeParse(more?.expected)

      if (!expected.success) {
        throw new SpoolsError(
          400,
          'invalid_input',
          'Supply a nonempty snapshot of stored scalar fields.',
        )
      }

      return call('records.update', { objectKey, id, values, expected: expected.data }, more)
    },
    delete: (id: string, more?: CallOptions) => call('records.delete', { objectKey, id }, more),
  })

  const madeFor: MadeFor<C> = {}

  return { ...madeFor, ask, call, records }
}

/** What `records.get` answers, with the record as its object's type. */
export type RecordAnswer<R> = Omit<AnswerOf<'records.get'>, 'record'> & { record: R | null }

/** What `records.list` answers, with its rows as their object's type. */
export type ListAnswer<R> = Omit<AnswerOf<'records.list'>, 'rows'> & { rows: Listed<R>[] }
