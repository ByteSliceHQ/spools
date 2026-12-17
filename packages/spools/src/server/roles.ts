import { Clock, Context, Effect, Layer } from 'effect'
import { z } from 'zod'

import { heldRoles, isAdmin } from '../core/roles'
import {
  type AuthError,
  type DatabaseError,
  type ExtensionError,
  failWhen,
  fromHook,
  Invalid,
  type ScopeRefused,
  type Timeout,
} from './runtime/errors'
import { spoolConfig, spool } from './spool'
import { Store } from './store/store'
import { TeamRole } from './store/tables'
import { type StaffUser, isAllowed } from './users'

/**
 * Who holds which role (`roles` in spool.config.json; the `team_roles` table).
 *
 * A role says what someone starts from (src/core/roles.ts). Holding one is no
 * part of access control by itself: nothing here is asked when a record is read or
 * written. Roles are kept by email so that someone can be given theirs before
 * they have ever signed in, and only the people `access.admins` names set them.
 */

const address = (email: string) => email.trim().toLowerCase()

type Failure = AuthError | Timeout | ExtensionError | DatabaseError | ScopeRefused

/**
 * Where "who holds which role" comes from. There are three sources, and a Spool
 * uses one:
 *
 * - the app's own (`roles` in src/app/extensions.ts), when it has one;
 * - else the auth adapter's, when it gives one (Clerk: `clerk({ roles: ... })`);
 * - else the Spool's own table, `team_roles`, which a front end's team page writes.
 *
 * A source only says what a person holds. What a role means (`roles` in
 * spool.config.json) is the same whichever answers, and a role the config
 * doesn't have counts for nothing.
 */
export class Roles extends Context.Service<
  Roles,
  {
    /** Bypass the picker cache for authorization. */
    readonly fresh?: (
      user: Pick<StaffUser, 'id' | 'email'>,
    ) => Effect.Effect<string[], Failure, Store>
    /** The roles this person holds, as the source names them. */
    readonly held: (
      user: Pick<StaffUser, 'id' | 'email'>,
    ) => Effect.Effect<string[], Failure, Store>
    /**
     * Where roles are kept when it is not in the Spool: "Clerk", "your own code".
     * Null for the Spool's own table.
     */
    readonly managedIn: string | null
    /**
     * Gives a person exactly these roles, for a source a front end's team page can write
     * to: the Spool's own table, or a provider with an API for it (Clerk's public
     * metadata). Without it roles are changed where they are kept, and a front end's team page only shows them. Called for an admin, with roles the config has.
     */
    readonly set?: (
      user: Pick<StaffUser, 'id' | 'email'>,
      roles: readonly string[],
      by: Pick<StaffUser, 'id'>,
    ) => Effect.Effect<void, Failure, Store>
  }
>()('spools/Roles') {
  /** The Spool's own: the `team_roles` table, by email, written from a front end's team page. */
  static readonly stored = Layer.succeed(
    Roles,
    Roles.of({
      held: Effect.fn('Roles.stored')(function* (user) {
        const store = yield* Store

        const rows = yield* store.find(TeamRole, {
          where: { email: address(user.email) },
          limit: 100,
        })

        return rows.map((r) => r.role)
      }),
      managedIn: null,
      // By email, so it works for someone who has not signed in yet.
      set: Effect.fn('Roles.stored.set')(function* (user, wanted, by) {
        const email = address(user.email)
        const store = yield* Store

        // What they hold becomes what was named, together: never a moment with half of each.
        yield* store.transaction(
          Effect.gen(function* () {
            const held = yield* store.find(TeamRole, { where: { email }, limit: 100 })

            for (const row of held.filter((r) => !wanted.includes(r.role))) {
              yield* store.remove(TeamRole, { where: { id: row.id } })
            }

            for (const role of wanted.filter((w) => !held.some((r) => r.role === w))) {
              yield* store.insert(TeamRole, { email, role, setBy: by.id })
            }
          }),
        )
      }),
    }),
  )

  /** The app's own resolver (`roles` in src/app/extensions.ts), read each time it is asked. */
  static readonly own = Layer.succeed(
    Roles,
    Roles.of({
      held: (user) => {
        const own = spool().extensions.roles
        return own
          ? fromHook('roles.held', async () => [...(await own.held(user))])
          : Effect.succeed([])
      },
      managedIn: 'your own code',
    }),
  )

  /**
   * The same answers, kept for a minute per person, so a provider that is asked
   * over the network is not asked on every page. A change there shows within
   * the minute.
   */
  static readonly cached = (inner: Layer.Layer<Roles>, ttlMs = 60_000) =>
    Layer.effect(
      Roles,
      Effect.gen(function* () {
        const roles = yield* Roles
        const kept = new Map<string, { held: string[]; expires: number }>()

        const held = Effect.fn('Roles.held')(function* (user: Pick<StaffUser, 'id' | 'email'>) {
          const now = yield* Clock.currentTimeMillis
          const hit = kept.get(user.id)

          if (hit && hit.expires > now) {
            return hit.held
          }

          const answer = yield* roles.held(user)
          kept.set(user.id, { held: answer, expires: now + ttlMs })
          return answer
        })

        const { set, managedIn } = roles

        if (!set) {
          return Roles.of({ held, managedIn, fresh: roles.held })
        }

        return Roles.of({
          held,
          fresh: roles.held,
          managedIn,
          // A change made here shows at once, not when the minute is up.
          set: (user, wanted, by) =>
            Effect.tap(set(user, wanted, by), () => Effect.sync(() => kept.delete(user.id))),
        })
      }),
    ).pipe(Layer.provide(inner))
}

/** The roles this person holds, of the ones the config has, in its order. */
export const rolesOf = Effect.fn('roles.rolesOf')(function* (
  user: Pick<StaffUser, 'id' | 'email'>,
  options: { fresh?: boolean } = {},
) {
  if (!spoolConfig().roles) {
    return []
  }

  const source = yield* Roles
  return heldRoles(
    spoolConfig(),
    yield* (options.fresh && source.fresh ? source.fresh : source.held)(user),
  )
})

/** Resolve a bounded batch for either directory. The caller chooses what to reveal. */
export const resolveTeam = <A>(
  people: readonly StaffUser[],
  project: (user: StaffUser, roles: string[]) => A,
) =>
  Effect.forEach(
    people,
    (person) => Effect.map(rolesOf(person), (roles) => project(person, roles)),
    { concurrency: 8 },
  )

/** Whether this person sets roles, and so sees a front end's team page. */
export const adminOf = (user: Pick<StaffUser, 'email'>): boolean =>
  isAdmin(spoolConfig().access.admins, user.email)

/** What a person's session says about roles: theirs, and whether they set other people's. */
export const roleSession = Effect.fn('roles.roleSession')(function* (user: StaffUser) {
  return { held: yield* rolesOf(user), admin: adminOf(user) }
})

/** What a front end's a front end's team page is sent (operations/roles.ts). */
export const setInput = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  roles: z.array(z.string().max(60)).max(20),
})

const mustBeAdmin = (user: StaffUser) =>
  failWhen(!adminOf(user), () => new Invalid({ message: 'Only an admin can see or set roles' }))

/**
 * Everyone with a role or who has signed in, for a front end's team page: the people the
 * Spool knows, then (when the Spool keeps the roles itself) the addresses that
 * were given one ahead of their first sign-in. `managedIn` says where roles are
 * set when it is somewhere else, and the page then only shows them. For admins.
 */
export const listTeam = Effect.fn('roles.listTeam')(function* (
  asker: StaffUser,
  known: readonly StaffUser[],
) {
  yield* mustBeAdmin(asker)

  const source = yield* Roles

  const people = yield* resolveTeam(known, (person, roles) => ({
    email: address(person.email),
    name: person.name,
    signedIn: true,
    admin: adminOf(person),
    roles,
  }))

  if (source.managedIn !== null) {
    return {
      managedIn: source.managedIn,
      writable: source.set !== undefined,
      people: people.toSorted((a, b) => a.name.localeCompare(b.name)),
    }
  }

  const store = yield* Store
  const rows = yield* store.find(TeamRole, { limit: 5000 })
  const byEmail = new Map<string, string[]>()

  for (const row of rows) {
    byEmail.set(row.email, [...(byEmail.get(row.email) ?? []), row.role])
  }

  const seen = new Set(people.map((p) => p.email))

  const waiting = [...byEmail.entries()]
    .filter(([email]) => !seen.has(email))
    .map(([email, roles]) => ({
      email,
      name: email,
      signedIn: false,
      admin: isAdmin(spoolConfig().access.admins, email),
      roles: heldRoles(spoolConfig(), roles),
    }))
    // A role the config no longer has leaves nothing to show.
    .filter((p) => p.roles.length > 0)

  return {
    managedIn: source.managedIn,
    writable: source.set !== undefined,
    people: [...people, ...waiting].toSorted((a, b) => a.name.localeCompare(b.name)),
  }
})

/**
 * Give someone exactly these roles, by an admin, where the source of roles can
 * be written from the Spool: its own table, or a provider that takes them (Clerk's
 * public metadata). The address must be one the access list lets in, and every
 * role one the config has. Naming no roles takes them all away.
 */
export const setRoles = Effect.fn('roles.setRoles')(function* (
  asker: StaffUser,
  input: z.output<typeof setInput>,
  /** The people the Spool knows, to find whose account a provider's roles are written to. */
  known: readonly StaffUser[] = [],
) {
  yield* mustBeAdmin(asker)

  const source = yield* Roles
  const { set, managedIn } = source

  // Roles this page can't write are changed where they are kept: a copy here would say one thing and mean another.
  if (!set) {
    return yield* new Invalid({ message: `Roles are set in ${managedIn}, not on this page` })
  }

  const configured = Object.keys(spoolConfig().roles ?? {})
  const unknown = input.roles.find((role) => !configured.includes(role))

  yield* failWhen(
    unknown !== undefined,
    () => new Invalid({ message: `Unknown role "${unknown}"` }),
  )

  yield* failWhen(
    !isAllowed(input.email),
    () => new Invalid({ message: `${input.email} is not on the Spool's access list` }),
  )

  const wanted = [...new Set(input.roles)]
  const person = known.find((p) => address(p.email) === input.email)

  // The Spool's own table is by email. A provider's roles are on an account, which has to exist.
  if (managedIn !== null && !person) {
    return yield* new Invalid({
      message: `${input.email} has no account yet: roles kept in ${managedIn} are set once they have signed in`,
    })
  }

  yield* set(person ?? { id: '', email: input.email }, wanted, asker)

  return { email: input.email, roles: heldRoles(spoolConfig(), wanted) }
})
