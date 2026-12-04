import { type Cipher, VaultError } from '../../../server/runtime/vault'

/**
 * What stands in for CipherStash on a developer's machine and in tests, so a
 * Spool can be worked on before it has a workspace. It encrypts with a key that
 * is written here, in the source, so it protects nothing: anyone can open what
 * it sealed. A production server never uses it (server.ts).
 *
 * Sealed values are `dev.<nonce>.<ciphertext>`, base64url, which is how a
 * server with CipherStash knows one and says so rather than failing to read it.
 */

/** How a value sealed here begins. */
export const STAND_IN = 'dev.'

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'))
const associated = new TextEncoder().encode('spools-vault.dev')

let key: Promise<CryptoKey> | undefined

const standInKey = () => {
  key ??= crypto.subtle
    .digest('SHA-256', new TextEncoder().encode('spools development vault: not a secret'))
    .then((raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']))

  return key
}

export const standInCipher: Cipher = {
  async encrypt(plaintext) {
    const iv = crypto.getRandomValues(new Uint8Array(12))

    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: associated },
      await standInKey(),
      new TextEncoder().encode(plaintext),
    )

    return `${STAND_IN}${b64url(iv)}.${b64url(new Uint8Array(sealed))}`
  },
  async decrypt(ciphertext) {
    const [version, iv, sealed, ...rest] = ciphertext.split('.')

    if (version !== 'dev' || !iv || !sealed || rest.length > 0) {
      throw new VaultError({
        message:
          'Stored secret was not sealed on this machine: it needs the CipherStash workspace that sealed it (CS_* variables)',
      })
    }

    try {
      const opened = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bytesOf(iv), additionalData: associated },
        await standInKey(),
        bytesOf(sealed),
      )

      return new TextDecoder().decode(opened)
    } catch {
      throw new VaultError({ message: 'Stored secret could not be opened: it was changed' })
    }
  },
}
