import { Effect, Predicate as Is } from 'effect'

import { type PortalColumns, portalColumns } from '../../crm/portals'
import { CurrentPortal, type PortalMember } from '../runtime/access'
import { portalRefused } from '../runtime/errors'
import { linkTables, objectTables } from './objects'
import type { OrderBy, Predicate } from './query'
import type { AnyQuery, AnyWhich, Guarded } from './scope'
import type { RawChanges } from './store'
import type { AnyTable } from './table'

/**
 * Portals, where they are enforced: between every caller and every database,
 * as record scopes are (scope.ts), and outside them. `makeStore` puts each
 * store behind `portalGuard` after `guard`, so the rule holds for records.ts,
 * service.ts, an app's Effect code that reaches the store itself and an app's
 * promise code through `@swirls/spools/extensions` alike.
 *
 * While a portal member's program runs (`CurrentPortal`, set by `portalRoute`
 * in runtime/boundary.ts):
 *
 * - a read of an object's table brings back only the columns the portal's
 *   `read` names, with `id`, `createdAt` and `updatedAt`. A related record
 *   comes back only when its object is readable too, narrowed the same way;
 *   otherwise the row says the relation's id and nothing more;
 * - a condition, an order or a count may only be about readable columns, so
 *   nothing unread can be learned by asking around it;
 * - a new row may set only `create`'s fields, a change only `update`'s;
 * - nothing is deleted, and every other table (the timeline, tasks, notes,
 *   connected accounts, ...) is refused. A links table reads as empty: a portal
 *   reaches no `relations` field.
 * - a private table of a module the Spool uses (`moduleTable`) is the
 *   module's own bookkeeping, never CRM records: every method reaches it as
 *   it was given, for a member too (`isModuleTable`).
 *
 * Anything else is a `ScopeRefused` marked `portal` (runtime/errors.ts). The framework's own bookkeeping lifts it
 * with `portalBookkeeping`, and an app's route with `asSystem` (both in
 * src/server/scopes.ts). Outside a portal member's program every call goes
 * through as it was given.
 */

/** What the portal guard does with each store method. Every method has to say. */
export const PORTAL_DECISIONS = {
  find: 'an object the portal reads: only its readable columns, conditions and order on readable columns only, related records only of readable objects (narrowed too); a links table reads as empty; anything else is refused',
  first: 'as find',
  count: 'an object the portal reads, with conditions on readable columns only',
  countValues: 'a readable column of an object the portal reads; a links table counts nothing',
  insert: "an object the portal creates, setting only `create`'s columns",
  update:
    "an object the portal updates, changing only `update`'s columns, picked by readable columns",
  remove: "refused: a member deletes nothing (but a module's own table's rows)",
  refreshDates: 'refused: bookkeeping only',
  transaction: 'passes: the member set outside it is still set inside it',
  lock: 'an object the portal reads or writes, picked by readable columns',
  ping: 'passes: it reads no table',
} as const satisfies { readonly [Method in keyof Guarded]: string }

const refuse = (message: string) => Effect.fail(portalRefused(message))

const config = () => globalThis.spoolsSpool?.config

/** The object a table holds the records of, if it is an object's table. */
function objectOf(table: AnyTable): string | undefined {
  const cfg = config()

  if (!cfg) {
    return undefined
  }

  for (const [objectKey, candidate] of Object.entries(objectTables(cfg))) {
    if (candidate === table) {
      return objectKey
    }
  }

  return undefined
}

const isLinks = (table: AnyTable): boolean => {
  const cfg = config()
  return !!cfg && linkTables(cfg).some((link) => link.table === table)
}

type Reach = { objectKey: string; columns: PortalColumns }

/** What a member reaches of a table: the object it holds and the portal's columns of it, or null. */
function reachOf(member: PortalMember, table: AnyTable): Reach | null {
  const cfg = config()
  const objectKey = objectOf(table)
  const columns = cfg && objectKey ? portalColumns(cfg, member.portal, objectKey) : null
  return objectKey && columns ? { objectKey, columns } : null
}

const label = (member: PortalMember) =>
  config()?.portals?.[member.portal]?.label ?? `the portal "${member.portal}"`

/**
 * The first thing a condition asks about that the member can't read, or null.
 * A condition through a relation is followed into the table it leads to.
 */
function unreadIn(
  member: PortalMember,
  table: AnyTable,
  reach: Reach,
  p: Predicate,
): string | null {
  if (p.op === 'and' || p.op === 'or') {
    for (const part of p.of) {
      const found = unreadIn(member, table, reach, part)

      if (found) {
        return found
      }
    }

    return null
  }

  if (p.op === 'not') {
    return unreadIn(member, table, reach, p.of)
  }

  if (p.op === 'search') {
    return table.search && table.search.columns.every((c) => reach.columns.read.has(c))
      ? null
      : `${reach.objectKey}: a text search over fields it doesn't read`
  }

  if (p.op === 'related') {
    const relation = table.relations[p.relation]
    const target = relation?.table()
    const there = target ? reachOf(member, target) : null

    if (!relation || !target || !there || there.columns.read.size === 0) {
      return `${reach.objectKey}.${p.relation}`
    }

    // Held here (`one`), the key is this table's column; pointing back (`many`), the other's.
    const keyReadable =
      relation.kind === 'one'
        ? reach.columns.read.has(relation.column)
        : there.columns.read.has(relation.column)

    if (!keyReadable) {
      return `${reach.objectKey}.${p.relation}`
    }

    return p.where ? unreadIn(member, target, there, p.where) : null
  }

  // Every other condition is about one column of this table.
  return 'column' in p && !reach.columns.read.has(p.column)
    ? `${reach.objectKey}.${p.column}`
    : null
}

/** A query's `where` and `filter`, each checked. */
function unreadWhich(member: PortalMember, table: AnyTable, reach: Reach, which: AnyWhich) {
  for (const [column, value] of Object.entries(which.where ?? {})) {
    if (value !== undefined && !reach.columns.read.has(column)) {
      return `${reach.objectKey}.${column}`
    }
  }

  return which.filter ? unreadIn(member, table, reach, which.filter) : null
}

/** The first column an order sorts by that the member can't read, or null. */
function unreadOrder(
  member: PortalMember,
  table: AnyTable,
  reach: Reach,
  by: OrderBy,
): string | null {
  if (Is.isString(by)) {
    return reach.columns.read.has(by) ? null : `${reach.objectKey}.${by}`
  }

  if ('firstOf' in by) {
    return by.firstOf.find((c) => !reach.columns.read.has(c)) ?? null
  }

  const [name, column] = 'related' in by ? by.related : by
  const relation = table.relations[name]
  const target = relation?.table()
  const there = target ? reachOf(member, target) : null

  if (!relation || relation.kind !== 'one' || !reach.columns.read.has(relation.column) || !there) {
    return `${reach.objectKey}.${name}`
  }

  if (!there.columns.read.has(column)) {
    return `${there.objectKey}.${column}`
  }

  return 'related' in by && target ? unreadIn(member, target, there, by.where) : null
}

function unreadQuery(member: PortalMember, table: AnyTable, reach: Reach, query: AnyQuery) {
  if (reach.columns.read.size === 0) {
    return reach.objectKey
  }

  const found = unreadWhich(member, table, reach, query)

  if (found) {
    return found
  }

  for (const order of query.order ?? []) {
    const unread = unreadOrder(member, table, reach, order.by)

    if (unread) {
      return unread
    }
  }

  if (query.perGroup && !reach.columns.read.has(query.perGroup.by)) {
    return `${reach.objectKey}.${query.perGroup.by}`
  }

  return null
}

/**
 * A query as the member may ask it: the columns it brings back cut to what is
 * readable, and the related records cut to readable objects' readable columns.
 */
function narrowed(member: PortalMember, table: AnyTable, reach: Reach, query: AnyQuery): AnyQuery {
  const readable = reach.columns.read
  const wanted = query.select ?? Object.keys(table.columns)
  const select = wanted.filter((column) => readable.has(column))
  const include: Record<string, 'all' | readonly string[]> = {}

  for (const [name, asked] of Object.entries(query.include ?? {})) {
    const relation = table.relations[name]
    const target = relation?.table()
    const there = target ? reachOf(member, target) : null

    // A relation the member reads, to an object the member reads: its readable columns.
    if (
      relation?.kind === 'one' &&
      readable.has(relation.column) &&
      target &&
      there &&
      there.columns.read.size > 0
    ) {
      const columns = asked === 'all' ? Object.keys(target.columns) : asked
      include[name] = columns.filter((column) => there.columns.read.has(column))
    }
  }

  return {
    ...query,
    select: select.length > 0 ? select : ['id'],
    include: query.include && include,
  }
}

/** A member's reach for picking rows to change or hold: by id too, on an object whose records they don't read. */
const picking = (reach: Reach): Reach => ({
  ...reach,
  columns: { ...reach.columns, read: new Set([...reach.columns.read, 'id']) },
})

/** The first column a write sets that it may not, or null. */
const unwritable = (allowed: ReadonlySet<string>, values: RawChanges) =>
  Object.entries(values).find(
    ([column, value]) => value !== undefined && !allowed.has(column),
  )?.[0] ?? null

/**
 * Whether a table is a private table of a module this Spool uses
 * (docs/modules.md#private-tables). A member's program reaches those as the
 * module's own code wrote it to: they are the module's bookkeeping, never CRM
 * records, and no field of a CRM object is in one unless the module put it
 * there. What the module hands a member from them is the module's to decide.
 */
const isModuleTable = (table: AnyTable): boolean =>
  globalThis.spoolsSpool?.installed.some((module) => module.tables.some((own) => own === table)) ??
  false

/** Runs `checked` for a portal member, and the store as it is for everyone else and for a module's own tables. */
const forMember =
  <Args extends [AnyTable, ...unknown[]], A, E>(
    plain: (...args: Args) => Effect.Effect<A, E>,
    checked: (member: PortalMember, ...args: Args) => Effect.Effect<A, E>,
  ) =>
  (...args: Args): Effect.Effect<A, E> =>
    Effect.flatMap(CurrentPortal, (member) =>
      member && !isModuleTable(args[0]) ? checked(member, ...args) : plain(...args),
    )

const reading = (member: PortalMember, table: AnyTable, query: AnyQuery = {}) => {
  const reach = reachOf(member, table)

  if (!reach) {
    return refuse(`${label(member)} can't read ${table.name}`)
  }

  const unread = unreadQuery(member, table, reach, query)

  return unread
    ? refuse(`${label(member)} can't read ${unread}`)
    : Effect.succeed(narrowed(member, table, reach, query))
}

/** A store that keeps a portal member to their portal's fields. */
export function portalGuard(store: Guarded): Guarded {
  return {
    ...store,
    find: forMember(store.find, (member, table, query) =>
      isLinks(table)
        ? Effect.succeed([])
        : Effect.flatMap(reading(member, table, query), (asked) => store.find(table, asked)),
    ),
    first: forMember(store.first, (member, table, query) =>
      isLinks(table)
        ? Effect.succeed(null)
        : Effect.flatMap(reading(member, table, query), (asked) => store.first(table, asked)),
    ),
    count: forMember(store.count, (member, table, which) =>
      isLinks(table)
        ? Effect.succeed(0)
        : Effect.flatMap(reading(member, table, which), () => store.count(table, which)),
    ),
    countValues: forMember(store.countValues, (member, table, column, which) => {
      if (isLinks(table)) {
        return Effect.succeed([])
      }

      const reach = reachOf(member, table)

      return reach?.columns.read.has(column)
        ? Effect.flatMap(reading(member, table, which), () =>
            store.countValues(table, column, which),
          )
        : refuse(`${label(member)} can't read ${reach?.objectKey ?? table.name}.${column}`)
    }),
    insert: forMember(store.insert, (member, table, values) => {
      const reach = reachOf(member, table)

      if (!reach?.columns.create) {
        return refuse(`${label(member)} can't add to ${reach?.objectKey ?? table.name}`)
      }

      const column = unwritable(reach.columns.create, values)

      return column
        ? refuse(`${label(member)} can't set ${reach.objectKey}.${column}`)
        : store.insert(table, values)
    }),
    update: forMember(store.update, (member, table, which, changes) => {
      const reach = reachOf(member, table)

      if (!reach?.columns.update) {
        return refuse(`${label(member)} can't change ${reach?.objectKey ?? table.name}`)
      }

      const column = unwritable(reach.columns.update, changes)
      const unread = unreadWhich(member, table, picking(reach), which)

      return column || unread
        ? refuse(
            column
              ? `${label(member)} can't set ${reach.objectKey}.${column}`
              : `${label(member)} can't pick records by ${unread}`,
          )
        : store.update(table, which, changes)
    }),
    remove: forMember(store.remove, (member, table) =>
      refuse(`${label(member)} can't delete from ${table.name}`),
    ),
    refreshDates: forMember(store.refreshDates, (member, table) =>
      refuse(`${label(member)} can't refresh ${table.name}`),
    ),
    lock: forMember(store.lock, (member, table, which) => {
      const reach = reachOf(member, table)
      const unread = reach && unreadWhich(member, table, picking(reach), which)

      return !reach || unread
        ? refuse(`${label(member)} can't hold ${unread ?? table.name}`)
        : store.lock(table, which)
    }),
  }
}
