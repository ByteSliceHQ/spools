import { Effect } from 'effect'
import { z } from 'zod'

import type { Feature } from '../core/features'
import { needFeature } from './features'
import type { OpenOperation, StaffOperation } from './operations/define'
import { forStaff } from './runtime/boundary'
import { Invalid, type StaffError } from './runtime/errors'

/**
 * Operations called from the server's own code, with no HTTP in between: a
 * route of the app's own, a script, a server-rendered page of a front end that
 * shares the process. The same operation the HTTP API answers
 * (src/server/operations), parsed and checked the same way:
 *
 *   const { record } = yield* callAs({ userId }, core.getRecord, { objectKey: 'contacts', id })
 *
 * `callAs` is the only way to run a staff operation here, and it takes a user
 * id and nothing else: whoever it names must be on the access list, and the
 * program runs in their record scopes and with their roles' access, exactly as
 * if they had asked themselves. Where the id comes from is the caller's to get
 * right: a session the auth adapter read, a token it verified, never the
 * request's own say-so.
 */

/** An operation of a built-in feature runs only in a Spool that has the feature. */
const present = (operation: { readonly feature?: Feature | undefined }) =>
  operation.feature === undefined ? Effect.void : needFeature(operation.feature)

const parsed = <S extends z.ZodType>(name: string, schema: S, input: z.input<S>) => {
  const result = schema.safeParse(input)

  return result.success
    ? Effect.succeed(result.data)
    : Effect.fail(new Invalid({ message: `${name}: ${z.prettifyError(result.error)}` }))
}

/** Runs a staff operation as the teammate with this user id, in the scope named if they hold it. */
export const callAs = <N extends string, S extends z.ZodType, A, E extends StaffError>(
  who: { readonly userId: string; readonly scope?: string | null | undefined },
  operation: StaffOperation<N, S, A, E>,
  input: z.input<S>,
) =>
  present(operation).pipe(
    Effect.andThen(parsed(operation.name, operation.input, input)),
    Effect.flatMap((data) =>
      forStaff(who.userId, who.scope, (user) => operation.run({ data, user })),
    ),
    Effect.withSpan(`api.${operation.name}`),
  )

/** Runs an operation that answers anyone. */
export const callOpen = <N extends string, S extends z.ZodType, A, E extends StaffError>(
  operation: OpenOperation<N, S, A, E>,
  input: z.input<S>,
) =>
  present(operation).pipe(
    Effect.andThen(parsed(operation.name, operation.input, input)),
    Effect.flatMap((data) => operation.run({ data })),
    Effect.withSpan(`api.${operation.name}`),
  )
