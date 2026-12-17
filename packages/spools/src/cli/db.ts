import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { SQL } from 'bun'
import { z } from 'zod'

import { target } from './deployment'

const segment = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)

const plan = z.object({
  envelope: z.object({
    ok: z.literal(true),
    result: z.object({
      migrations: z.array(
        z.object({ spaceId: segment, dirName: segment, migrationHash: z.string() }),
      ),
    }),
  }),
})

const operations = z.array(z.object({ operationClass: z.string() })).min(1)

const sibling = (name: string) => import.meta.path.replace(/db\.(ts|js)$/, name + '.$1')

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      preview: { type: 'boolean' },
      dir: { type: 'string' },
      approve: { type: 'string' },
      'dry-run': { type: 'boolean' },
    },
  })

  const [action] = positionals

  if (positionals.length !== 1 || !action || !['status', 'verify', 'migrate'].includes(action)) {
    return 'Use spools db status, verify or migrate [--preview] [--dir app] [--dry-run] [--approve digest].'
  }

  if (action !== 'migrate' && (values['dry-run'] || values.approve !== undefined)) {
    return '--dry-run and --approve are only valid for migrate.'
  }

  if (values['dry-run'] && values.approve !== undefined) {
    return 'Choose either --dry-run or --approve.'
  }

  const preview = values.preview ?? false
  const url = target(process.env, preview)

  if (!url) {
    return 'Refused database target. Check the deployment environment, trusted target and session URL.'
  }

  const cwd = resolve(values.dir ?? '.')
  const manifest = Bun.resolveSync('prisma/package.json', cwd)

  const binary = z
    .object({ bin: z.object({ prisma: z.string() }) })
    .parse(await Bun.file(manifest).json()).bin.prisma

  const env = { ...process.env, DATABASE_URL: url.href }
  const sql = new SQL(url.href, { max: 1, connectionTimeout: 5, idleTimeout: 0 })

  const prisma = async (show: boolean) => {
    const child = Bun.spawn(
      [
        'bun',
        '--preload',
        sibling('migration-target'),
        resolve(dirname(manifest), binary),
        'db',
        'migrate',
        ...(show ? ['--show'] : []),
        '--json',
      ],
      { cwd, env, stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' },
    )

    const out = await new Response(child.stdout).text()

    if ((await child.exited) !== 0) {
      return undefined
    }

    return out
  }

  const inspect = async () => {
    const out = await prisma(true)
    return out ? plan.parse(JSON.parse(out)).envelope.result.migrations : undefined
  }

  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await sql`select 1`
        break
      } catch {
        if (!preview || attempt === 6) {
          return 'Database unavailable. Check provisioning, TLS and session credentials.'
        }

        await Bun.sleep(5000)
      }
    }

    return await sql.begin(async (tx) => {
      // This connection stays pinned while Prisma uses its own session.
      await tx`set local idle_in_transaction_session_timeout = 0`
      const [lock] = await tx`select pg_try_advisory_xact_lock(1651469411,1936748403) as acquired`

      if (!lock?.acquired) {
        return 'Another database deployment is running. Wait for it to finish.'
      }

      const pending = await inspect()

      if (!pending) {
        return 'Preflight failed. Check the database marker, migration graph and installed Prisma version.'
      }

      const hash = createHash('sha256').update(
        JSON.stringify([url.host, url.pathname, url.username]),
      )

      let review = false

      for (const step of pending) {
        const path = resolve(cwd, 'migrations', step.spaceId, step.dirName)
        const ops = await Bun.file(path + '/ops.json').text()

        if (operations.parse(JSON.parse(ops)).some((op) => op.operationClass !== 'additive')) {
          review = true
        }

        hash.update(
          JSON.stringify([
            step,
            ops,
            await Bun.file(path + '/migration.json').text(),
            await Bun.file(path + '/migration.ts').text(),
          ]),
        )

        console.log('Pending', step.spaceId, step.dirName)
      }

      const digest = hash.digest('hex')
      console.log(pending.length, 'pending. Plan', digest, review ? '(requires review)' : '')

      if (action === 'status' || values['dry-run']) {
        return undefined
      }

      if (action === 'verify' && pending.length) {
        return 'Migrations are pending.'
      }

      if (action === 'migrate') {
        if ((!preview || review) && values.approve !== digest) {
          return 'Review the pending migrations and supply --approve with the plan digest.'
        }

        if (pending.length && !(await prisma(false))) {
          return 'Migration failed. Inspect status and database state before retrying.'
        }

        const remaining = await inspect()

        if (!remaining || remaining.length) {
          return 'Migration did not reach the expected contract.'
        }

        const harden = Bun.spawn(['bun', sibling('harden')], {
          cwd,
          env,
          stdout: 'ignore',
          stderr: 'ignore',
        })

        if ((await harden.exited) !== 0) {
          return 'Hardening failed. Correct privileges and run migrate again.'
        }
      }

      const exposed = await tx`
        select 1 from pg_tables t
        where schemaname = 'public' and (not rowsecurity or exists (
          select 1 from pg_roles r
          where rolname in ('anon','authenticated') and (
            has_table_privilege(r.oid,format('%I.%I',schemaname,tablename),
              'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            or has_any_column_privilege(r.oid,format('%I.%I',schemaname,tablename),
              'SELECT,INSERT,UPDATE,REFERENCES')
          )
        )) limit 1`

      if (exposed.length) {
        return 'Verification failed. Check RLS and API grants.'
      }

      console.log('Contract current and tables hardened.')
      return undefined
    })
  } finally {
    await sql.close()
  }
}

// Driver and subprocess errors can contain connection strings.
const refusal = await main().catch(
  () => 'Deployment refused. Check arguments, session availability and migration artifacts.',
)

if (refusal) {
  console.error(refusal)
  process.exitCode = 1
}
