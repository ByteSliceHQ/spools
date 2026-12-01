import { beforeEach, expect, test } from 'bun:test'

import { Effect } from 'effect'

import * as api from '../../src/server/extension-api'
import { portalRoute } from '../../src/server/handlers'
import { Vault } from '../../src/server/runtime/vault'
import { run } from '../../src/testing/run'
import { describe } from './portal-keys'
import { crewRequest, installWorld, portalWorld, tokens } from './portal-world'

// An app's own secrets through the public vault API: sealed for an owner the app names, kept
// apart from the framework's, never in the clear, and not open to a portal member's request.

portalWorld()

/** A stand-in cipher whose ciphertext is not its plaintext, and that refuses anything else. */
const cipher = {
  encrypt: async (text: string) => `enc:${Buffer.from(text).toString('base64')}`,
  decrypt: async (text: string) => {
    if (!text.startsWith('enc:')) {
      throw new Error('not ciphertext')
    }

    return Buffer.from(text.slice(4), 'base64').toString()
  },
}

/** An identity cipher: what a careless store would hand back for text kept in the clear. */
const clear = { encrypt: async (text: string) => text, decrypt: async (text: string) => text }

beforeEach(async () => {
  await installWorld({ vault: Vault.layerTest(cipher) })
})

describe('the app vault', () => {
  test('seals text for an owner, and opens it for that owner only', async () => {
    const sealed = await api.sealText('Gate 4471', 'propertyRecords:1:gateCode')
    expect(sealed).not.toContain('4471')
    expect(await api.openText(sealed, 'propertyRecords:1:gateCode')).toBe('Gate 4471')
    await expect(api.openText(sealed, 'propertyRecords:2:gateCode')).rejects.toThrow()
    await expect(api.sealText('x', '')).rejects.toThrow()
  })

  test('refuses text in the clear, and anything sealed for the framework', async () => {
    await expect(api.openText('Gate 4471', 'propertyRecords:1:gateCode')).rejects.toThrow()

    // The framework's own secret, sealed for its row: never an app's value, whatever the name.
    const framework = await run(
      Effect.flatMap(Vault, (vault) => vault.seal('ya29.token', 'connections:1')),
    )

    await expect(api.openText(framework, 'connections:1')).rejects.toThrow()

    // JSON in the clear that a clear "cipher" hands back as it is: unbound, so refused.
    await installWorld({ vault: Vault.layerTest(clear) })
    await expect(api.openText('"Gate 4471"', 'propertyRecords:1:gateCode')).rejects.toThrow()
  })

  test('without a vault, nothing is sealed, and it says why', async () => {
    await installWorld({ vault: Vault.none })
    expect(await api.vaultProblem()).toMatch(/vault/i)
    await expect(api.sealText('Gate 4471', 'propertyRecords:1:gateCode')).rejects.toThrow()
  })

  test('is not open to a portal member’s request but through asSystem', async () => {
    const route = portalRoute('crew', 'test.vault', async () =>
      Response.json({
        sealed: await api.asSystem(() => api.sealText('ok', 'crewNotes:1')).then(Boolean),
        refused: await api.sealText('no', 'crewNotes:1').then(
          () => false,
          () => true,
        ),
      }),
    )

    const answer = await route({
      request: crewRequest('/vault', { token: tokens.cara, method: 'POST', body: {} }),
      params: {},
    })

    expect(await answer.json()).toEqual({ sealed: true, refused: true })
  })
})
