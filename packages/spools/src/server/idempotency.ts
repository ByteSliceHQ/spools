import { createHash, randomUUID } from 'node:crypto'

import { Clock, Duration, Effect, Schedule } from 'effect'
import { z } from 'zod'

import { Vault } from './runtime/vault'
import { portalBookkeeping } from './scopes'
import { and, eq, lte, type Which } from './store/query'
import { Store, type StoreShape } from './store/store'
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
 *   releases its key, so the retry runs. A running claim is renewed every
 *   few seconds, so a slow request keeps it; one left behind by a server that
 *   stopped counts as gone a minute after it was last renewed. A claim is let
 *   go, renewed or answered only by the request that holds it (`claim`), never
 *   by one whose claim was taken over.
 * - Answers are kept a week unless the route says otherwise, sealed by the
 *   `Vault` when the Spool has one (each for its own row and caller), and
 *   swept as the caller sends more. Without a vault no body is kept: a repeat
 *   gets the first answer's status, an empty body and
 *   `Idempotent-Body: withheld`, with the SHA-256 of the body it had
 *   (`Idempotent-Body-SHA256`). An answer is never kept in the clear.
 *
 * The route's own work runs exactly as it would without a key: the same
 * member, the same portal guard, the same access. Only the calls on the
 * idempotency table itself (`ledgerOf`) are the server's bookkeeping.
 *
 * The claim is the insert: the unique index on (caller, endpoint, key) lets one
 * row in, whichever server tries, and the others read what it holds. Taking
 * over a claim that has gone stale is one conditional update, which only one
 * server can make. Nothing is read and then written.
 */

/** A key is 8 to 128 letters, digits, dashes or underscores (a UUID fits). */
const KEY = /^[A-Za-z0-9_-]{8,128}$/

/** How long a claim may stay unrenewed before it counts as left behind. */
export const PENDING_MS = 60_000

/** How often a running claim is renewed: well inside `PENDING_MS`. */
export const RENEW_MS = 10_000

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
  /** Whose key it is: "staff:<user id>" or "portal:<portal>:<member id>:<user id>". */
  readonly caller: string
  /** "POST /api/field/jobs/1/log?draft=1": the method, path and query. */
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

type Row = NonNullable<typeof IdempotentRequest.row>
type Insert = NonNullable<typeof IdempotentRequest.insert>

/**
 * The idempotency table's own calls, and nothing else, as the server's
 * bookkeeping: the table is no record's, and no portal reaches it, so each
 * call lifts a portal member's guard (`portalBookkeeping`) for itself alone.
 * The route's work is never run through here: inside it the member, their
 * portal's guard and their access are exactly what they would be without a key.
 */
const ledgerOf = (store: StoreShape) => ({
  insert: (values: Insert) => portalBookkeeping(store.insert(IdempotentRequest, values)),
  first: (which: Which<Row>) => portalBookkeeping(store.first(IdempotentRequest, { ...which })),
  update: (which: Which<Row>, changes: Partial<Insert>) =>
    portalBookkeeping(store.update(IdempotentRequest, which, changes)),
  remove: (which: Which<Row>) => portalBookkeeping(store.remove(IdempotentRequest, which)),
})

/** The kept answer of a claim, as a response that says it is one. */
const replayOf = Effect.fn('idempotency.replay')(function* (row: Row, claim: Claim) {
  const headers = new Headers({
    'Content-Type': row.contentType ?? 'application/json',
    'Cache-Control': 'no-store',
    'Idempotent-Replayed': 'true',
  })

  // Kept without its body (no vault, or one that failed to seal): the status, and what the body was.
  if (row.answer === null || row.answer === undefined) {
    headers.set('Idempotent-Body', 'withheld')

    if (row.answerDigest) {
      headers.set('Idempotent-Body-SHA256', row.answerDigest)
    }

    return new Response(null, { status: row.status, headers })
  }

  const body = row.sealed
    ? (yield* (yield* Vault).open(row.answer, ownerOf(row.id, claim), z.string())).value
    : row.answer

  return new Response(body, { status: row.status, headers })
})

/**
 * Runs `work` once per key: its first answer below 500 is kept and given again
 * for the same request. The caller has checked who is asking already.
 *
 * `work` runs as it is given, in the caller's own context: nothing here
 * changes who it runs for or what it reaches. Only the idempotency table's
 * calls (`ledgerOf`) are lifted past a portal's guard.
 */
export const replayable = <E, R>(
  claim: Claim,
  work: Effect.Effect<Response, E, R>,
  options: {
    keepFor?: Duration.Input
    /** How often the running claim is renewed (`RENEW_MS`); tests make it short. */
    renewEvery?: Duration.Input
  } = {},
) =>
  Effect.gen(function* () {
    const ledger = ledgerOf(yield* Store)
    const now = yield* Clock.currentTimeMillis
    const fingerprint = digest(claim.body)
    const keepMs = Duration.toMillis(Duration.fromInputUnsafe(options.keepFor ?? KEEP_FOR))
    const expiresAt = new Date(now + keepMs)
    const which = { caller: claim.caller, endpoint: claim.endpoint, key: claim.key }
    // This request's own claim: only it lets the key go, renews it or answers it.
    const token = randomUUID()

    const claimed = yield* ledger
      .insert({ ...which, fingerprint, status: PENDING, expiresAt, claim: token })
      .pipe(
        Effect.map((row) => row.id),
        // Another copy holds the key: what it holds decides.
        Effect.catchTag('DatabaseError', () => Effect.succeed(null)),
      )

    let id = claimed

    if (id === null) {
      const held = yield* ledger.first({ where: which })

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
      const takenOver = yield* ledger.update(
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
          answerDigest: null,
          sealed: false,
          contentType: null,
          claim: token,
          createdAt: new Date(now),
          expiresAt,
        },
      )

      if (takenOver === 0) {
        return inProgress()
      }

      id = held.id
    }

    const mine = { id, status: PENDING, claim: token }
    const release = ledger.remove({ where: mine })

    // Renewed while the work runs, so a slow request is not taken for one left behind.
    // It never ends by itself: it stops when the work does, whichever way.
    const renewing = Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis
      yield* ledger.update({ where: mine }, { createdAt: new Date(at) })
    }).pipe(
      Effect.ignore,
      Effect.delay(options.renewEvery ?? Duration.millis(RENEW_MS)),
      Effect.repeat(Schedule.forever),
      Effect.andThen(Effect.never),
    )

    // An error, a defect or the caller going away: the key is let go, so a retry runs.
    const response = yield* Effect.raceFirst(work, renewing).pipe(
      Effect.onError(() => Effect.ignore(release)),
    )

    if (response.status >= 500) {
      yield* release
      return response
    }

    const text = yield* Effect.promise(() => response.clone().text())
    const vault = yield* Vault

    // Sealed when the Spool has a vault. Without one, or with one that fails to seal, the
    // answer's status is kept with what its body was and not the body: the change is not made
    // twice, and nothing is kept in the clear.
    const withheld = { answer: null, sealed: false, answerDigest: digest(text) }

    const kept =
      (yield* vault.problem) === null
        ? yield* vault.seal(text, ownerOf(id, claim)).pipe(
            Effect.map((sealed) => ({ answer: sealed, sealed: true, answerDigest: null })),
            Effect.catch((error) =>
              Effect.as(
                Effect.logError(`[idempotency] the answer could not be sealed: ${error.message}`),
                withheld,
              ),
            ),
          )
        : withheld

    yield* ledger.update(
      { where: mine },
      { status: response.status, ...kept, contentType: response.headers.get('content-type') },
    )

    // This caller's answers past keeping: a few at a time, as they send more.
    yield* ledger.remove({
      filter: and(eq('caller', claim.caller), lte('expiresAt', new Date(now))),
    })

    return response
  })
