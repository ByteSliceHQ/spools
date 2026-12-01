import { AsyncLocalStorage } from 'node:async_hooks'

import { Context } from 'effect'

import type { ScopeAccess } from '../../crm/scopes'

/**
 * What the program running may reach, in a Spool with record scopes
 * (src/crm/scopes.ts). Null means nobody said: a scoped table then refuses the
 * call (src/server/store/scope.ts). Set by the boundary for a signed-in person,
 * by the tool route from a signed grant, and by `asSystem` for the server's own
 * work (src/server/scopes.ts).
 */
export const CurrentAccess = Context.Reference<ScopeAccess | null>('spools/access', {
  defaultValue: () => null,
})

/**
 * The person the program running is working for, by user id, when its access
 * is a person's: set by `asUser` for someone signed in, and by the tool route
 * from a grant that was made for someone. Null for the server's own work. A
 * grant minted while it is set is that person's (`grantFor` in scopes.ts),
 * whoever the change is put down to: an assistant's update is still for the
 * person whose workflow it is.
 */
export const CurrentPerson = Context.Reference<string | null>('spools/access/person', {
  defaultValue: () => null,
})

/** One record, by its object and id. */
export type BoundRecord = { readonly objectKey: string; readonly recordId: string }

/**
 * The one record the program running may be about, when its access came from a
 * grant made for a record. Null means no such limit. The tool API reads it
 * (src/server/tools.ts).
 */
export const CurrentRecord = Context.Reference<BoundRecord | null>('spools/access/record', {
  defaultValue: () => null,
})

/**
 * A portal member a program is running for (docs/portals.md): someone who is
 * not a teammate, let in by `portalRoute` (boundary.ts) as one record of the
 * portal's roster. While it is set, every store call is held to what the
 * portal's config lets its members read and write (src/server/store/portal.ts).
 * Null for everyone else. `asSystem` and `portalBookkeeping` (src/server/scopes.ts)
 * lift it for the server's own work.
 */
export type PortalMember = {
  /** The portal's key in crm.config.json. */
  readonly portal: string
  /** The roster object, and the member's record in it. */
  readonly objectKey: string
  readonly id: string
  /** The sign-in provider's user id the request's token was issued to. */
  readonly userId: string
  /** What the timeline calls them: their roster record's name. */
  readonly name: string
}

export const CurrentPortal = Context.Reference<PortalMember | null>('spools/access/portal', {
  defaultValue: () => null,
})

/**
 * What a person may not do, object by object (role access, docs/roles.md#access):
 * the objects they never reach (`hidden`: their records are "not found") and
 * the ones they only read (src/crm/roles.ts `objectAccess`). Null when nothing
 * is kept from them. Enforced by src/server/object-access.ts; defined here, with
 * the rest of what a program is running for, so it is carried into the app's
 * code the same way.
 */
export type ObjectAccess = {
  readonly hidden: readonly string[]
  readonly readOnly: readonly string[]
}

/** What the program running may not reach, object by object. Null: nothing is kept from it. */
export const CurrentObjectAccess = Context.Reference<ObjectAccess | null>('spools/object-access', {
  defaultValue: () => null,
})

/**
 * The portal member a write is being made for while the framework's own
 * bookkeeping for it runs with the portal's guard lifted (`portalBookkeeping`
 * in src/server/scopes.ts sets it; `asSystem` clears it). Nothing it reads is
 * held to the portal: it says whose words a refusal is for, so that a message
 * never names a field or a value the member can't read, and a value is never
 * compared with a stored one they can't read (src/server/record-rules.ts).
 */
export const PortalWriter = Context.Reference<PortalMember | null>('spools/access/portal-writer', {
  defaultValue: () => null,
})

/**
 * An app's own code (a hook, a handler, a run target) is plain promises: it
 * calls back in through `@swirls/spools/extensions`, which starts a new program
 * that knows nothing of the one that called the hook. So the access is carried
 * across in the call's own async context: `fromHook` (errors.ts) puts it there,
 * and `runServer` (app.ts) takes it up. Only the caller's access is ever
 * carried, with the one record it is bound to when it came from a grant made
 * for a record: the app's code is called for that record, and what it does
 * through `@swirls/spools/extensions` is about that record too
 * (extension-api.ts). Outside a hook there is none, and nothing is assumed.
 */
type Carried = {
  readonly access: ScopeAccess | null
  readonly person: string | null
  readonly record: BoundRecord | null
  /** The portal member the app's code was called for, whose reach it keeps. */
  readonly portal?: PortalMember | null
  /** What the teammate the app's code was called for may not reach (role access). */
  readonly objects?: ObjectAccess | null
}

declare global {
  /** On the global object so every copy of this module (the app's bundle, the dev server's own) shares one. */
  var spoolsAccessCarrier: AsyncLocalStorage<Carried> | undefined
}

const carrier = (): AsyncLocalStorage<Carried> => {
  globalThis.spoolsAccessCarrier ??= new AsyncLocalStorage<Carried>()
  return globalThis.spoolsAccessCarrier
}

/** The person whose work the app's code this is running in was called for, or null. */
export const carriedPerson = (): string | null => carrier().getStore()?.person ?? null

/** The one record the app's code this is running in was called for under a grant, or null when it is bound to none. */
export const carriedRecord = (): BoundRecord | null => carrier().getStore()?.record ?? null

/** The portal member the app's code this is running in was called for, or null. */
export const carriedPortal = (): PortalMember | null => carrier().getStore()?.portal ?? null

/** What the teammate the app's code this is running in was called for may not reach, or null. */
export const carriedObjectAccess = (): ObjectAccess | null => carrier().getStore()?.objects ?? null

/**
 * Calls the app's code with the caller's access, the person it is working for,
 * the record it is bound to, the portal member and the role access it is
 * called for, in reach of what it calls back into. Without `person`, `record`,
 * `portal` or `objects`, whoever and whatever was already carried still is.
 */
export const carrying = <A>(
  access: ScopeAccess | null,
  call: () => A,
  person: string | null = carriedPerson(),
  record: BoundRecord | null = carriedRecord(),
  portal: PortalMember | null = carriedPortal(),
  objects: ObjectAccess | null = carriedObjectAccess(),
): A => carrier().run({ access, person, record, portal, objects }, call)

/** The access of whoever called the app's code this is running in, or null. */
export const carriedAccess = (): ScopeAccess | null => carrier().getStore()?.access ?? null
