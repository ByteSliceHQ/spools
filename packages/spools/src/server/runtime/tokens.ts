import { Context, Effect, Layer, Predicate } from 'effect'

/**
 * Checking a sign-in token someone else's front end forwards: the second half
 * of an auth adapter, for portals (docs/portals.md). A portal's front end
 * sends each person's own token as `Authorization: Bearer <token>`, and the
 * server asks the sign-in provider which person it was issued to.
 *
 * Optional: an adapter that can't check a token soundly has none, and a Spool
 * with `portals` in its config then refuses to start (spool.ts).
 */

export type VerifyOptions = {
  /**
   * The origins of the front ends whose tokens are taken (a token's `azp`). Empty
   * means any front end of the sign-in provider's, which only development allows:
   * the boundary refuses every request before asking when production has none.
   */
  readonly authorizedParties: readonly string[]
}

export class Tokens extends Context.Service<
  Tokens,
  {
    /**
     * The user id a token was issued to, or null: expired, forged, for another
     * instance, from a front end not among `authorizedParties`, or the provider
     * couldn't be asked. Never fails: whoever calls is told no more than a bad
     * token would tell them, and the adapter logs why.
     */
    readonly verify: (token: string, options: VerifyOptions) => Effect.Effect<string | null>
  }
>()('spools/Tokens') {
  /** A Spool whose auth adapter can't check a token: every token proves nothing. */
  static readonly none = Layer.succeed(Tokens, Tokens.of({ verify: () => Effect.succeed(null) }))

  /**
   * Tokens a test hands out: each maps to the user id it was issued to, and
   * anything else proves nothing. With `parties`, a token is only good for a
   * front end among the ones it names, as a real one's `azp` would be.
   */
  static readonly layerTest = (
    tokens: Readonly<Record<string, string | { userId: string; parties: readonly string[] }>>,
  ) =>
    Layer.succeed(
      Tokens,
      Tokens.of({
        verify: (token, { authorizedParties }) =>
          Effect.sync(() => {
            const issued = Object.hasOwn(tokens, token) ? tokens[token] : undefined

            if (issued === undefined) {
              return null
            }

            if (Predicate.isString(issued)) {
              return issued
            }

            const fits =
              authorizedParties.length === 0 ||
              issued.parties.some((party) => authorizedParties.includes(party))

            return fits ? issued.userId : null
          }),
      }),
    )
}
