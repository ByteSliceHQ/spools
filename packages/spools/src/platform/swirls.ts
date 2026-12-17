import { swirlsV2, type SwirlsV2Options } from '../adapters/agents/swirls-v2/server'
import { devAuth } from '../adapters/auth/dev/server'
import { swirlsAuth, type SwirlsAuthOptions } from '../adapters/auth/swirls/server'
import { pglite, type PgliteOptions } from '../adapters/database/pglite/server'
import { databaseUrl, postgres, type PostgresOptions } from '../adapters/database/postgres/server'
import { drive, s3Blobs } from '../adapters/files/drive/server'
import { aes } from '../adapters/vault/aes/server'
import { cipherstash } from '../adapters/vault/cipherstash/server'
import type { Env } from '../server/runtime/adapter'
import type { AgentsAdapter } from '../server/runtime/agents'
import type { AuthAdapter } from '../server/runtime/auth'
import type { FilesAdapter } from '../server/runtime/files'
import type { VaultAdapter } from '../server/runtime/vault'
import type { StoreAdapter } from '../server/store/store'

/**
 * Zero-config preset for running a Spool on Swirls v2:
 *
 *   import { defineSpool } from '@swirls/spools'
 *   import { swirlsPlatform } from '@swirls/spools/platform/swirls'
 *
 *   export default defineSpool({
 *     config,
 *     extensions,
 *     ...swirlsPlatform(),
 *   })
 *
 * Every field is individually overridable (`...swirlsPlatform(), auth: clerk()`).
 *
 * Auto-wiring from the Swirls v2 injected environment:
 *   - `auth`:     `swirlsAuth()` when `SWIRLS_AUTH_ISSUER` is set; `devAuth()` in non-prod dev if unset
 *   - `database`: `postgres()` when `DATABASE_URL` / `POSTGRES_URL` is set; `pglite()` in non-prod dev if unset
 *   - `files`:    `drive({ blobs: s3Blobs() })` when S3/R2 env (`S3_BUCKET`, `R2_BUCKET`, or `SWIRLS_DISK_BUCKET`) is set
 *   - `agents`:   `swirlsV2()` when `SWIRLS_API_URL` is set
 *   - `vault`:    `cipherstash()` when `CS_WORKSPACE_CRN` is set, else `aes()` when `VAULT_KEY` is set
 */

export type SwirlsPlatformOptions = {
  /** Override the environment inspected when wiring adapters (defaults to `process.env`). */
  readonly env?: Env
  /** Options forwarded to `swirlsAuth()`. */
  readonly auth?: SwirlsAuthOptions
  /** Options forwarded to `postgres()`. */
  readonly database?: PostgresOptions
  /** Options forwarded to `pglite()` when falling back in local dev. */
  readonly pglite?: PgliteOptions
  /** Options forwarded to `swirlsV2()`. */
  readonly agents?: SwirlsV2Options
}

export type SwirlsPlatformPreset = {
  auth: AuthAdapter
  database: StoreAdapter
  files?: FilesAdapter
  agents?: AgentsAdapter
  vault?: VaultAdapter
}

const has = (env: Env, name: string): boolean => Boolean(env[name]?.trim())

const resolveFiles = (env: Env): FilesAdapter | undefined => {
  if (has(env, 'S3_BUCKET')) {
    return drive({ blobs: s3Blobs() })
  }

  if (has(env, 'R2_BUCKET')) {
    return drive({
      blobs: s3Blobs({
        env: {
          bucket: 'R2_BUCKET',
          endpoint: 'R2_ENDPOINT',
          region: 'R2_REGION',
          accessKeyId: 'R2_ACCESS_KEY_ID',
          secretAccessKey: 'R2_SECRET_ACCESS_KEY',
        },
      }),
    })
  }

  if (has(env, 'SWIRLS_DISK_BUCKET')) {
    return drive({
      blobs: s3Blobs({
        env: {
          bucket: 'SWIRLS_DISK_BUCKET',
          endpoint: 'SWIRLS_DISK_ENDPOINT',
          region: 'SWIRLS_DISK_REGION',
          accessKeyId: 'SWIRLS_DISK_ACCESS_KEY_ID',
          secretAccessKey: 'SWIRLS_DISK_SECRET_ACCESS_KEY',
        },
      }),
    })
  }

  return undefined
}

const resolveVault = (env: Env): VaultAdapter | undefined => {
  if (has(env, 'CS_WORKSPACE_CRN')) {
    return cipherstash()
  }

  if (has(env, 'VAULT_KEY')) {
    return aes()
  }

  return undefined
}

/** Auto-wires Spools adapters from the Swirls v2 environment. */
export function swirlsPlatform(options: SwirlsPlatformOptions = {}): SwirlsPlatformPreset {
  const env = options.env ?? process.env
  const production = env['NODE_ENV'] === 'production'

  const auth: AuthAdapter =
    has(env, 'SWIRLS_AUTH_ISSUER') || production ? swirlsAuth(options.auth) : devAuth()

  const database: StoreAdapter =
    databaseUrl(env) || production ? postgres(options.database) : pglite(options.pglite)

  const preset: SwirlsPlatformPreset = { auth, database }

  const files = resolveFiles(env)

  if (files) {
    preset.files = files
  }

  if (has(env, 'SWIRLS_API_URL')) {
    preset.agents = swirlsV2(options.agents)
  }

  const vault = resolveVault(env)

  if (vault) {
    preset.vault = vault
  }

  return preset
}
