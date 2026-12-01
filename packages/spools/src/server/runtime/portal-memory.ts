import { Clock, Context, Deferred, Effect, Exit, Layer } from 'effect'

/**
 * What portals keep in this server's memory (src/server/portals.ts): who a
 * sign-in id is, and which misconfigurations have been logged. A service, so
 * each runtime has its own and a test starts with none.
 */

/** A person the sign-in provider still knows, as a portal reads them. */
export type Identity = {
  readonly email: string | null
  readonly roles: readonly string[]
  /** What the provider holds about the login that only the business sets (`AuthUser.claims`). */
  readonly claims: Readonly<Record<string, string>>
}

/** How long an identity is kept, a failed lookup, and how many are kept at most. */
export const IDENTITY_TTL_MS = 60_000
export const IDENTITY_FAILURE_TTL_MS = 5_000
export const IDENTITY_CACHE_MAX = 500

/**
 * What portals keep in this server's memory: who a sign-in id is (a minute;
 * a failure a few seconds; at most `IDENTITY_CACHE_MAX`, the oldest dropped;
 * two lookups of one id at once share one), and which misconfigurations have
 * been logged. Each runtime makes its own, so a test starts with none.
 */
export class PortalMemory extends Context.Service<
  PortalMemory,
  {
    readonly identity: <E, R>(
      userId: string,
      load: Effect.Effect<Identity | null, E, R>,
    ) => Effect.Effect<Identity | null, never, R>
    /** Logs a line once per server instance: a misconfiguration says so, without filling the log. */
    readonly sayOnce: (line: string) => Effect.Effect<void>
  }
>()('spools/PortalMemory') {
  static readonly layer = Layer.sync(PortalMemory, () => {
    const entries = new Map<string, { value: Identity | null; expires: number }>()
    const pending = new Map<string, Deferred.Deferred<Identity | null>>()
    const said = new Set<string>()

    const keep = (userId: string, value: Identity | null, now: number) => {
      entries.delete(userId)

      entries.set(userId, {
        value,
        expires: now + (value === null ? IDENTITY_FAILURE_TTL_MS : IDENTITY_TTL_MS),
      })

      while (entries.size > IDENTITY_CACHE_MAX) {
        const first = entries.keys().next()

        if (first.done) {
          break
        }

        entries.delete(first.value)
      }
    }

    return PortalMemory.of({
      identity: <E, R>(userId: string, load: Effect.Effect<Identity | null, E, R>) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const hit = entries.get(userId)

          if (hit && hit.expires > now) {
            return hit.value
          }

          const inFlight = pending.get(userId)

          if (inFlight) {
            return yield* Deferred.await(inFlight)
          }

          const shared = yield* Deferred.make<Identity | null>()
          pending.set(userId, shared)

          // A lookup that fails is no identity (kept a few seconds); one that is interrupted is
          // kept by nobody, and whoever was waiting for it is told no identity, once.
          const value = yield* load.pipe(
            Effect.orElseSucceed(() => null),
            Effect.tap((found) =>
              Effect.flatMap(Clock.currentTimeMillis, (at) =>
                Effect.sync(() => keep(userId, found, at)),
              ),
            ),
            Effect.onExit((exit) =>
              Effect.andThen(
                Effect.sync(() => pending.delete(userId)),
                Deferred.succeed(shared, Exit.isSuccess(exit) ? exit.value : null),
              ),
            ),
          )

          return value
        }),
      sayOnce: (line) =>
        Effect.suspend(() => {
          if (said.has(line)) {
            return Effect.void
          }

          said.add(line)
          return Effect.logError(line)
        }),
    })
  })
}
