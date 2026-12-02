import { Predicate, Schema } from 'effect'

/**
 * The signing keys a Clerk instance uses, as far as this server knows them,
 * for checking tokens (`verifyToken`) without letting a stranger make it call out.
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

/** The keys themselves too, by id: for checking a token against one without the SDK fetching it. */
export type KeyringOf<Key> = Keyring & {
  /** The key `kid` names, or null when the instance has none by that id (as far as may be asked). */
  readonly keyFor: (kid: string) => Promise<Key | null>
}

export function keyring<Key = true>(
  fetchKeys: () => Promise<Iterable<string | readonly [string, Key]>>,
  options: {
    readonly refreshMs?: number
    /** How long keys known are trusted before they are fetched again on the next use (a removed key goes). */
    readonly maxAgeMs?: number
    readonly now?: () => number
  } = {},
): KeyringOf<Key> {
  const refreshMs = options.refreshMs ?? 60_000
  const maxAgeMs = options.maxAgeMs ?? 3_600_000
  const now = options.now ?? Date.now
  let known = new Map<string, Key | true>()
  let fetchedAt = Number.NEGATIVE_INFINITY
  let fetching: Promise<void> | null = null

  // One fetch at a time, whoever asks: every request waiting on it shares it.
  const refresh = (): Promise<void> => {
    fetching ??= fetchKeys()
      .then((keys) => {
        const next = new Map<string, Key | true>()

        for (const entry of keys) {
          if (Predicate.isString(entry)) {
            next.set(entry, true)
          } else {
            next.set(entry[0], entry[1])
          }
        }

        known = next
      })
      // A Clerk that can't be asked: the keys known stay, and it is asked again after the wait.
      .catch(() => undefined)
      .finally(() => {
        fetchedAt = now()
        fetching = null
      })

    return fetching
  }

  const lookup = async (kid: string): Promise<Key | true | null> => {
    const stale = now() - fetchedAt >= maxAgeMs

    if (known.has(kid) && !stale) {
      return known.get(kid) ?? null
    }

    if (now() - fetchedAt < refreshMs && !fetching) {
      return known.get(kid) ?? null
    }

    await refresh()
    return known.get(kid) ?? null
  }

  return {
    knows: async (kid) => (await lookup(kid)) !== null,
    keyFor: async (kid) => {
      const key = await lookup(kid)
      return key === null || key === true ? null : key
    },
  }
}
