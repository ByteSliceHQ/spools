// The development sign-in needs no renewal. A Clerk host can also pass
// its SDK's getToken directly (docs/front-ends.md).
type BrowserSession = { Clerk?: { session?: { getToken: () => Promise<string | null> } | null } }

export async function beforeRequest() {
  if (typeof window !== 'undefined') {
    const browser: Window & BrowserSession = window
    await browser.Clerk?.session?.getToken()
  }
}
