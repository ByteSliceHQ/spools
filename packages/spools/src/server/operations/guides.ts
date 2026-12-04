import { Effect } from 'effect'

import * as guides from '../guides'
import { staff } from './define'

/**
 * What a person may change about guides: their own progress, and nothing
 * else. Neither operation takes a user id; it is always the signed-in person's.
 * What they have seen arrives with the session (`session.get`). Each is defined
 * once here (operations/define.ts) and reached by the interface's server
 * functions (src/server/guides.functions.ts), the HTTP API and the server's own
 * code alike.
 */

/** A guide was finished or dismissed: don't offer it to this person again. */
export const markGuide = staff('guides.mark', {
  kind: 'write',
  summary:
    'Record that the signed-in person finished or dismissed a guide, so it is not offered again.',
  input: guides.markInput,
  run: ({ data, user }) =>
    guides.markGuide(user.id, data.id, data.outcome).pipe(Effect.as({ ok: true })),
})

/** Stop offering this person guides, or start again. */
export const setGuideOffers = staff('guides.setOffers', {
  kind: 'write',
  summary: 'Stop offering the signed-in person guides, or start again.',
  input: guides.offersInput,
  run: ({ data, user }) => guides.setGuideOffers(user.id, data.on).pipe(Effect.as({ ok: true })),
})
