import { describe, expect, test } from 'bun:test'

import { Layer } from 'effect'
import { z } from 'zod'

import { aes, aesCipher, aesVaultFor } from '../../src/adapters/vault/aes/server'
import { standInCipher } from '../../src/adapters/vault/stand-in'
import { environmentProblems } from '../../src/server/env'
import { httpLayer } from '../../src/server/runtime/http'
import { Vault, VaultError } from '../../src/server/runtime/vault'
import { spool } from '../../src/server/spool'
import { testRuntime, withEnv } from '../../src/testing/run'

const key = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')

describe('the AES vault', () => {
  test('opens what it sealed, and what is stored gives nothing away', async () => {
    const cipher = await aesCipher(key())
    const secret = JSON.stringify({ accessToken: 'ya29.secret' })
    const sealed = await cipher.encrypt(secret)
    expect(sealed).not.toContain('ya29')
    expect(sealed).toMatch(/^v1\.[\w-]{8}\.[\w-]{16}\.[\w-]+$/)
    expect(await cipher.decrypt(sealed)).toBe(secret)
  })

  test('the same value is never sealed the same way twice', async () => {
    const cipher = await aesCipher(key())
    const sealed = await Promise.all(Array.from({ length: 50 }, () => cipher.encrypt('same')))
    expect(new Set(sealed).size).toBe(50)
    expect(new Set(sealed.map((s) => s.split('.')[2])).size).toBe(50)
  })

  test('a change to any part is refused', async () => {
    const cipher = await aesCipher(key())
    const sealed = await cipher.encrypt('secret')
    const parts = sealed.split('.')

    const flipped = (i: number) => {
      const bytes = Buffer.from(parts[i] ?? '', 'base64url')
      bytes[0] = (bytes[0] ?? 0) ^ 1
      return parts.map((p, at) => (at === i ? bytes.toString('base64url') : p)).join('.')
    }

    for (const i of [1, 2, 3]) {
      await expect(cipher.decrypt(flipped(i))).rejects.toBeInstanceOf(VaultError)
    }

    for (const odd of ['', '{}', 'v2.a.b.c', `${sealed}.x`, parts.slice(0, 3).join('.')]) {
      await expect(cipher.decrypt(odd)).rejects.toThrow('not one this vault sealed')
    }
  })

  test("another key can't open it; a replaced key still can when it is kept", async () => {
    const [first, second] = [key(), key()]
    const sealed = await (await aesCipher(first)).encrypt('secret')
    await expect((await aesCipher(second)).decrypt(sealed)).rejects.toThrow('no longer has')
    const rotated = await aesCipher(second, [first])
    expect(await rotated.decrypt(sealed)).toBe('secret')
    // New values are sealed with the new key.
    expect((await rotated.encrypt('secret')).split('.')[1]).not.toBe(sealed.split('.')[1])
  })

  test("a key that isn't 32 bytes is refused, without being repeated in the message", async () => {
    for (const bad of ['short', Buffer.alloc(16).toString('base64'), 'not base64 at all !!']) {
      const refusal = aesCipher(bad)
      await expect(refusal).rejects.toThrow('VAULT_KEY must be 32 random bytes')
      await expect(refusal).rejects.not.toThrow(bad)
    }
  })

  test('what the development stand-in sealed is not opened with a real key', async () => {
    const cipher = await aesCipher(key())

    await expect(cipher.decrypt(await standInCipher.encrypt('secret'))).rejects.toThrow(
      'sealed by the development stand-in',
    )
  })
})

describe('which cipher an environment gets', () => {
  test('AES with a key, the stand-in without one, and nothing in production without one', () => {
    expect(aesVaultFor({ VAULT_KEY: key() })).toBe('aes')
    expect(aesVaultFor({ VAULT_KEY: key(), NODE_ENV: 'production' })).toBe('aes')
    expect(aesVaultFor({})).toBe('stand-in')
    expect(aesVaultFor({ NODE_ENV: 'test' })).toBe('stand-in')
    expect(aesVaultFor({ NODE_ENV: 'production' })).toBe('none')
  })

  test('a production server is told the key is missing or malformed, and does not start', () => {
    const saved = process.env['NODE_ENV']
    process.env['NODE_ENV'] = 'production'

    try {
      const requires = aes().requires ?? []
      expect(environmentProblems(requires, {})).toEqual(['VAULT_KEY is not set'])
      expect(environmentProblems(requires, { VAULT_KEY: key() })).toEqual([])

      const [problem, ...rest] = environmentProblems(requires, { VAULT_KEY: 'short' })
      expect(rest).toEqual([])
      expect(problem).toContain('32 random bytes')
    } finally {
      process.env['NODE_ENV'] = saved
    }
  })

  const names = ['VAULT_KEY', 'VAULT_OLD_KEYS', 'NODE_ENV']

  const runtimeWith = (env: Record<string, string>) => {
    const saved = { ...process.env }

    for (const name of names) {
      delete process.env[name]
    }

    Object.assign(process.env, env)

    const rt = testRuntime(
      aes().layer.pipe(
        Layer.provide(spool().database.layer),
        Layer.provide(httpLayer()),
        Layer.provide(withEnv({})),
      ),
    )

    return {
      rt,
      async restore() {
        await rt.dispose()

        for (const name of names) {
          if (saved[name] === undefined) {
            delete process.env[name]
          } else {
            process.env[name] = saved[name]
          }
        }
      },
    }
  }

  const Token = z.object({ token: z.string() })

  test('in production without a key nothing is sealed, and it says what to set', async () => {
    const world = runtimeWith({ NODE_ENV: 'production' })

    try {
      expect(await world.rt.runPromise(Vault.use((v) => v.problem))).toContain('VAULT_KEY')

      await expect(
        world.rt.runPromise(Vault.use((v) => v.seal({ token: 'x' }, 'row 1'))),
      ).rejects.toThrow('Set VAULT_KEY')
    } finally {
      await world.restore()
    }
  })

  test("on a developer's machine the stand-in seals until there is a key", async () => {
    const world = runtimeWith({ NODE_ENV: 'development' })

    try {
      expect(await world.rt.runPromise(Vault.use((v) => v.problem))).toBeNull()
      const early = await world.rt.runPromise(Vault.use((v) => v.seal({ token: 'x' }, 'row 1')))
      expect(early.startsWith('dev.')).toBe(true)

      process.env['VAULT_KEY'] = key()
      const sealed = await world.rt.runPromise(Vault.use((v) => v.seal({ token: 'x' }, 'row 1')))
      expect(sealed.startsWith('v1.')).toBe(true)

      expect(await world.rt.runPromise(Vault.use((v) => v.open(sealed, 'row 1', Token)))).toEqual({
        value: { token: 'x' },
        bound: true,
      })

      await expect(
        world.rt.runPromise(Vault.use((v) => v.open(early, 'row 1', Token))),
      ).rejects.toThrow('development stand-in')
    } finally {
      await world.restore()
    }
  })

  test('a replaced key listed in VAULT_OLD_KEYS still opens what it sealed', async () => {
    const [first, second] = [key(), key()]
    const world = runtimeWith({ NODE_ENV: 'production', VAULT_KEY: first })

    try {
      const sealed = await world.rt.runPromise(Vault.use((v) => v.seal({ token: 'x' }, 'row 1')))

      process.env['VAULT_KEY'] = second

      await expect(
        world.rt.runPromise(Vault.use((v) => v.open(sealed, 'row 1', Token))),
      ).rejects.toThrow('no longer has')

      process.env['VAULT_OLD_KEYS'] = first

      expect(await world.rt.runPromise(Vault.use((v) => v.open(sealed, 'row 1', Token)))).toEqual({
        value: { token: 'x' },
        bound: true,
      })
    } finally {
      await world.restore()
    }
  })
})
