/**
 * What a Spool's `vite.config.ts` adds for the host it is built on.
 *
 *   import { swirlsApp } from '@swirls/spools/vite'
 *
 *   plugins: [tailwindcss(), tanstackStart(), swirlsApp(), viteReact()]
 *
 * Or, for legacy Vercel-only configs:
 *
 *   import { vercel } from '@swirls/spools/vite'
 *
 * Build tooling only: nothing here is imported by the app or the server.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import type { Plugin, PluginOption } from 'vite'

/**
 * Packages that are native, so they are copied into the function whole instead of
 * bundled, including the platform build installed on the host.
 */
const NATIVE = ['@cipherstash/stack*', '@cipherstash/protect-ffi*', '@cipherstash/auth*']

export type SwirlsTarget = 'prisma' | 'vercel' | 'local'

export type SwirlsCronRoute = {
  readonly path: string
  readonly schedule: string
}

export type SwirlsAppManifest = {
  readonly framework: 'tanstack-start'
  readonly target: SwirlsTarget
  readonly healthPath: string
  readonly migrate?: string
  readonly crons: readonly SwirlsCronRoute[]
}

/** Default Spools cron routes invoked by Swirls' Looms scheduler. */
export const DEFAULT_SPOOLS_CRONS: readonly SwirlsCronRoute[] = [
  { path: '/api/cron/sequences', schedule: '* * * * *' },
  { path: '/api/cron/mail-sync', schedule: '*/5 * * * *' },
  { path: '/api/cron/marketing', schedule: '*/5 * * * *' },
  { path: '/api/cron/warm', schedule: '*/5 * * * *' },
]

export type VercelOptions = {
  /** More packages to copy into the function whole (a native module of your own). */
  traceDeps?: string[]
  /** Build for Vercel whatever the environment says. By default only when `VERCEL` is set. */
  force?: boolean
}

export type SwirlsAppOptions = {
  /**
   * Build target. Defaults to `SWIRLS_TARGET` (`prisma | vercel | local`), else
   * `'vercel'` when `VERCEL` is set, else `'local'`.
   */
  target?: SwirlsTarget
  /** Nitro preset to use when `target === 'prisma'`. Default `'bun'` (also supports `'node-server'`). */
  prismaPreset?: 'bun' | 'node-server'
  /** More packages to copy into the function whole (a native module of your own). */
  traceDeps?: string[]
  /** Health check endpoint required before traffic cutover. Default `'/healthz'`. */
  healthPath?: string
  /** Optional pre-cutover database migration command. Default `'bun run db:migrate'`. */
  migrate?: string | null
  /** Cron routes emitted into `.swirls-app/manifest.json`. Defaults to Spools' built-in crons. */
  crons?: readonly SwirlsCronRoute[]
  /** Path to the emitted manifest relative to Vite's root. Default `'.swirls-app/manifest.json'`. */
  manifestPath?: string
  /** Override environment variables read when resolving target (tests). */
  env?: Readonly<Record<string, string | undefined>>
}

/** Resolves the build target from explicit option or environment (`SWIRLS_TARGET`, `VERCEL`). */
export function resolveSwirlsTarget(
  explicit?: SwirlsTarget,
  env: Readonly<Record<string, string | undefined>> = process.env,
): SwirlsTarget {
  if (explicit) {
    return explicit
  }

  const raw = env['SWIRLS_TARGET']?.trim().toLowerCase()

  if (raw === 'prisma' || raw === 'vercel' || raw === 'local') {
    return raw
  }

  if (env['VERCEL']?.trim()) {
    return 'vercel'
  }

  return 'local'
}

/** Builds the `.swirls-app/manifest.json` payload for a Swirls app build. */
export function buildSwirlsManifest(options: {
  readonly target: SwirlsTarget
  readonly healthPath?: string
  readonly migrate?: string | null
  readonly crons?: readonly SwirlsCronRoute[]
}): SwirlsAppManifest {
  const migrate = options.migrate === undefined ? 'bun run db:migrate' : options.migrate
  const healthPath = options.healthPath ?? '/healthz'
  const crons = options.crons ?? DEFAULT_SPOOLS_CRONS

  if (migrate) {
    return {
      framework: 'tanstack-start',
      target: options.target,
      healthPath,
      migrate,
      crons,
    }
  }

  return {
    framework: 'tanstack-start',
    target: options.target,
    healthPath,
    crons,
  }
}

/** Vite plugin that writes `.swirls-app/manifest.json` after the build completes. */
export function swirlsManifestPlugin(
  manifest: SwirlsAppManifest,
  manifestPath = '.swirls-app/manifest.json',
): Plugin {
  let root = process.cwd()
  let written = false

  return {
    name: 'swirls-app-manifest',
    apply: 'build',
    configResolved(config) {
      root = config.root
    },
    async closeBundle() {
      if (written) {
        return
      }

      written = true
      const dest = resolve(root, manifestPath)
      await mkdir(dirname(dest), { recursive: true })
      await writeFile(dest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    },
  }
}

/**
 * Packages a TanStack Start + Spools app for Hosted by Swirls (`prisma`),
 * BYO Vercel (`vercel`), or local builds (`local`), and emits
 * `.swirls-app/manifest.json` declaring the framework, target, health check,
 * migration hook, and cron routes.
 *
 * Put it after `tanstackStart()`. Needs `nitro` installed when targeting
 * `vercel` or `prisma`.
 */
export async function swirlsApp(options: SwirlsAppOptions = {}): Promise<PluginOption[]> {
  const target = resolveSwirlsTarget(options.target, options.env)
  const traceDeps = [...NATIVE, ...(options.traceDeps ?? [])]

  const manifest = buildSwirlsManifest({
    target,
    healthPath: options.healthPath,
    migrate: options.migrate,
    crons: options.crons,
  })

  const plugins: PluginOption[] = [swirlsManifestPlugin(manifest, options.manifestPath)]

  if (target === 'vercel') {
    const { nitro } = await import('nitro/vite')

    plugins.unshift(
      nitro({
        preset: 'vercel',
        vercel: { functions: { runtime: 'bun1.x' } },
        traceDeps,
      }),
    )
  } else if (target === 'prisma') {
    const { nitro } = await import('nitro/vite')

    plugins.unshift(
      nitro({
        preset: options.prismaPreset ?? 'bun',
        traceDeps,
      }),
    )
  }

  return plugins
}

/**
 * Packages the app for Vercel as a Bun function in `.vercel/output`, which is what
 * Vercel's TanStack Start preset expects. It does nothing unless `VERCEL` is set, as it
 * is in every Vercel build, so every other build stays the plain `dist/` server that
 * the app runs itself.
 *
 * Needs `nitro` installed in the app. Put it after `tanstackStart()`.
 */
export async function vercel({ traceDeps = [], force = false }: VercelOptions = {}): Promise<
  PluginOption[]
> {
  if (!force && !process.env['VERCEL']) {
    return []
  }

  const { nitro } = await import('nitro/vite')

  return [
    nitro({
      preset: 'vercel',
      vercel: { functions: { runtime: 'bun1.x' } },
      traceDeps: [...NATIVE, ...traceDeps],
    }),
  ]
}
