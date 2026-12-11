import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Plugin } from 'vite'

import {
  buildSwirlsManifest,
  DEFAULT_SPOOLS_CRONS,
  resolveSwirlsTarget,
  swirlsApp,
  swirlsManifestPlugin,
  vercel,
} from '../../src/vite'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()

    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('@swirls/spools/vite', () => {
  test('resolveSwirlsTarget prioritizes explicit target, then SWIRLS_TARGET, then VERCEL, then local', () => {
    expect(resolveSwirlsTarget('prisma', { SWIRLS_TARGET: 'vercel', VERCEL: '1' })).toBe('prisma')
    expect(resolveSwirlsTarget(undefined, { SWIRLS_TARGET: 'prisma' })).toBe('prisma')
    expect(resolveSwirlsTarget(undefined, { SWIRLS_TARGET: 'vercel' })).toBe('vercel')
    expect(resolveSwirlsTarget(undefined, { SWIRLS_TARGET: 'local', VERCEL: '1' })).toBe('local')
    expect(resolveSwirlsTarget(undefined, { VERCEL: '1' })).toBe('vercel')
    expect(resolveSwirlsTarget(undefined, {})).toBe('local')
  })

  test('buildSwirlsManifest emits framework, target, healthPath, migrate, and Spools crons', () => {
    expect(buildSwirlsManifest({ target: 'prisma' })).toEqual({
      framework: 'tanstack-start',
      target: 'prisma',
      healthPath: '/healthz',
      migrate: 'bun run db:migrate',
      crons: DEFAULT_SPOOLS_CRONS,
    })

    expect(
      buildSwirlsManifest({
        target: 'vercel',
        healthPath: '/api/health',
        migrate: null,
        crons: [{ path: '/api/cron/warm', schedule: '*/5 * * * *' }],
      }),
    ).toEqual({
      framework: 'tanstack-start',
      target: 'vercel',
      healthPath: '/api/health',
      crons: [{ path: '/api/cron/warm', schedule: '*/5 * * * *' }],
    })
  })

  test('swirlsApp configures Nitro for prisma and vercel, omits Nitro for local, and writes .swirls-app/manifest.json', async () => {
    const localPlugins = await swirlsApp({ env: {} })
    expect(localPlugins).toHaveLength(1)

    const prismaPlugins = await swirlsApp({ env: { SWIRLS_TARGET: 'prisma' } })
    expect(prismaPlugins.length).toBeGreaterThan(1)

    const vercelPlugins = await swirlsApp({ env: { SWIRLS_TARGET: 'vercel' } })
    expect(vercelPlugins.length).toBeGreaterThan(1)

    // Verify manifest emission via Vite plugin lifecycle hooks
    const root = mkdtempSync(join(tmpdir(), 'spools-vite-'))
    tempDirs.push(root)

    const manifest = buildSwirlsManifest({ target: 'prisma' })

    const plugin = swirlsManifestPlugin(manifest) as Plugin & {
      configResolved: (config: { root: string }) => void
      closeBundle: () => Promise<void>
    }

    plugin.configResolved({ root })
    await plugin.closeBundle()

    const written = JSON.parse(readFileSync(join(root, '.swirls-app/manifest.json'), 'utf8'))
    expect(written).toEqual(manifest)
  })

  test('vercel() stays backward compatible', async () => {
    const saved = process.env['VERCEL']

    try {
      delete process.env['VERCEL']
      expect(await vercel()).toEqual([])
      expect((await vercel({ force: true })).length).toBeGreaterThan(0)
    } finally {
      if (saved === undefined) {
        delete process.env['VERCEL']
      } else {
        process.env['VERCEL'] = saved
      }
    }
  })
})
