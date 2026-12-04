import { Effect } from 'effect'
import { z } from 'zod'

import { suppress, verifyUnsubscribeToken } from '../email'
import { Invalid } from '../runtime/errors'
import { open } from './define'

/**
 * Unsubscribing, for people who aren't signed in: the page's button proves
 * who they are with the signed token in the link. (Mail clients' one-click
 * unsubscribe is unsubscribe-route.ts, kept apart so the page's browser code
 * never imports it.) Defined once here (operations/define.ts) and reached by
 * the interface's server functions (src/server/email.functions.ts), the HTTP
 * API and the server's own code alike.
 */

/** The Unsubscribe button on /unsubscribe. */
export const unsubscribe = open('email.unsubscribe', {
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
