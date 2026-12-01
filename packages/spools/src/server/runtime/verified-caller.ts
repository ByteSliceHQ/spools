/**
 * Callers for an app's idempotent writes (`idempotent` in
 * @swirls/spools/extensions): made only from identities the app has verified.
 * Pure, and a plain function: a bad part is a bug in the app's code, so it
 * throws at once rather than failing later.
 */

declare const verified: unique symbol

/**
 * A caller made from identities the app has verified (`verifiedCaller`): the
 * only caller `idempotent` takes, so a key is never kept under something a
 * request said of itself.
 */
export type VerifiedCaller = string & { readonly [verified]: true }

/** One part of a caller: 1 to 200 characters, with no `:` (the separator) and no space. */
const CALLER_PART = /^[^:\s]{1,200}$/

/** What `verifiedCaller` makes: a namespace and at least one id, joined by `:`. */
const VERIFIED_CALLER = /^[^:\s]{1,200}(?::[^:\s]{1,200})+$/

/** Whether text is shaped as `verifiedCaller` makes one: what `idempotent` checks at runtime too. */
export const isVerifiedCaller = (text: string): text is VerifiedCaller => VERIFIED_CALLER.test(text)

/**
 * A caller for `idempotent`, from a namespace of the app's (`"crew"`) and the
 * ids it has verified (a user id from `verifyToken`, a record of its own found
 * for it): `"crew:user_2x:rec_9"`. Throws for an empty part, or one holding the
 * separator `:` or a space, so two callers can never run together into one.
 */
export function verifiedCaller(
  namespace: string,
  ...verifiedIds: readonly [string, ...string[]]
): VerifiedCaller {
  const parts = [namespace, ...verifiedIds]
  const joined = parts.join(':')

  if (!parts.every((part) => CALLER_PART.test(part)) || !isVerifiedCaller(joined)) {
    throw new Error(
      'verifiedCaller takes a namespace and at least one verified id, each 1 to 200 characters with no ":" or space',
    )
  }

  return joined
}
