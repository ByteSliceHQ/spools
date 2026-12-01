import { createHash } from 'node:crypto'

import { Clock, Duration, Effect } from 'effect'
import { z } from 'zod'

import { Vault } from './runtime/vault'
import { portalBookkeeping } from './scopes'
import { and, eq, lte } from './store/query'
import { Store } from './store/store'
import { IdempotentRequest } from './store/tables'

/**
 * Idempotent requests: a write sent with an `Idempotency-Key` header runs
 * once. An offline queue sends the same key on every retry of one change, and
 * gets the first answer back however many times it asks.
 *
 * - The first answer under a key below 500 is kept, and given again to every
 *   repeat of the same request with `Idempotent-Replayed: true`: same status,
 *   same body, same type.
 * - The same key on the same endpoint with another body is 409 `key_reused`.
 * - A copy that arrives while the first is still running is 409 `in_progress`
 *   with `Retry-After`, on this server or any other.
 * - A request that fails (500 or worse, an error, the caller going away)
 *   releases its key, so the retry runs. A claim left behind by a server that
 *   stopped counts as gone after a minute.
 * - Answers are kept a week unless the route says otherwise, sealed by the
 *   `Vault` when the Spool has one (each for its own row and caller), and
 *   swept as the caller sends more.
 *
 * The claim is the insert: the unique index on (caller, endpoint, key) lets one
 * row in, whichever server tries, and the others read what it holds. Taking
 * over a claim that has gone stale is one conditional update, which only one
 * server can make. Nothing is read and then written.
 */

/** A key is 8 to 128 letters, digits, dashes or underscores (a UUID fits). */
const KEY = /^[A-Za-z0-9_-]{8,128}$/

/** How long a claim may stay unanswered before it counts as left behind. */
export const PENDING_MS = 60_000

/** How long an answer is kept to give again, unless a route says. */
export const KEEP_FOR: Duration.Input = '7 days'

/** What a request says of its key: none, one, or something that isn't one. */
export type KeyRead = { readonly key: string } | 'none' | 'invalid'

/** The `Idempotency-Key` of a request. */
export function idempotencyKey(headers: Headers): KeyRead {
  const key = headers.get('idempotency-key')

  if (key === null) {
    return 'none'
  }

  return KEY.test(key) ? { key } : 'invalid'
}

/** What a request is, for the keys it may claim. */
export type Claim = {
  /** Whose key it is: "staff:<user id>" or "portal:<portal>:<member id>". */
  readonly caller: string
  /** "POST /api/field/jobs/1/log". */
  readonly endpoint: string
  readonly key: string
  /** The request's body, as it was read. */
  readonly body: string
}

const PENDING = 0

/** What a refusal says: a code, nothing more. */
type Refusal = { readonly error: 'in_progress' | 'key_reused' }

const answer = (body: Refusal, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })

const inProgress = () => answer({ error: 'in_progress' }, 409, { 'Retry-After': '2' })

/** What an answer is sealed for: its own row, caller and key, so it opens nowhere else. */
const ownerOf = (id: string, claim: Claim) => `idempotent:${id}:${claim.caller}:${claim.key}`

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

/** The kept answer of a claim, as a response that says it is one. */
const replayOf = Effect.fn('idempotency.replay')(function* (
  row: NonNullable<typeof IdempotentRequest.row>,
  claim: Claim,
) {
  const kept = row.answer ?? '{}'

  const body = row.sealed
    ? (yield* (yield* Vault).open(kept, ownerOf(row.id, claim), z.string())).value
    : kept

  return new Response(body, {
    status: row.status,
    headers: {
      'Content-Type': row.contentType ?? 'application/json',
      'Cache-Control': 'no-store',
      'Idempotent-Replayed': 'true',
    },
  })
})

/**
 * Runs `work` once per key: its first answer below 500 is kept and given again
 * for the same request. The caller has checked who is asking already.
 */
export const replayable = <E, R>(
  claim: Claim,
  work: Effect.Effect<Response, E, R>,
  options: { keepFor?: Duration.Input } = {},
) =>
  // The table is the server's own: nobody's portal reaches it, and it is no record's.
  portalBookkeeping(
    Effect.gen(function* () {
      const store = yield* Store
      const now = yield* Clock.currentTimeMillis
      const fingerprint = digest(claim.body)
      const keepMs = Duration.toMillis(Duration.fromInputUnsafe(options.keepFor ?? KEEP_FOR))
      const expiresAt = new Date(now + keepMs)
      const which = { caller: claim.caller, endpoint: claim.endpoint, key: claim.key }

      const claimed = yield* store
        .insert(IdempotentRequest, { ...which, fingerprint, status: PENDING, expiresAt })
        .pipe(
          Effect.map((row) => row.id),
          // Another copy holds the key: what it holds decides.
          Effect.catchTag('DatabaseError', () => Effect.succeed(null)),
        )

      let id = claimed

      if (id === null) {
        const held = yield* store.first(IdempotentRequest, { where: which })

        if (!held) {
          return inProgress()
        }

        const stale =
          held.expiresAt.getTime() <= now ||
          (held.status === PENDING && now - held.createdAt.getTime() >= PENDING_MS)

        if (!stale) {
          if (held.fingerprint !== fingerprint) {
            return answer({ error: 'key_reused' }, 409)
          }

          return held.status === PENDING ? inProgress() : yield* replayOf(held, claim)
        }

        // Left behind, or past keeping: taken over by whichever server changes it first. Each
        // condition stops holding once it is taken, so only one can.
        const takenOver = yield* store.update(
          IdempotentRequest,
          {
            where: { id: held.id },
            filter:
              held.expiresAt.getTime() <= now
                ? lte('expiresAt', new Date(now))
                : and(eq('status', PENDING), lte('createdAt', new Date(now - PENDING_MS))),
          },
          {
            fingerprint,
            status: PENDING,
            answer: null,
            sealed: false,
            contentType: null,
            createdAt: new Date(now),
            expiresAt,
          },
        )

        if (takenOver === 0) {
          return inProgress()
        }

        id = held.id
      }

      const mine = id
      const release = store.remove(IdempotentRequest, { where: { id: mine, status: PENDING } })

      // An error, a defect or the caller going away: the key is let go, so a retry runs.
      const response = yield* work.pipe(Effect.onError(() => Effect.ignore(release)))

      if (response.status >= 500) {
        yield* release
        return response
      }

      const text = yield* Effect.promise(() => response.clone().text())
      const vault = yield* Vault

      // Sealed when the Spool has a vault. A vault that fails to seal leaves the answer's status
      // kept without its body: the change is not made twice, and nothing is kept in the clear.
      const kept =
        (yield* vault.problem) === null
          ? yield* vault.seal(text, ownerOf(mine, claim)).pipe(
              Effect.map((sealed) => ({ answer: sealed, sealed: true })),
              Effect.catch((error) =>
                Effect.as(
                  Effect.logError(`[idempotency] the answer could not be sealed: ${error.message}`),
                  { answer: null, sealed: false },
                ),
              ),
            )
          : { answer: text, sealed: false }

      yield* store.update(
        IdempotentRequest,
        { where: { id: mine, status: PENDING } },
        { status: response.status, ...kept, contentType: response.headers.get('content-type') },
      )

      // This caller's answers past keeping: a few at a time, as they send more.
      yield* store.remove(IdempotentRequest, {
        filter: and(eq('caller', claim.caller), lte('expiresAt', new Date(now))),
      })

      return response
    }),
  )
