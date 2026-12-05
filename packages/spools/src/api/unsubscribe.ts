import { Effect } from 'effect'

import { suppress, verifyUnsubscribeToken } from '../server/email'
import { publicRoute } from '../server/runtime/boundary'

/**
 * One-click unsubscribe from a mail client (RFC 8058, List-Unsubscribe-Post),
 * answered on POST /unsubscribe. The signed token in the link says who.
 */
const unsubscribe = publicRoute('email.unsubscribeOneClick', (request) =>
  Effect.gen(function* () {
    const token = new URL(request.url).searchParams.get('t') ?? ''
    const email = yield* verifyUnsubscribeToken(token)

    if (!email) {
      return new Response('Invalid token', { status: 400 })
    }

    yield* suppress(email, 'unsubscribed')
    return new Response('Unsubscribed', { status: 200 })
  }),
)

const page = (body: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unsubscribe</title></head><body>${body}</body></html>`,
    {
      status,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    },
  )

/**
 * What a person sees when they follow the link in an email and the front end
 * has no unsubscribe page of its own (`frontEnd.unsubscribe` in `defineSpool`):
 * one button, which posts back here. A link that leads nowhere would keep
 * people on a list they asked to leave, so the server answers it itself.
 * Opening the link changes nothing: mail scanners follow links, and only the
 * button unsubscribes.
 */
const confirm = publicRoute('email.unsubscribePage', (request) =>
  Effect.gen(function* () {
    const token = new URL(request.url).searchParams.get('t') ?? ''

    if (!(yield* verifyUnsubscribeToken(token))) {
      return page('<p>This unsubscribe link is invalid.</p>', 400)
    }

    return page(
      `<form method="post" action="/unsubscribe?t=${encodeURIComponent(token)}"><p>Stop receiving these emails?</p><button type="submit">Unsubscribe</button></form>`,
    )
  }),
)

/** The link in an email, opened by a person (GET) or posted to by a mail client or the page's button. */
export const unsubscribeHandlers = { GET: confirm, POST: unsubscribe }
