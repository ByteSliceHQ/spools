import { Effect, Layer } from 'effect'

import type { Env } from '../../../server/runtime/adapter'
import * as config from '../../../server/runtime/config'
import { type Cipher, Vault, type VaultAdapter, VaultError } from '../../../server/runtime/vault'
import { STAND_IN, standInCipher } from '../stand-in'

/**
 * Secrets encrypted with AES-256-GCM under a key from the environment: no
 * outside service.
 *
 *   VAULT_KEY        32 random bytes, base64. `openssl rand -base64 32`
 *   VAULT_OLD_KEYS   optional: keys VAULT_KEY replaced, comma-separated, still used to open what they sealed
 *
 * The key is as valuable as everything sealed with it: anyone who has it and a
 * copy of the database can read the stored tokens. CipherStash gives each value
 * its own key and keeps the root of them elsewhere; use it when that matters.
 *
 * A production server does not start without VAULT_KEY. Anywhere else a
 * stand-in seals instead (../stand-in.ts), with a key that is in the source, so
 * a Spool can be worked on before it has a key. It protects nothing, and says so.
 *
 * Sealed values are `v1.<key id>.<nonce>.<ciphertext>`, base64url. A fresh
 * 96-bit nonce is drawn for each value, and the version and key id are
 * authenticated with it, so neither can be swapped.
 */

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'))

type Key = { id: string; key: CryptoKey }

/** What is wrong with something given as a key that isn't one. */
const NOT_A_KEY = 'must be 32 random bytes, base64 (openssl rand -base64 32)'

const rawKey = (encoded: string) => new Uint8Array(Buffer.from(encoded.trim(), 'base64'))

/** What is wrong with a value given as VAULT_KEY, or null. Never repeats the value. */
const keyProblem = (encoded: string): string | null =>
  rawKey(encoded).byteLength === 32 ? null : `VAULT_KEY ${NOT_A_KEY}`

/** A key from its base64 form, or null when it isn't one (`NOT_A_KEY`). The id is a hash, so it says nothing about the key. */
async function importKey(encoded: string): Promise<Key | null> {
  const raw = rawKey(encoded)

  if (raw.byteLength !== 32) {
    return null
  }

  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw))
  return {
    id: b64url(digest.slice(0, 6)),
    key: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']),
  }
}

const associated = (id: string) => new TextEncoder().encode(`spools-vault.v1.${id}`)

/** The cipher for a current key and any it replaced. Exported for tests. */
export async function aesCipher(current: string, old: readonly string[] = []): Promise<Cipher> {
  const main = await importKey(current)

  if (!main) {
    throw new VaultError({ message: `VAULT_KEY ${NOT_A_KEY}` })
  }

  const keys = new Map([[main.id, main.key]])

  for (const encoded of old) {
    const key = await importKey(encoded)

    if (!key) {
      throw new VaultError({ message: `VAULT_OLD_KEYS: each ${NOT_A_KEY}` })
    }

    keys.set(key.id, key.key)
  }

  return {
    async encrypt(plaintext) {
      const iv = crypto.getRandomValues(new Uint8Array(12))

      const sealed = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: associated(main.id) },
        main.key,
        new TextEncoder().encode(plaintext),
      )

      return `v1.${main.id}.${b64url(iv)}.${b64url(new Uint8Array(sealed))}`
    },
    async decrypt(ciphertext) {
      if (ciphertext.startsWith(STAND_IN)) {
        throw new VaultError({
          message:
            'Stored secret was sealed by the development stand-in, which a server with a vault key does not open',
        })
      }

      const [version, id, iv, sealed, ...rest] = ciphertext.split('.')

      if (version !== 'v1' || !id || !iv || !sealed || rest.length > 0) {
        throw new VaultError({ message: 'Stored secret is not one this vault sealed' })
      }

      const key = keys.get(id)

      if (!key) {
        throw new VaultError({
          message: 'Stored secret was sealed with a key this Spool no longer has (VAULT_OLD_KEYS)',
        })
      }

      try {
        const opened = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: bytesOf(iv), additionalData: associated(id) },
          key,
          bytesOf(sealed),
        )

        return new TextDecoder().decode(opened)
      } catch {
        throw new VaultError({
          message: 'Stored secret could not be opened: it was changed, or the key is wrong',
        })
      }
    },
  }
}

const NOT_SET_UP =
  "The vault has no key, so secrets can't be stored. Set VAULT_KEY (openssl rand -base64 32)."

const STANDING_IN =
  'VAULT_KEY is not set, so a development key that is in the source seals secrets: it protects nothing, and a production server does not start this way'

const production = (env: Env) => env['NODE_ENV'] === 'production'

/** Which cipher this environment gets: AES under VAULT_KEY, the stand-in outside production, or none. */
export const aesVaultFor = (env: Env): 'aes' | 'stand-in' | 'none' => {
  if (env['VAULT_KEY']) {
    return 'aes'
  }

  return production(env) ? 'none' : 'stand-in'
}

const starting = (cause: unknown) =>
  cause instanceof VaultError ? cause : new VaultError({ message: 'Could not set up encryption' })

/** Set up the first time a secret is sealed or opened, and again when the keys change. */
export const aes = (): VaultAdapter => ({
  id: 'aes',
  label: 'The vault',
  requires:
    process.env['NODE_ENV'] === 'production' ? [{ name: 'VAULT_KEY', check: keyProblem }] : [],
  features: [
    {
      name: 'Encryption of stored secrets (AES)',
      vars: [],
      check: (env) => {
        const which = aesVaultFor(env)

        if (which === 'aes') {
          return keyProblem(env['VAULT_KEY'] ?? '')
        }

        return which === 'stand-in' ? STANDING_IN : NOT_SET_UP
      },
    },
  ],
  layer: Layer.sync(Vault, () => {
    let ready: { keys: string; cipher: Promise<Cipher> } | undefined

    const cipher = Effect.gen(function* () {
      const env = yield* config.environment
      const which = aesVaultFor(env)

      if (which === 'none') {
        return yield* new VaultError({ message: NOT_SET_UP })
      }

      if (which === 'stand-in') {
        return standInCipher
      }

      const current = env['VAULT_KEY'] ?? ''
      const old = (env['VAULT_OLD_KEYS'] ?? '').split(',').filter((k) => k.trim())
      const keys = [current, ...old].join(',')

      if (ready?.keys !== keys) {
        ready = { keys, cipher: aesCipher(current, old) }
      }

      const started = ready.cipher
      return yield* Effect.tryPromise({ try: () => started, catch: starting })
    })

    return Vault.make({
      cipher,
      service: 'The vault',
      problem: Effect.map(config.environment, (env) => {
        const which = aesVaultFor(env)

        if (which === 'aes') {
          return keyProblem(env['VAULT_KEY'] ?? '')
        }

        return which === 'none' ? 'The vault has no key (VAULT_KEY)' : null
      }),
    })
  }),
})
