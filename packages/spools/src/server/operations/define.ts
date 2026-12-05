import { z } from 'zod'

import type { Feature } from '../../core/features'
import type { Program } from '../runtime/boundary'
import type { StaffError } from '../runtime/errors'
import type { StaffUser } from '../users'

/**
 * An operation: one thing the Spool does for whoever asks, defined once. Its
 * name, what it takes, who may ask and the program that answers are all here,
 * and every way in is made from it: the HTTP API (src/server/http.ts), an app's
 * own server functions (`staffHandler`) and calls from the server's own code
 * (src/server/api.ts). So a rule that holds for one way
 * in holds for all of them, and none of them has a door the others lack.
 *
 * An operation never checks who is asking: the boundary does, before `run`
 * (runtime/boundary.ts). `staff` operations are given the signed-in teammate
 * and run in their record scopes and with their roles' access. `open`
 * operations answer anyone, signed in or not, and nothing staff-only belongs
 * in one.
 */

/** Whether an operation only reads. A read may be asked for with GET over HTTP; a write never. */
export type Kind = 'read' | 'write'

type Described<N extends string, S extends z.ZodType> = {
  /** Its name everywhere: the HTTP path, the client's method, the span. `area.verb`. */
  readonly name: N
  readonly kind: Kind
  /** One line for the reference: what it does, as a sentence. */
  readonly summary: string
  /** What it takes. Every way in parses with this before `run`. */
  readonly input: S
  /**
   * What it answers, for the API's own description (answers.ts). Said for the
   * operations a front end is built on; the answer itself is never parsed with it.
   */
  readonly answer?: z.ZodType | undefined
  /**
   * The built-in feature it is part of (src/core/features.ts). A Spool without that feature's
   * module has no such operation: the HTTP API answers 404 and lists it nowhere.
   */
  readonly feature?: Feature | undefined
  /** Headers its answer carries (`Cache-Control`, for answers no cache may keep). */
  readonly headers?: Readonly<Record<string, string>> | undefined
}

/** An operation for signed-in teammates. */
export type StaffOperation<
  N extends string,
  S extends z.ZodType,
  A,
  E extends StaffError,
> = Described<N, S> & {
  readonly access: 'staff'
  // A method, so that operations of every input fit `AnyOperation`.
  run(this: void, input: { data: z.output<S>; user: StaffUser }): Program<A, E>
}

/** An operation that answers anyone. */
export type OpenOperation<
  N extends string,
  S extends z.ZodType,
  A,
  E extends StaffError,
> = Described<N, S> & {
  readonly access: 'open'
  run(this: void, input: { data: z.output<S> }): Program<A, E>
}

/** Any operation, whatever it takes and answers. */
export type AnyOperation =
  | StaffOperation<string, z.ZodType, unknown, StaffError>
  | OpenOperation<string, z.ZodType, unknown, StaffError>

/** What an operation with no input takes: nothing. */
export const nothing = z.void()

/** These answers hold people's names and messages: no browser, proxy or CDN may keep a copy. */
export const neverStore = { 'Cache-Control': 'private, no-store' }

/** An operation for signed-in teammates: `run` is given the validated `data` and the `user`. */
export const staff = <const N extends string, S extends z.ZodType, A, E extends StaffError>(
  name: N,
  spec: Omit<StaffOperation<N, S, A, E>, 'name' | 'access'>,
): StaffOperation<N, S, A, E> => ({ name, access: 'staff', ...spec })

/** An operation that also answers signed-out callers. Nothing staff-only belongs here. */
export const open = <const N extends string, S extends z.ZodType, A, E extends StaffError>(
  name: N,
  spec: Omit<OpenOperation<N, S, A, E>, 'name' | 'access'>,
): OpenOperation<N, S, A, E> => ({ name, access: 'open', ...spec })
