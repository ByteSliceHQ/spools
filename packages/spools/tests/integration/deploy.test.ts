import { test, expect } from 'bun:test'
import { cp, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SQL } from 'bun'

test.if(process.env['TEST_STORE'] === 'postgres')(
  'a gated migration applies once and verifies RLS',
  async () => {
    const base = new URL(process.env['DATABASE_URL'] ?? '')
    expect(['localhost', '127.0.0.1']).toContain(base.hostname)
    const admin = new SQL(base.href)
    const name = 'deploy_' + crypto.randomUUID().replaceAll('-', '')
    const cwd = await mkdtemp(join(tmpdir(), 'spools-deploy-'))
    const root = join(import.meta.dir, '../../../..')
    const main = join(import.meta.dir, '../../src/cli/main.ts')
    base.pathname = '/' + name

    const env = {
      ...process.env,
      DATABASE_URL: base.href,
      SPOOLS_MIGRATION_URL: base.href,
      SPOOLS_DB_ENV: 'production',
      SPOOLS_DB_TARGET:
        base.username + '@' + base.hostname + ':' + (base.port || '5432') + base.pathname,
    }

    const cli = async (...args: string[]) => {
      const child = Bun.spawn(['bun', main, 'db', ...args], {
        cwd,
        env,
        stdout: 'pipe',
        stderr: 'ignore',
      })

      return { code: await child.exited, out: await new Response(child.stdout).text() }
    }

    try {
      await admin.unsafe('create database ' + name)
      await cp(join(root, 'apps/starter/prisma'), join(cwd, 'prisma'), { recursive: true })
      await cp(join(root, 'apps/starter/prisma.config.ts'), join(cwd, 'prisma.config.ts'))
      await symlink(join(root, 'node_modules'), join(cwd, 'node_modules'))

      const planned = Bun.spawn(
        [
          'bun',
          '--bun',
          'x',
          'prisma',
          'migration',
          'plan',
          '--name',
          'initial',
          '--from',
          '@empty',
        ],
        { cwd, env, stdout: 'ignore' },
      )

      expect(await planned.exited).toBe(0)
      const result = await cli('migrate', '--dry-run')
      expect(result.out).toContain('1 pending')
      const digest = result.out.match(/Plan ([a-f0-9]{64})/)?.[1] ?? ''
      expect(digest.length).toBe(64)
      expect((await cli('verify')).code).toBe(1)
      expect((await cli('verify', '--dry-run')).code).toBe(1)
      expect((await cli('migrate', '--approve', 'stale')).code).toBe(1)
      const deploy = () => cli('migrate', '--approve', digest)
      expect((await Promise.all([deploy(), deploy()])).map((r) => r.code).sort()).toEqual([0, 1])
      expect((await cli('verify')).code).toBe(0)
      expect((await cli('status')).out).toContain('0 pending')
      const changed = new SQL(base.href)

      try {
        await changed.unsafe('create table unprotected (id integer)')
        expect((await cli('verify')).code).toBe(1)
      } finally {
        await changed.close()
      }
    } finally {
      await admin.unsafe('drop database if exists ' + name)
      await admin.close()
      await rm(cwd, { recursive: true, force: true })
    }
  },
  60000,
)
