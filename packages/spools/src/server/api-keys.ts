import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

import { Clock, Effect } from 'effect'
import { z } from 'zod'

import { Auth } from './runtime/auth'
import { Invalid, NotFound } from './runtime/errors'
import { Vault } from './runtime/vault'
import { isNull, lte, or } from './store/query'
import { Store } from './store/store'
import { ApiKey } from './store/tables'
import { toCrmUser } from './users'

/**
 * API keys: how a script or another service calls the HTTP API (src/server/http.ts)
 * with nobody at a browser. A key is sent as `Authorization: Bearer spk_...`.
 *
 * A key is not a new kind of caller. It acts as one teammate: on the access
 * list like them (a key whose teammate was taken off it opens nothing), in the
 * record scopes they hold, with what their roles let them reach. What a key can
 * do is therefore decided where everything else is, and a key can be narrowed
 * further to reading only.
 *
 * A key is `spk_<id>_<secret>`. The id finds its row; the secret is 32 random
 * bytes. What is kept is sealed by the Spool's vault (CipherStash), for that
 * row alone: the secret's SHA-256 together with everything the key may do
 * (whose it is, whether it only reads, when it ends). The seal is what a key is
 * judged by, never the row's own columns, which are there to list it. So:
 *
 * - reading the table gives nobody a key that works;
 * - writing to the table gives nobody one either. A row someone inserts has no
 *   seal the vault made, one copied from another row was sealed for that row,
 *   and a row whose teammate, reach or expiry someone changes no longer says
 *   what its seal says, and is refused;
 * - a revoked key's seal is wiped, so clearing `revokedAt` brings nothing back.
 *
 * A Spool with no vault has no keys: none is made and none is taken.
 *
 * Checking one is a read by id, whatever a stranger sends: only a key whose
 * row exists is opened by the vault, and what it opened is remembered for a
 * minute, so a busy key is not a call to the vault on every request. A made-up
 * key is told no more than "no".
 *
 * Keys are off unless the HTTP API is told to take them (`keys: true`), and
 * every key ends: after `DEFAULT_DAYS` unless whoever makes it says otherwise,
 * out loud. They are made, listed and revoked from the app's folder
 * (`spools keys`), by whoever can run commands there with its environment.
 */

const PREFIX = 'spk_'
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SECRET = /^[A-Za-z0-9_-]{43}$/

/** How stale "last used" may be: one write every few minutes for a busy key, not one a request. */
const USED_EVERY_MS = 5 * 60_000

/** How long a key works for unless whoever makes it says. */
export const DEFAULT_DAYS = 90

/** How long what the vault opened is remembered, and for how many keys at most. */
const OPENED_FOR_MS = 60_000
const OPENED_AT_MOST = 1000

const hashOf = (secret: string) => createHash('sha256').update(secret).digest('hex')

/** What a key's seal holds: the hash of its secret, and all it may do. Moments are milliseconds. */
const Seal = z.object({
  v: z.literal(1),
  hash: z.string(),
  userId: z.string(),
  readOnly: z.boolean(),
  expiresAt: z.number().nullable(),
})

type Seal = z.infer<typeof Seal>

/** What a seal is for: its own row, so one copied to another row opens nothing there. */
const ownerOf = (id: string) => `api-key:${id}`

/** What a row says its key may do. */
type Says = {
  readonly id: string
  readonly userId: string
  readonly readOnly: boolean
  readonly expiresAt: Date | null
}

/** A key's seal, made by the vault for the row it will be kept on. */
export const sealKey = Effect.fn('apiKeys.sealKey')(function* (row: Says, secret: string) {
  return yield* (yield* Vault).seal(
    {
      v: 1,
      hash: hashOf(secret),
      userId: row.userId,
      readOnly: row.readOnly,
      expiresAt: row.expiresAt === null ? null : row.expiresAt.getTime(),
    },
    ownerOf(row.id),
  )
})

/**
 * Seals the vault opened lately, by the sealed text itself: a row that changes
 * is a seal not seen. It holds no secret, only what a key may do and the hash
 * of its secret.
 */
const opened = new Map<string, { readonly seal: Seal; readonly at: number }>()

const openSeal = Effect.fn('apiKeys.openSeal')(function* (id: string, sealed: string, now: number) {
  const known = opened.get(sealed)

  if (known && now - known.at < OPENED_FOR_MS) {
    return known.seal
  }

  const { value } = yield* (yield* Vault).open(sealed, ownerOf(id), Seal)

  if (opened.size >= OPENED_AT_MOST) {
    opened.clear()
  }

  opened.set(sealed, { seal: value, at: now })
  return value
})

/** Whether a bearer token is shaped like an API key, so the HTTP API knows which check it is for. */
export const isApiKey = (token: string): boolean => token.startsWith(PREFIX)

/** A key's id and secret, or null for anything not shaped like one. */
const parts = (token: string) => {
  const rest = token.slice(PREFIX.length)
  const id = rest.slice(0, 36)
  const secret = rest.slice(37)

  return isApiKey(token) && rest[36] === '_' && ID.test(id) && SECRET.test(secret)
    ? { id, secret }
    : null
}

/** A key as it is listed: everything but what would let someone use it. */
export type KeyInfo = {
  readonly id: string
  readonly name: string
  readonly userId: string
  readonly readOnly: boolean
  readonly createdAt: Date
  readonly expiresAt: Date | null
  readonly revokedAt: Date | null
  readonly lastUsedAt: Date | null
}

const infoOf = (row: NonNullable<typeof ApiKey.row>): KeyInfo => ({
  id: row.id,
  name: row.name,
  userId: row.userId,
  readOnly: row.readOnly,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  revokedAt: row.revokedAt,
  lastUsedAt: row.lastUsedAt,
})

/** Who a key acts as, and whether it may only read. */
export type KeyHolder = { readonly userId: string; readonly readOnly: boolean }

/**
 * Who a key acts as, or null: not a key, unknown, revoked, expired, or its
 * secret is wrong. Whether that teammate may still use the Spool is checked where
 * it is for everyone (`forStaff`), not here.
 */
export const keyHolder = Effect.fn('apiKeys.keyHolder')(function* (token: string) {
  const sent = parts(token)

  if (!sent) {
    return null
  }

  // A Spool with no vault has no keys.
  if ((yield* (yield* Vault).problem) !== null) {
    return null
  }

  const store = yield* Store
  const now = yield* Clock.currentTimeMillis
  const key = yield* store.first(ApiKey, { where: { id: sent.id } })

  // No such key, or one revoked (its seal is gone with it): nothing for the vault to open.
  if (!key || key.revokedAt !== null || key.digest === '') {
    return null
  }

  // A seal the vault can't open (a row written by hand, a seal moved here from another row) fails
  // here, and whoever asked is told no more than that something went wrong.
  const seal = yield* openSeal(key.id, key.digest, now)

  const sent256 = Buffer.from(hashOf(sent.secret), 'hex')
  const kept256 = Buffer.from(seal.hash, 'hex')

  if (kept256.length !== sent256.length || !timingSafeEqual(sent256, kept256)) {
    return null
  }

  // The seal is what the key may do. A row that says otherwise has been changed since.
  const says = key.expiresAt === null ? null : key.expiresAt.getTime()

  if (seal.userId !== key.userId || seal.readOnly !== key.readOnly || seal.expiresAt !== says) {
    return null
  }

  if (seal.expiresAt !== null && seal.expiresAt <= now) {
    return null
  }

  // One conditional write now and then: of many requests at once, one makes it.
  yield* store.update(
    ApiKey,
    {
      where: { id: key.id },
      filter: or(isNull('lastUsedAt'), lte('lastUsedAt', new Date(now - USED_EVERY_MS))),
    },
    { lastUsedAt: new Date(now) },
  )

  return { userId: seal.userId, readOnly: seal.readOnly } satisfies KeyHolder
})

export type NewKey = {
  /** What it is for. */
  readonly name: string
  /** The email of the teammate it acts as. */
  readonly email: string
  readonly readOnly?: boolean
  /** How many days it works for: `DEFAULT_DAYS` unless this says. */
  readonly days?: number
  /** A key that works until it is revoked. Never the default: it has to be asked for. */
  readonly neverExpires?: boolean
}

/**
 * Makes a key for a teammate on the access list. The key itself is in the
 * answer and nowhere else: it can't be shown again.
 */
export const createKey = Effect.fn('apiKeys.createKey')(function* (asked: NewKey) {
  const name = asked.name.trim()
  const email = asked.email.trim().toLowerCase()

  if (name === '' || name.length > 80) {
    return yield* new Invalid({ message: 'Give the key a name of up to 80 characters' })
  }

  if (asked.days !== undefined && !(Number.isInteger(asked.days) && asked.days >= 1)) {
    return yield* new Invalid({ message: 'A key expires after a whole number of days, 1 or more' })
  }

  if (asked.neverExpires && asked.days !== undefined) {
    return yield* new Invalid({ message: 'A key expires after some days or never: say one' })
  }

  const problem = yield* (yield* Vault).problem

  if (problem !== null) {
    return yield* new Invalid({ message: `API keys are kept sealed by the vault. ${problem}` })
  }

  const people = yield* (yield* Auth).listUsers
  const person = people.map(toCrmUser).find((user) => user?.email.toLowerCase() === email)

  if (!person) {
    return yield* new Invalid({
      message: `${asked.email} is not a teammate who can use this Spool: they must have signed in once, and be on the access list`,
    })
  }

  const now = yield* Clock.currentTimeMillis
  const secret = randomBytes(32).toString('base64url')

  const sealed = {
    id: randomUUID(),
    userId: person.id,
    readOnly: asked.readOnly ?? false,
    expiresAt: asked.neverExpires
      ? null
      : new Date(now + (asked.days ?? DEFAULT_DAYS) * 86_400_000),
  }

  const row = yield* (yield* Store).insert(ApiKey, {
    ...sealed,
    name,
    digest: yield* sealKey(sealed, secret),
  })

  return { key: `${PREFIX}${row.id}_${secret}`, info: infoOf(row) }
})

/** Every key, newest first, revoked ones included. */
export const listKeys = Effect.fn('apiKeys.listKeys')(function* () {
  const rows = yield* (yield* Store).find(ApiKey, {})
  return rows.map(infoOf).toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
})

/** Revokes a key, by its id. It stops working with the next request. */
export const revokeKey = Effect.fn('apiKeys.revokeKey')(function* (id: string) {
  if (!ID.test(id)) {
    return yield* new NotFound({ what: 'Key' })
  }

  const now = yield* Clock.currentTimeMillis

  const changed = yield* (yield* Store).update(
    ApiKey,
    { where: { id }, filter: isNull('revokedAt') },
    // Its seal goes with it: a revoked key can't be brought back by clearing the date.
    { revokedAt: new Date(now), digest: '' },
  )

  if (changed === 0 && !(yield* (yield* Store).first(ApiKey, { where: { id } }))) {
    return yield* new NotFound({ what: 'Key' })
  }

  return changed === 1
})
