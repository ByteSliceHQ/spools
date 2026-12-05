import { Effect } from 'effect'
import { z } from 'zod'

import { suppress, verifyUnsubscribeToken } from '../email'
import { Invalid } from '../runtime/errors'
import { open } from './define'

/**
 * Unsubscribing, for people who aren't signed in: a front end's unsubscribe
 * page sends the signed token from the link, which proves who they are. (Mail
 * clients' one-click unsubscribe is src/api/unsubscribe.ts.) Defined once here (operations/define.ts) and reached by the HTTP API and the server's own code alike.
 */

/** What a front end's unsubscribe page calls. */
export const unsubscribe = open('email.unsubscribe', {
  feature: 'sequences',
  kind: 'write',
  summary: 'Stop sending email to the address a signed unsubscribe token names.',
  input: z.object({ token: z.string().max(1000) }),
  run: ({ data }) =>
    Effect.gen(function* () {
      const email = yield* verifyUnsubscribeToken(data.token)

      if (!email) {
        return yield* new Invalid({ message: 'This unsubscribe link is invalid.' })
      }

      yield* suppress(email, 'unsubscribed')
      return { ok: true }
    }),
})
