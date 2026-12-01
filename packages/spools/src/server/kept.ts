import { Effect } from 'effect'

import { sameValue } from '../crm/rules'
import { mustNotBePortal } from './portal-access'
import { fieldOfKey } from './record-rules'
import * as records from './records'
import type { CrmValue, RecordInput } from './records'
import { Invalid } from './runtime/errors'
import { asSystem } from './scopes'
import { getObject } from './spool'
import { Store } from './store/store'

/**
 * Kept fields: values the server keeps on a record for itself (a count of
 * open visits, a flag that a notice went out, when it last did), written by
 * `writeKeptFields` in `@swirls/spools/extensions`.
 *
 * Why it may skip what every other write goes through:
 *
 * - **Only `readonly` fields.** A field the config marks `readonly` is one no
 *   person writes (src/crm/rules.ts): not a teammate, not the assistant, not a
 *   portal member. So a write here hides no person's change from the
 *   timeline, a hook or an automation; there is none to tell. Any other field
 *   is refused, so this is no way around a hook for a field people write.
 * - **As the server, said out loud.** It runs as `asSystem` would, so role
 *   access and record scopes don't refuse the server's own bookkeeping. In a
 *   portal member's request it is refused unless the route says `asSystem`,
 *   as everything else that reaches past the member is.
 * - **Still the record's rules.** Values are checked as any write's are, and a
 *   uniqueness rule, a `lock` (add the field to its `except` to keep it
 *   counting on a locked record) and `appendOnly` still hold. A change signal
 *   tells open pages, as for any change.
 * - **One at a time.** The record is held for the write; with `when`, it is
 *   written only if it still holds those values once held (a compare-and-set,
 *   such as claiming a notice nobody else claimed since it was read).
 */

/** What a kept write may name: `readonly` fields only. The first that isn't, or null. */
const notKept = (objectKey: string, values: RecordInput): string | null => {
  const obj = getObject(objectKey)

  return (
    Object.keys(values).find((key) => {
      const of = fieldOfKey(obj, key)
      return !of || obj.fields[of.field]?.readonly !== true
    }) ?? null
  )
}

/**
 * Writes server-owned (`readonly`) fields of one record: no timeline line, no
 * hooks, no automations. With `when`, only if the record still holds those
 * values once it is held. The record as written, or null when it is gone or
 * `when` no longer holds.
 */
export const writeKeptFields = Effect.fn('kept.writeKeptFields')(function* (
  objectKey: string,
  id: string,
  values: RecordInput,
  options: { readonly when?: Readonly<Record<string, CrmValue>> | undefined } = {},
) {
  yield* mustNotBePortal(`write kept fields of ${objectKey}`)
  const refused = notKept(objectKey, values)

  if (refused !== null) {
    return yield* new Invalid({
      message: `writeKeptFields writes only fields the config marks "readonly": "${refused}" of ${objectKey} isn't one`,
    })
  }

  const store = yield* Store

  return yield* asSystem(
    store.transaction(
      Effect.gen(function* () {
        if (!(yield* records.holdRecord(objectKey, id))) {
          return null
        }

        if (options.when) {
          const now = yield* records.getRecord(objectKey, id)

          const still =
            now !== null &&
            Object.entries(options.when).every(([key, value]) => sameValue(now[key], value))

          if (!still) {
            return null
          }
        }

        return yield* records.updateRecord(objectKey, id, values)
      }),
    ),
  )
})
