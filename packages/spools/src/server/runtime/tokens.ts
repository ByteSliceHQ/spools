import { Context, Effect, Layer, Predicate } from 'effect'

/**
 * Checking a sign-in token someone else's front end forwards: the second half
 * of an auth adapter, behind `verifyToken` (src/server/callers.ts). A front end
 * of the app's own sends each person's token as `Authorization: Bearer
 * <token>`, and the server asks which person it was issued to.
 *
 * Optional: an adapter that can't check a token soundly has none, and every
 * token then proves nothing.
 *
 * Its cost must be bounded whatever a stranger sends: `verify` may be called
 * for every bearer token an endpoint is sent, made-up ones included. It checks
 * locally (a signature against keys it holds) or against what it has cached,
 * and never calls out per token: a lookup a token can trigger (a key id it
 * hasn't seen, keys due again) happens at most once in a while, shared by
 * every caller (the Clerk adapter's keyring, which hands the key it holds to
 * Clerk's SDK so the SDK never fetches keys itself).
 */

export type VerifyOptions = {
  /**
   * The origins of the front ends whose tokens are taken (a token's `azp`). Empty
   * means any front end of the sign-in provider's, which only development allows:
   * `verifyToken` refuses every token before asking when production names none.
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
    /**
     * True when the tokens are this server's own sessions (Better Auth with
     * `bearer`): it signed each one for someone it signed in itself, so there
     * is no other front end's token to tell apart, and `authorizedParties` is
     * not read. `verifyToken` then takes a token in production with none named.
     */
    readonly own?: boolean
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
