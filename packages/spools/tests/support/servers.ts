import { Effect, Layer, ManagedRuntime } from 'effect'
import type { HttpClient } from 'effect/http'

import { httpLayer } from '../../src/server/runtime/http'
import { spool } from '../../src/server/spool'
import type { Store } from '../../src/server/store/store'

/**
 * Servers of the test's own on the Spool's database: each a runtime with its
 * own store, and so on a Postgres a connection pool of its own, as each
 * instance of a deployment has. What they run at once meets only in the
 * database, so a test of a claim or a limit that must hold across servers runs
 * its copies on these. On PGlite they share its one connection and take turns.
 */
export type Server<R> = ManagedRuntime.ManagedRuntime<R | Store, never>

export function servers<R>(
  count: number,
  services: Layer.Layer<R, never, Store | HttpClient.HttpClient>,
): Server<R>[] {
  return Array.from({ length: count }, () =>
    ManagedRuntime.make(
      services.pipe(Layer.provideMerge(spool().database.layer), Layer.provideMerge(httpLayer())),
      // A memo map of its own: nothing, the store's pool included, is shared with another server.
      { memoMap: Layer.makeMemoMapUnsafe() },
    ),
  )
}

/** Runs the program on every server at once, `each` times on each, and gives back every exit. */
export async function onAll<A, E, R>(
  running: readonly Server<R>[],
  program: Effect.Effect<A, E, R | Store>,
  each = 1,
) {
  return await Promise.all(
    running.flatMap((server) =>
      Array.from({ length: each }, () => server.runPromise(Effect.exit(program))),
    ),
  )
}

/** Lets go of the servers' pools. */
export const shutDown = async <R>(running: readonly Server<R>[]) => {
  await Promise.all(running.map((server) => server.dispose()))
}
