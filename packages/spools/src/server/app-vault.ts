import { Effect } from 'effect'
import { z } from 'zod'

import { Invalid } from './runtime/errors'
import { Vault, VaultError } from './runtime/vault'

/**
 * The vault for an app's own secrets (`sealText`, `openText` in
 * `@swirls/spools/extensions`): text sealed for an owner the app names, such
 * as `propertyRecords:<id>:gateCode`. Sealed in this process before it is
 * stored, so a copy of the database alone reads nothing.
 *
 * - An app's owner is kept apart from the framework's: it is sealed as
 *   `app:<owner>`, so no app value opens as one of the framework's secrets (a
 *   teammate's OAuth tokens, a kept answer) and none of those opens here.
 * - Without a vault (or with one that can't seal) nothing is sealed: there is
 *   no plaintext fallback, and `vaultProblem` says why.
 * - Opening takes only a value sealed by `sealText` for that same owner: text
 *   stored in the clear, a value sealed for another owner, or one sealed before
 *   secrets were tied to an owner, is refused.
 */

/** Owners an app names are this long at most, and never empty. */
const OWNER = z.string().trim().min(1).max(500)

const appOwner = (owner: string) =>
  OWNER.safeParse(owner).success
    ? Effect.succeed(`app:${owner}`)
    : Effect.fail(
        new Invalid({ message: 'Name what the value is sealed for: 1 to 500 characters.' }),
      )

/** Seal `text` for `owner`. Fails (`VaultError`) when the Spool has no vault that can seal. */
export const sealText = Effect.fn('appVault.sealText')(function* (text: string, owner: string) {
  const vault = yield* Vault
  const problem = yield* vault.problem

  if (problem !== null) {
    return yield* new VaultError({ message: problem })
  }

  return yield* vault.seal(text, yield* appOwner(owner))
})

/** The text `sealText` sealed for `owner`. Anything else is refused (`VaultError`). */
export const openText = Effect.fn('appVault.openText')(function* (sealed: string, owner: string) {
  const vault = yield* Vault
  const opened = yield* vault.open(sealed, yield* appOwner(owner), z.string())

  // Only a value sealed for its owner: one that wasn't (text stored in the clear that happens to be
  // JSON, a value from before owners) says nothing about whose it is.
  return opened.bound
    ? opened.value
    : yield* new VaultError({ message: 'That value was not sealed for this owner' })
})

/** Why nothing can be sealed, in words for whoever runs the Spool, or null when the vault is ready. */
export const vaultProblem = Effect.flatMap(Vault, (vault) => vault.problem)
