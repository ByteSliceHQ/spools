/**
 * The web framework a Spool is mounted in, as far as the boundary needs it.
 *
 * Most of the boundary is handed its `Request` (a route, the HTTP API). A server
 * function is not: TanStack Start keeps the request it is serving to itself, and
 * says the answer's status and headers the same way. So the binding for a
 * framework that works like that tells the boundary how to ask
 * (src/start.ts does, for TanStack Start), and nothing in the
 * framework-free server imports a web framework to find out.
 *
 * A Spool with no such framework (a headless one, a script, a test) installs
 * none: its requests arrive as arguments.
 */
export type Host = {
  /** The request being served. Throws outside one. */
  readonly request: () => Request
  /** Sets a header on the answer to the request being served. */
  readonly setHeader: (name: string, value: string) => void
  /** Sets the status of the answer to the request being served. */
  readonly setStatus: (status: number) => void
}

declare global {
  // Kept on `globalThis` like the runtime, so a dev reload doesn't lose it.
  var spoolsHost: Host | undefined
}

/** Says which web framework serves this process. Called once, by the framework's binding. */
export const installHost = (host: Host): void => {
  globalThis.spoolsHost = host
}

/** The installed host. A server function with none is a mistake in how the Spool is mounted. */
export const host = (): Host => {
  const installed = globalThis.spoolsHost

  if (!installed) {
    throw new Error(
      'A server function was called with no web framework installed. Import `@swirls/spools/start` in src/start.ts (TanStack Start), or call the operation through the HTTP API instead.',
    )
  }

  return installed
}

/** The request being served, or null: with no host, or outside a request (a schedule, a script). */
export const hostRequest = (): Request | null => {
  try {
    return globalThis.spoolsHost?.request() ?? null
  } catch {
    return null
  }
}
