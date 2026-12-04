import { describe, expect, test } from 'bun:test'

import { Layer } from 'effect'
import { z } from 'zod'

import { cipherOver, cipherstash, vaultFor } from '../../src/adapters/vault/cipherstash/server'
import { standInCipher } from '../../src/adapters/vault/cipherstash/stand-in'
import { environmentProblems } from '../../src/server/env'
import { httpLayer } from '../../src/server/runtime/http'
import { Vault, VaultError } from '../../src/server/runtime/vault'
import { spool } from '../../src/server/spool'
import { testRuntime, withEnv } from '../../src/testing/run'

describe('the development stand-in', () => {
  test('opens what it sealed, and what is stored does not show the secret', async () => {
    const secret = JSON.stringify({ accessToken: 'ya29.secret' })
    const sealed = await standInCipher.encrypt(secret)
    expect(sealed).not.toContain('ya29')
    expect(sealed).toMatch(/^dev\.[\w-]{16}\.[\w-]+$/)
    expect(await standInCipher.decrypt(sealed)).toBe(secret)
  })

  test('the same value is never sealed the same way twice', async () => {
    const sealed = await Promise.all(
      Array.from({ length: 50 }, () => standInCipher.encrypt('same')),
    )

    expect(new Set(sealed).size).toBe(50)
  })

  test('a change to any part is refused', async () => {
    const sealed = await standInCipher.encrypt('secret')
    const parts = sealed.split('.')

    const flipped = (i: number) => {
      const bytes = Buffer.from(parts[i] ?? '', 'base64url')
      bytes[0] = (bytes[0] ?? 0) ^ 1
      return parts.map((p, at) => (at === i ? bytes.toString('base64url') : p)).join('.')
    }

    for (const i of [1, 2]) {
      await expect(standInCipher.decrypt(flipped(i))).rejects.toBeInstanceOf(VaultError)
    }

    for (const odd of ['', '{}', 'v1.a.b.c', `${sealed}.x`, parts.slice(0, 2).join('.')]) {
      await expect(standInCipher.decrypt(odd)).rejects.toThrow('not sealed on this machine')
    }
  })
})

describe('CipherStash is the vault', () => {
  const credentials = {
    CS_WORKSPACE_CRN: 'crn:test',
    CS_CLIENT_ID: 'id',
    CS_CLIENT_KEY: 'key',
    CS_CLIENT_ACCESS_KEY: 'access',
  }

  test('with its credentials it is CipherStash, in production and out of it', () => {
    expect(vaultFor(credentials)).toBe('cipherstash')
    expect(vaultFor({ ...credentials, NODE_ENV: 'production' })).toBe('cipherstash')
  })

  test('without them the stand-in seals, but never in production', () => {
    expect(vaultFor({})).toBe('stand-in')
    expect(vaultFor({ NODE_ENV: 'test' })).toBe('stand-in')
    expect(vaultFor({ NODE_ENV: 'production' })).toBe('none')
    // Some of the four is none of them.
    expect(vaultFor({ CS_CLIENT_ID: 'id', NODE_ENV: 'production' })).toBe('none')
  })

  test('a production server is told which variables are missing, and does not start', () => {
    const saved = process.env['NODE_ENV']
    process.env['NODE_ENV'] = 'production'

    try {
      const requires = cipherstash().requires ?? []

      expect(environmentProblems(requires, { CS_CLIENT_ID: 'id' })).toEqual([
        'CS_WORKSPACE_CRN is not set',
        'CS_CLIENT_KEY is not set',
        'CS_CLIENT_ACCESS_KEY is not set',
      ])

      expect(environmentProblems(requires, credentials)).toEqual([])
    } finally {
      process.env['NODE_ENV'] = saved
    }
  })

  const runtimeWith = (env: Record<string, string>) => {
    const saved = { ...process.env }

    for (const name of Object.keys(credentials)) {
      delete process.env[name]
    }

    Object.assign(process.env, env)

    const rt = testRuntime(
      cipherstash().layer.pipe(
        Layer.provide(spool().database.layer),
        Layer.provide(httpLayer()),
        Layer.provide(withEnv({})),
      ),
    )

    return {
      rt,
      async restore() {
        await rt.dispose()

        for (const name of [...Object.keys(credentials), 'NODE_ENV']) {
          if (saved[name] === undefined) {
            delete process.env[name]
          } else {
            process.env[name] = saved[name]
          }
        }
      },
    }
  }

  test('in production without credentials nothing is sealed, and it says what to set', async () => {
    const world = runtimeWith({ NODE_ENV: 'production' })

    try {
      expect(await world.rt.runPromise(Vault.use((v) => v.problem))).toContain('CS_* variables')

      await expect(
        world.rt.runPromise(Vault.use((v) => v.seal({ token: 'x' }, 'row 1'))),
      ).rejects.toThrow('CS_WORKSPACE_CRN')
    } finally {
      await world.restore()
    }
  })

  test("on a developer's machine the stand-in seals and opens", async () => {
    const world = runtimeWith({ NODE_ENV: 'development' })

    try {
      expect(await world.rt.runPromise(Vault.use((v) => v.problem))).toBeNull()
      const sealed = await world.rt.runPromise(Vault.use((v) => v.seal({ token: 'x' }, 'row 1')))
      const Token = z.object({ token: z.string() })
      expect(sealed.startsWith('dev.')).toBe(true)

      expect(await world.rt.runPromise(Vault.use((v) => v.open(sealed, 'row 1', Token)))).toEqual({
        value: { token: 'x' },
        bound: true,
      })
    } finally {
      await world.restore()
    }
  })

  test('a server with CipherStash does not open what the stand-in sealed', async () => {
    const client = {
      encrypt: async () => ({ data: {} }),
      decrypt: async () => ({ data: 'never asked' }),
    }

    const cipher = cipherOver(client, { table: null, column: null })

    await expect(cipher.decrypt(await standInCipher.encrypt('secret'))).rejects.toThrow(
      'sealed by the development stand-in',
    )
  })
})

test('a Spool with no vault stores no secrets', async () => {
  const rt = testRuntime(Vault.none)
  expect(await rt.runPromise(Vault.use((v) => v.problem))).toContain('No vault')

  await expect(rt.runPromise(Vault.use((v) => v.seal('x', 'row')))).rejects.toBeInstanceOf(
    VaultError,
  )

  await rt.dispose()
})

describe('a secret and its owner', () => {
  const Token = z.object({ token: z.string() })

  const vault = async () => {
    const cipher = standInCipher
    const rt = testRuntime(Vault.layerTest(cipher))
    return { cipher, rt }
  }

  test('a secret sealed for one row is refused for any other', async () => {
    const { rt } = await vault()

    try {
      const sealed = await rt.runPromise(Vault.use((v) => v.seal({ token: 'ada' }, "ada's row")))

      // Someone who can write to the database copies Ada's sealed tokens onto a row of their own.
      await expect(
        rt.runPromise(Vault.use((v) => v.open(sealed, "mallory's row", Token))),
      ).rejects.toThrow('belongs to something else')

      expect(await rt.runPromise(Vault.use((v) => v.open(sealed, "ada's row", Token)))).toEqual({
        value: { token: 'ada' },
        bound: true,
      })
    } finally {
      await rt.dispose()
    }
  })

  test('the owner is encrypted with the secret, not stored beside it', async () => {
    const { rt } = await vault()

    try {
      const sealed = await rt.runPromise(Vault.use((v) => v.seal({ token: 'x' }, 'row-for-ada')))
      expect(sealed).not.toContain('row-for-ada')
    } finally {
      await rt.dispose()
    }
  })

  test('a secret sealed before owners is opened, and said to be tied to nothing', async () => {
    const { cipher, rt } = await vault()

    try {
      const old = await cipher.encrypt(JSON.stringify({ token: 'from before' }))

      expect(await rt.runPromise(Vault.use((v) => v.open(old, 'any row', Token)))).toEqual({
        value: { token: 'from before' },
        bound: false,
      })
    } finally {
      await rt.dispose()
    }
  })

  test('a secret that is not the shape expected is refused', async () => {
    const { rt } = await vault()

    try {
      const sealed = await rt.runPromise(Vault.use((v) => v.seal({ other: 1 }, 'row')))

      await expect(rt.runPromise(Vault.use((v) => v.open(sealed, 'row', Token)))).rejects.toThrow(
        'not what was expected',
      )
    } finally {
      await rt.dispose()
    }
  })
})
