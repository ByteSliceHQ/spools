import { createHash, randomUUID } from 'node:crypto'

import { Cause, Clock, Duration, Effect, Fiber, Schedule } from 'effect'
import { z } from 'zod'

import { Vault } from './runtime/vault'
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
 * person, the same access. Only the calls on the idempotency table itself
 * (`ledgerOf`) are the server's bookkeeping.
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

/** The largest body kept to give again: a larger one is kept as withheld (its status, not its body). */
export const KEEP_BODY_BYTES = 256_000

/** What a repeat whose first answer's body was not kept is answered with, beside its status. */
export const WITHHELD = { replayed: true, body: 'withheld' } as const

/** The longest an answer may be kept: past it a `keepFor` is a mistake, not a choice. */
const KEEP_AT_MOST_MS = 10 * 365 * 86_400_000

/** How long `keepFor` says, in whole milliseconds, or null when it isn't a span above 0 (and sane). */
function keepingMs(input: Duration.Input): number | null {
  const duration = Duration.fromInput(input)

  if (duration._tag === 'None') {
    return null
  }

  const ms = Duration.toMillis(duration.value)
  return Number.isSafeInteger(Math.ceil(ms)) && ms > 0 && ms <= KEEP_AT_MOST_MS
    ? Math.ceil(ms)
    : null
}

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
  /**
   * Whose key it is: "staff:<user id>" for a teammate's `apiRoute`, "app:<caller>"
   * for an app's own endpoint (`idempotent` in @swirls/spools/extensions). Always
   * a verified identity, never anything the request says of itself.
   */
  readonly caller: string
  /** "POST /api/field/jobs/1/log?draft=1": the method, path and query. */
  readonly endpoint: string
  readonly key: string
  /** The request's body, as it was read. */
  readonly body: string
  /**
   * What the caller could reach when they asked (`accessMark` in boundary.ts). A kept answer is
   * sealed for it, so a repeat by the same caller whose access has since changed gets the first
   * answer's status and not its body: what they were shown then may not be theirs to see now.
   */
  readonly access?: string | undefined
}

const PENDING = 0

/** What a refusal says: a code, nothing more. */
type Refusal = { readonly error: 'in_progress' | 'key_reused' }

const answer = (body: Refusal, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })

const inProgress = () => answer({ error: 'in_progress' }, 409, { 'Retry-After': '2' })

/** What an answer is sealed for: its own row, caller and key, so it opens nowhere else. */
const ownerOf = (id: string, claim: Claim) =>
  `idempotent:${id}:${claim.caller}:${claim.key}${claim.access === undefined ? '' : `:${claim.access}`}`

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

type Row = NonNullable<typeof IdempotentRequest.row>
type Insert = NonNullable<typeof IdempotentRequest.insert>

/**
 * The idempotency table's own calls, and nothing else: the table is no
 * record's, so no scope or role holds it. The route's work is never run
 * through here: inside it the person and their access are exactly what they
 * would be without a key.
 */
const ledgerOf = (store: StoreShape) => ({
  insert: (values: Insert) => store.insert(IdempotentRequest, values),
  first: (which: Which<Row>) => store.first(IdempotentRequest, { ...which }),
  update: (which: Which<Row>, changes: Partial<Insert>) =>
    store.update(IdempotentRequest, which, changes),
  remove: (which: Which<Row>) => store.remove(IdempotentRequest, which),
})

/** The kept answer of a claim, as a response that says it is one. */
const replayOf = Effect.fn('idempotency.replay')(function* (row: Row, claim: Claim) {
  const headers = new Headers({
    'Content-Type': row.contentType ?? 'application/json',
    'Cache-Control': 'no-store',
    'Idempotent-Replayed': 'true',
  })

  // Kept without its body (no vault, one that failed to seal, a body too large or still streaming):
  // the status, a small fixed body that says so, and what the body was when that is known.
  if (row.answer === null || row.answer === undefined) {
    headers.set('Idempotent-Body', 'withheld')
    headers.set('Content-Type', 'application/json')

    if (row.answerDigest) {
      headers.set('Idempotent-Body-SHA256', row.answerDigest)
    }

    const bodiless = row.status === 204 || row.status === 205 || row.status === 304
    return new Response(bodiless ? null : JSON.stringify(WITHHELD), { status: row.status, headers })
  }

  const withheld = () => {
    headers.set('Idempotent-Body', 'withheld')
    headers.set('Content-Type', 'application/json')
    return new Response(JSON.stringify(WITHHELD), { status: row.status, headers })
  }

  // Nothing is kept in the clear, so an answer that says it was is not given.
  if (!row.sealed) {
    return withheld()
  }

  // Sealed for the caller as they were. One whose access has changed since can't open it, and gets
  // the status alone: the change was made, and what it showed is no longer theirs for the asking.
  return yield* (yield* Vault).open(row.answer, ownerOf(row.id, claim), z.string()).pipe(
    Effect.map((opened) => new Response(opened.value, { status: row.status, headers })),
    Effect.catchTag('VaultError', () => Effect.succeed(withheld())),
  )
})

/**
 * Runs `work` once per key: its first answer below 500 is kept and given again
 * for the same request. The caller has checked who is asking already.
 *
 * `work` runs as it is given, in the caller's own context: nothing here
 * changes who it runs for or what it reaches.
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
    const keepMs = keepingMs(options.keepFor ?? KEEP_FOR)

    // The route's own setting: a bug in the route when it isn't a span of time above nothing.
    if (keepMs === null) {
      return yield* Effect.die(
        new Error('replayable: `keepFor` must be a duration above 0 and under ten years'),
      )
    }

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

    // Renewed while the work runs, so a slow request is not taken for one left behind. A fiber of
    // its own beside the work: whatever becomes of it (a failure, a defect) it can neither end the
    // work nor interrupt it, and it is stopped when the work ends, whichever way.
    const renewOnce = Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis
      yield* ledger.update({ where: mine }, { createdAt: new Date(at) })
    }).pipe(Effect.ignoreCause)

    const renewal = yield* Effect.forkChild(
      renewOnce.pipe(
        Effect.delay(options.renewEvery ?? Duration.millis(RENEW_MS)),
        Effect.repeat(Schedule.forever),
        Effect.catchCause(() => Effect.void),
      ),
    )

    // An error, a defect or the caller going away: the key is let go, so a retry runs.
    const response = yield* work.pipe(
      Effect.onError(() => Effect.ignore(release)),
      Effect.ensuring(Fiber.interrupt(renewal)),
    )

    if (response.status >= 500) {
      yield* Effect.ignore(release)
      return response
    }

    // The work is done and its change made: from here nothing may fail the request, nor leave the
    // key so a retry would make the change again. What can't be kept is kept as withheld.
    yield* keepAnswer(ledger, mine, claim, response).pipe(
      Effect.catchCause((cause) =>
        Effect.logError(
          `[idempotency] the answer to ${claim.endpoint} could not be kept: a repeat may run it again`,
          Cause.pretty(cause),
        ),
      ),
    )

    // This caller's answers past keeping: a few at a time, as they send more.
    yield* Effect.ignore(
      ledger.remove({
        filter: and(eq('caller', claim.caller), lte('expiresAt', new Date(now))),
      }),
    )

    return response
  })

/** A body's declared length (`Content-Length`), or null when it declares none (or nonsense). */
const declaredLength = (headers: Headers) => {
  const text = headers.get('content-length')?.trim() ?? ''
  const length = /^\d{1,15}$/.test(text) ? Number(text) : Number.NaN
  return Number.isSafeInteger(length) ? length : null
}

/**
 * Whether a response is a stream by what it says: an event stream, or a body
 * sent in chunks as it is made.
 */
const saysStream = (headers: Headers) =>
  (headers.get('content-type') ?? '').includes('text/event-stream') ||
  /\bchunked\b/i.test(headers.get('transfer-encoding') ?? '')

/**
 * A response's body, for keeping: the text, or null when it is not to be kept.
 * Nothing here races a clock, so a busy server keeps what an idle one would:
 *
 * - A stream by what it says (`saysStream`), or a body declared larger than
 *   `KEEP_BODY_BYTES`, is not read at all.
 * - A body that declares its length is finite: it is read whole, however
 *   slowly it comes, up to `KEEP_BODY_BYTES`.
 * - A body that declares nothing is kept when it is already in memory (a
 *   string, JSON, bytes, a blob): every read of it is answered without the
 *   server turning to anything else. A read still waiting when the server
 *   turns to other work (a macrotask) is a body made as it goes, a stream,
 *   and is not kept.
 *
 * Read from a copy, so the caller's response is untouched.
 */
const keptText = (response: Response) =>
  Effect.gen(function* () {
    const declared = declaredLength(response.headers)

    if (saysStream(response.headers) || (declared !== null && declared > KEEP_BODY_BYTES)) {
      return null
    }

    const copy = response.clone().body

    if (!copy) {
      return ''
    }

    return yield* Effect.promise(() =>
      readCapped(copy.getReader(), declared === null ? 'in memory' : 'declared'),
    )
  })

const WAITING = Symbol('waiting')

/** Settles once the server turns to other work: after every read already answerable is. */
const turn = () => new Promise<typeof WAITING>((resolve) => setTimeout(() => resolve(WAITING), 0))

/**
 * The text a reader gives, or null when it gives more than `KEEP_BODY_BYTES`,
 * fails, or (`in memory`) has a read still waiting when the server turns to
 * other work. What isn't read is let go (the reader is cancelled), and the
 * caller's own copy of the body goes on as it was.
 */
async function readCapped(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  body: 'in memory' | 'declared',
): Promise<string | null> {
  const parts: Uint8Array[] = []
  let size = 0

  const whole = async () => {
    for (;;) {
      const next = reader.read()
      const read = body === 'in memory' ? await Promise.race([next, turn()]) : await next

      if (read === WAITING) {
        return null
      }

      if (read.done) {
        return Buffer.concat(parts).toString('utf8')
      }

      size += read.value.byteLength

      if (size > KEEP_BODY_BYTES) {
        return null
      }

      parts.push(read.value)
    }
  }

  const text = await whole().catch(() => null)
  // Not waited for: a copy's cancel settles only once the caller's copy is done too.
  void reader.cancel().catch(() => undefined)
  return text
}

/**
 * Keeps a claim's answer: sealed by the vault, or withheld (its status, and
 * the body's SHA-256 when it was read). The write is tried a few times; it is
 * the one thing that stops a repeat running the change again.
 */
const keepAnswer = (
  ledger: ReturnType<typeof ledgerOf>,
  mine: Which<Row>['where'],
  claim: Claim,
  response: Response,
) =>
  Effect.gen(function* () {
    const text = yield* keptText(response)
    const vault = yield* Vault

    const withheld = {
      answer: null,
      sealed: false,
      answerDigest: text === null ? null : digest(text),
    }

    // Sealed when the Spool has a vault. Without one, with one that fails to seal, or for a body
    // not kept, the answer's status is kept and not the body: nothing is kept in the clear.
    const kept =
      text !== null && (yield* vault.problem) === null
        ? yield* vault.seal(text, ownerOf(String(mine?.id), claim)).pipe(
            Effect.map((sealed) => ({ answer: sealed, sealed: true, answerDigest: null })),
            Effect.catchCause((cause) =>
              Effect.as(
                Effect.logError(
                  '[idempotency] the answer could not be sealed',
                  Cause.pretty(cause),
                ),
                withheld,
              ),
            ),
          )
        : withheld

    yield* ledger
      .update(
        { where: mine },
        { status: response.status, ...kept, contentType: response.headers.get('content-type') },
      )
      .pipe(Effect.retry({ schedule: Schedule.spaced('100 millis'), times: 3 }))
  })
