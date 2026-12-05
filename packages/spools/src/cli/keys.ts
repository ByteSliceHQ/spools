#!/usr/bin/env bun
/**
 * API keys, for a script or another service that calls the HTTP API
 * (docs/front-ends.md#api-keys):
 *
 *   spools keys create --name "nightly export" --as ana@example.com [--read-only] [--days 30 | --never-expires]
 *   spools keys list
 *   spools keys revoke <id>
 *
 * A key acts as the teammate named with `--as`: it reaches what they reach and
 * stops working when they leave the access list. `create` prints the key once;
 * what is kept is sealed by the Spool's vault, so it can't be shown again, and
 * a Spool with no vault has no keys. A key ends after 90
 * days unless `--days` or `--never-expires` says otherwise. The server takes
 * keys only when its HTTP API says so (`keys: true`).
 */
import { parseArgs } from 'node:util'

import { Effect } from 'effect'

import { createKey, type KeyInfo, listKeys, revokeKey } from '../server/api-keys'
import { disposeRuntime, runServer } from '../server/runtime/app'
import { Auth } from '../server/runtime/auth'

const USAGE = `Usage:
  spools keys create --name <what it is for> --as <teammate's email> [--read-only] [--days <n> | --never-expires]
  spools keys list
  spools keys revoke <id>`

const { positionals, values } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    as: { type: 'string' },
    'read-only': { type: 'boolean', default: false },
    days: { type: 'string' },
    'never-expires': { type: 'boolean', default: false },
  },
})

const [what, id] = positionals

const day = (at: Date | null) => (at === null ? null : at.toISOString().slice(0, 10))

const stateOf = (key: KeyInfo) => {
  if (key.revokedAt !== null) {
    return `revoked ${day(key.revokedAt)}`
  }

  if (key.expiresAt !== null) {
    return key.expiresAt.getTime() <= Date.now()
      ? `expired ${day(key.expiresAt)}`
      : `expires ${day(key.expiresAt)}`
  }

  return 'active'
}

/** Every key with the email of the teammate it acts as, where the auth provider still knows them. */
const listed = Effect.gen(function* () {
  const keys = yield* listKeys()
  const people = keys.length > 0 ? yield* (yield* Auth).listUsers : []
  const emails = new Map(people.map((person) => [person.id, person.email]))

  return keys.map((key) => ({ ...key, email: emails.get(key.userId) ?? key.userId }))
})

const run = async (): Promise<number> => {
  if (what === 'create') {
    if (!values.name || !values.as) {
      console.error(USAGE)
      return 1
    }

    const { key, info } = await runServer(
      createKey({
        name: values.name,
        email: values.as,
        readOnly: values['read-only'],
        days: values.days === undefined ? undefined : Number(values.days),
        neverExpires: values['never-expires'],
      }),
    )

    console.log(`✓ Made "${info.name}" (${info.id}), acting as ${values.as}: ${stateOf(info)}`)
    console.log(info.readOnly ? '  It may only read.' : '  It may read and change what they may.')
    console.log('\n  Keep it somewhere safe. It is not shown again:\n')
    console.log(`  ${key}\n`)
    console.log('  The server takes keys once its HTTP API says so: `keys: true`.')
    return 0
  }

  if (what === 'list') {
    const keys = await runServer(listed)

    if (keys.length === 0) {
      console.log('No keys yet. Make one with: spools keys create --name <name> --as <email>')
    }

    for (const key of keys) {
      const used = key.lastUsedAt === null ? 'never used' : `last used ${day(key.lastUsedAt)}`
      const reach = key.readOnly ? 'read only' : 'read and write'
      console.log(`${key.id}  ${key.name}  as ${key.email}  ${reach}  ${stateOf(key)}  ${used}`)
    }

    return 0
  }

  if (what === 'revoke' && id) {
    const revoked = await runServer(revokeKey(id))
    console.log(revoked ? `✓ Revoked ${id}` : `${id} was revoked already`)
    return 0
  }

  console.error(USAGE)
  return 1
}

// The app's Spool: its config and its database.
await import(`${process.cwd()}/src/spool.server.ts`)

let code = 1

try {
  code = await run()
} catch (err) {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
}

await disposeRuntime()
process.exit(code)
