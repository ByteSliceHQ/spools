/**
 * Where the app's front end is. Spools draws nothing, yet a few of its answers
 * send a browser back to a page: after connecting an account, when a link is
 * opened signed out, and from the unsubscribe link in an email. Those pages
 * are the front end's, and this says where they are (`frontEnd` in
 * `defineSpool`). Without it they are at these paths on the server's own
 * origin, which is where a front end served beside the API has them.
 */
export type FrontEnd = {
  /**
   * The front end's origin, when it is not the server's own:
   * "https://app.acme.com". The paths below are added to it.
   */
  readonly url?: string
  /** The sign-in page. A browser signed out is sent here. Default "/sign-in". */
  readonly signIn?: string
  /**
   * The page a teammate connects accounts on. They are sent back here after
   * connecting one, with `connected=<id>` or `error=<message>` in the address.
   * Default "/integrations".
   */
  readonly integrations?: string
  /**
   * The page the unsubscribe link in an email opens, with the signed token as
   * `t` in the address; its button calls the `email.unsubscribe` operation.
   * Without it the link opens the server's own bare confirmation at
   * "/unsubscribe".
   */
  readonly unsubscribe?: string
}

export type FrontEndPage = 'signIn' | 'integrations' | 'unsubscribe'

const DEFAULTS: Record<FrontEndPage, string> = {
  signIn: '/sign-in',
  integrations: '/integrations',
  unsubscribe: '/unsubscribe',
}

/** What this process's Spool says of its front end. Before one is defined (a test of one adapter), nothing. */
const said = (): FrontEnd => globalThis.spoolsSpool?.frontEnd ?? {}

/** A front end's page as an address: a path on this origin, or the whole address when the front end is elsewhere. */
export function pageAddress(
  frontEnd: FrontEnd,
  page: FrontEndPage,
  search?: Record<string, string>,
): string {
  const path = frontEnd[page] ?? DEFAULTS[page]
  const base = /^https?:\/\//.test(path) ? '' : (frontEnd.url ?? '').replace(/\/+$/, '')
  const query = search && Object.keys(search).length > 0 ? `?${new URLSearchParams(search)}` : ''

  return `${base}${path.startsWith('/') || base === '' ? path : `/${path}`}${query}`
}

/** A page of this Spool's front end. */
export const frontEndPage = (page: FrontEndPage, search?: Record<string, string>): string =>
  pageAddress(said(), page, search)

/** A page of this Spool's front end as a whole address, for a link that leaves the browser (an email): on `origin` unless the front end is elsewhere. */
export const pageFrom = (
  origin: string,
  page: FrontEndPage,
  search?: Record<string, string>,
): string => {
  const address = frontEndPage(page, search)

  return /^https?:\/\//.test(address) ? address : `${origin.replace(/\/+$/, '')}${address}`
}

/** Whether the app said where its unsubscribe page is: without one the server answers the link itself. */
export const hasUnsubscribePage = (): boolean => said().unsubscribe !== undefined

/** Sends a browser to a page of the front end. */
export const toPage = (
  page: FrontEndPage,
  search?: Record<string, string>,
  headers?: Record<string, string>,
): Response =>
  new Response(null, { status: 302, headers: { location: frontEndPage(page, search), ...headers } })
