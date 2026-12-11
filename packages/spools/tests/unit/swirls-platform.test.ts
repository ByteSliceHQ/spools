import { describe, expect, test } from 'bun:test'

import { devAuth } from '../../src/adapters/auth/dev/server'
import { pglite } from '../../src/adapters/database/pglite/server'
import { swirlsPlatform } from '../../src/platform/swirls'

describe('swirlsPlatform zero-config preset', () => {
  test('falls back to devAuth and pglite in non-prod development when env is empty', () => {
    const preset = swirlsPlatform({ env: { NODE_ENV: 'development' } })
    expect(preset.auth.id).toBe('dev')
    expect(preset.database.id).toBe('pglite')
    expect(preset.files).toBeUndefined()
    expect(preset.agents).toBeUndefined()
    expect(preset.vault).toBeUndefined()
  })

  test('auto-wires all adapters from Swirls v2 injected environment', () => {
    const preset = swirlsPlatform({
      env: {
        NODE_ENV: 'production',
        SWIRLS_AUTH_ISSUER: 'https://auth.swirls.ai',
        SWIRLS_AUTH_CLIENT_ID: 'cid_1',
        SWIRLS_AUTH_CLIENT_SECRET: 'csec_1',
        APP_URL: 'https://crm.example.com',
        DATABASE_URL: 'postgres://user:pass@db.example.com:5432/crm',
        S3_BUCKET: 'crm-files',
        SWIRLS_API_URL: 'https://api.swirls.ai',
        CS_WORKSPACE_CRN: 'crn:cs:workspace:1',
      },
    })

    expect(preset.auth.id).toBe('swirls')
    expect(preset.database.id).toBe('postgres')
    expect(preset.files?.id).toBe('drive')
    expect(preset.agents?.id).toBe('swirls-v2')
    expect(preset.vault?.id).toBe('cipherstash')
  })

  test('supports R2/SWIRLS_DISK env for files and AES fallback for vault', () => {
    const r2 = swirlsPlatform({
      env: {
        NODE_ENV: 'development',
        R2_BUCKET: 'r2-bucket',
        VAULT_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      },
    })

    expect(r2.files?.id).toBe('drive')
    expect(r2.vault?.id).toBe('aes')

    const disk = swirlsPlatform({
      env: {
        NODE_ENV: 'development',
        SWIRLS_DISK_BUCKET: 'disk-bucket',
      },
    })

    expect(disk.files?.id).toBe('drive')
  })

  test('never falls back to devAuth or pglite in production when vars are missing', () => {
    const preset = swirlsPlatform({ env: { NODE_ENV: 'production' } })
    expect(preset.auth.id).toBe('swirls')
    expect(preset.database.id).toBe('postgres')
  })

  test('every field is cleanly overridable via object spread', () => {
    const customAuth = devAuth()
    const customDb = pglite({ dataDir: 'memory' })

    const merged = {
      ...swirlsPlatform({
        env: {
          NODE_ENV: 'development',
          SWIRLS_AUTH_ISSUER: 'https://auth.swirls.ai',
          DATABASE_URL: 'postgres://user:pass@localhost:5432/crm',
          SWIRLS_API_URL: 'https://api.swirls.ai',
        },
      }),
      auth: customAuth,
      database: customDb,
    }

    expect(merged.auth).toBe(customAuth)
    expect(merged.database).toBe(customDb)
    expect(merged.agents?.id).toBe('swirls-v2')
  })
})
