import { Schema } from 'effect'

/**
 * The signing keys a Clerk instance uses, as far as this server knows them,
 * for checking portal tokens without letting a stranger make it call out.
 *
 * Clerk's SDK checks a token's signature against the instance's keys, and
 * fetches them from Clerk for a key id (`kid`) it hasn't seen. A token anyone
 * makes up can name any `kid`, so a flood of made-up tokens would be a flood of
 * calls to Clerk on the instance's secret key. Here a token whose `kid` isn't
 * among the keys known is refused before the SDK is asked, and the keys are
 * fetched again at most once every `refreshMs` (shared by every request waiting
 * on it), so a key Clerk has just rotated in is picked up within that time and
 * made-up ones cost one call a refresh at most.
 */

const header = Schema.Struct({ kid: Schema.optional(Schema.String) })
const decodeHeader = Schema.decodeUnknownOption(Schema.fromJsonString(header))

/** The key id a JWT's header names, or null for anything that isn't one. */
export function kidOf(token: string): string | null {
  const [first] = token.split('.')

  if (!first || token.split('.').length !== 3) {
    return null
  }

  const json = Buffer.from(first, 'base64url').toString('utf8')
  const parsed = decodeHeader(json)
  return parsed._tag === 'Some' ? (parsed.value.kid ?? null) : null
}

export type Keyring = {
  /** Whether `kid` is one of the instance's keys: asks Clerk again only when it may. */
  readonly knows: (kid: string) => Promise<boolean>
}

export function keyring(
  fetchKids: () => Promise<readonly string[]>,
  options: { readonly refreshMs?: number; readonly now?: () => number } = {},
): Keyring {
  const refreshMs = options.refreshMs ?? 60_000
  const now = options.now ?? Date.now
  let known = new Set<string>()
  let fetchedAt = Number.NEGATIVE_INFINITY
  let fetching: Promise<void> | null = null

  const refresh = (): Promise<void> => {
    fetching ??= fetchKids()
      .then((kids) => {
        known = new Set(kids)
      })
      // A Clerk that can't be asked: the keys known stay, and it is asked again after the wait.
      .catch(() => undefined)
      .finally(() => {
        fetchedAt = now()
        fetching = null
      })

    return fetching
  }

  return {
    knows: async (kid) => {
      if (known.has(kid)) {
        return true
      }

      if (now() - fetchedAt < refreshMs && !fetching) {
        return false
      }

      await refresh()
      return known.has(kid)
    },
  }
}
