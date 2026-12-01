import { afterEach, beforeEach, describe as bunDescribe, expect } from 'bun:test'

/**
 * Every portal suite (reach, guard, rules, scopes, files) runs twice: once as
 * its requests are written, and once with each of them sent as a write that
 * carries a fresh `Idempotency-Key`. A key must never change what a member's
 * code reaches (src/server/idempotency.ts): the matrix is how that stays true
 * for every case the suites check, not only the ones a test of keys thought of.
 *
 * Suites import `describe` from here instead of `bun:test`, and build their
 * requests with `crewRequest` (portal-world.ts) or `keyed` below.
 */

export type KeyMode = 'without a key' | 'with an Idempotency-Key'

const MODES: readonly KeyMode[] = ['without a key', 'with an Idempotency-Key']

let mode: KeyMode = 'without a key'
let sent = 0

/** Whether requests are being sent with a key now. */
export const keyedNow = (): boolean => mode === 'with an Idempotency-Key'

/** A key no request has used. */
export const freshKey = (): string => `matrix-${Date.now()}-${++sent}`

/**
 * A request's method and headers as the current mode sends it: with a key, a
 * read becomes a write (a key is only taken on a write) and carries a fresh
 * key unless the test gave one of its own.
 */
export function keyed(
  method: string,
  headers: Headers,
): { readonly method: string; readonly write: boolean } {
  if (!keyedNow()) {
    return { method, write: method !== 'GET' && method !== 'HEAD' }
  }

  if (!headers.has('idempotency-key')) {
    headers.set('idempotency-key', freshKey())
  }

  return { method: method === 'GET' || method === 'HEAD' ? 'POST' : method, write: true }
}

/**
 * `describe`, once for each mode. In both, the guard on the app's code
 * (`appCodeMayRun` in src/server/runtime/access.ts) must never trip: a test
 * whose request ran, or tried to run, the app's code with a member's portal
 * lifted outside a named lift fails here, whatever its own answer looked like.
 */
export function describe(name: string, body: () => void): void {
  for (const each of MODES) {
    bunDescribe(`${name} (${each})`, () => {
      beforeEach(() => {
        mode = each
        globalThis.spoolsPortalGuardTrips = []
      })

      // Nothing outside the matrix is sent with a key it didn't ask for.
      afterEach(() => {
        mode = 'without a key'
        const trips = globalThis.spoolsPortalGuardTrips ?? []
        globalThis.spoolsPortalGuardTrips = undefined
        expect(trips).toEqual([])
      })

      body()
    })
  }
}
