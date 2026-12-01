import { Effect, Predicate as Is } from 'effect'

import { type PortalColumns, portalColumns } from '../../crm/portals'
import type { RuleRow } from '../../crm/rules'
import { newRowChecks, type ReachMode, rowReach } from '../portal-rows'
import { CurrentPortal, type PortalMember } from '../runtime/access'
import { portalRefused } from '../runtime/errors'
import { linkTables, objectTables } from './objects'
import { and, eq, oneOf, type OrderBy, type Predicate } from './query'
import type { AnyQuery, AnyWhich, Guarded } from './scope'
import type { RawChanges, RawRow } from './store'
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
 *   `read` names, with `id`, `createdAt` and `updatedAt`, and only the rows
 *   its `rows` lets the member reach (`rowReach`, portal-rows.ts): a record
 *   out of reach is not there, for a read, a count, a change or a hold alike.
 *   A related record comes back only when its object is readable too and the
 *   record is in reach, narrowed the same way; otherwise the row says the
 *   relation's id and nothing more. A condition through a relation is about
 *   the records in reach at its other end;
 * - a condition, an order or a count may only be about readable columns, so
 *   nothing unread can be learned by asking around it;
 * - a new row may set only `create`'s fields, a change only `update`'s, and
 *   a new row must be in the member's reach (`mustOwn`);
 * - a row is deleted only of an object the portal deletes from (`delete:
 *   true`), and only in the member's reach to write; every other table (the timeline, tasks, notes,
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
  find: "an object the portal reads: only its readable columns of the rows in the member's reach, conditions and order on readable columns only, related records only of readable objects and in reach (narrowed too); a links table reads as empty; anything else is refused",
  first: 'as find',
  count:
    "an object the portal reads, rows in the member's reach, with conditions on readable columns only",
  countValues:
    "a readable column of an object the portal reads, rows in the member's reach; a links table counts nothing",
  insert:
    "an object the portal creates, setting only `create`'s columns, a row in the member's reach",
  update:
    "an object the portal updates, changing only `update`'s columns, of rows in the member's reach picked by readable columns",
  remove:
    "an object the portal deletes from (`delete: true`), of rows in the member's reach to write picked by readable columns; anything else is refused (but a module's own table's rows)",
  refreshDates: 'refused: bookkeeping only',
  transaction: 'passes: the member set outside it is still set inside it',
  lock: "an object the portal reads or writes, rows in the member's reach picked by readable columns",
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

  // A related record out of reach would still sort by what it holds.
  if (rowRule(member, there.objectKey) !== null) {
    return `${reach.objectKey}.${name}`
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
    : Effect.succeed(inReach(member, table, reach, narrowed(member, table, reach, query)))
}

/** The condition on an object's rows the member reaches, or null for all of them (portal-rows.ts). */
function rowRule(
  member: PortalMember,
  objectKey: string,
  mode: ReachMode = 'read',
): Predicate | null {
  const cfg = config()
  return cfg ? rowReach(cfg, member, objectKey, mode) : null
}

const both = (a: Predicate | undefined, b: Predicate | null): Predicate | undefined =>
  b === null ? a : a === undefined ? b : and(a, b)

/**
 * A condition as the member may ask it: one through a relation is about the
 * records in reach at its other end, so nothing out of reach is learned by
 * asking whether some related record holds a value.
 */
function reachedThrough(member: PortalMember, table: AnyTable, p: Predicate): Predicate {
  switch (p.op) {
    case 'and':
    case 'or':
      return { ...p, of: p.of.map((part) => reachedThrough(member, table, part)) }
    case 'not':
      return { ...p, of: reachedThrough(member, table, p.of) }

    case 'related': {
      const target = table.relations[p.relation]?.table()
      const objectKey = target ? objectOf(target) : undefined
      const where = target && p.where ? reachedThrough(member, target, p.where) : p.where
      return { ...p, where: objectKey ? both(where, rowRule(member, objectKey)) : where }
    }

    default:
      return p
  }
}

/** A query or a pick narrowed to the rows in the member's reach. */
function inReach<Q extends AnyWhich>(
  member: PortalMember,
  table: AnyTable,
  reach: Reach,
  which: Q,
  mode: ReachMode = 'read',
): Q {
  const filter = which.filter && reachedThrough(member, table, which.filter)
  return { ...which, filter: both(filter, rowRule(member, reach.objectKey, mode)) }
}

/**
 * Rows read with their related records, each related record left out (null)
 * when it is out of the member's reach: one read for each relation brought
 * back, of the ids the rows point at.
 */
const withoutUnreached = (
  store: Guarded,
  member: PortalMember,
  table: AnyTable,
  include: AnyQuery['include'],
  rows: RawRow[],
) =>
  Effect.gen(function* () {
    let kept = rows

    for (const name of Object.keys(include ?? {})) {
      const relation = table.relations[name]
      const target = relation?.table()
      const objectKey = target ? objectOf(target) : undefined
      const rule = objectKey ? rowRule(member, objectKey) : null

      if (!relation || relation.kind !== 'one' || !target || rule === null) {
        continue
      }

      const ids = [
        ...new Set(
          kept.flatMap((row) => {
            const id = row[relation.column]
            return Is.isString(id) ? [id] : []
          }),
        ),
      ]

      const reached =
        ids.length === 0
          ? new Set<string>()
          : new Set(
              (yield* store.find(target, {
                filter: and(oneOf('id', ids), rule),
                select: ['id'],
              })).flatMap((row) => (Is.isString(row['id']) ? [row['id']] : [])),
            )

      kept = kept.map((row) => {
        const id = row[relation.column]
        return Is.isString(id) && !reached.has(id) && row[name] ? { ...row, [name]: null } : row
      })
    }

    return kept
  })

/**
 * Refuses a new row out of the member's reach. The record layer sets and
 * checks it first (portal-access.ts `ownRow`); this is the same rule for code
 * that reaches the store itself. A relation the reach goes through must lead to
 * a record whose member field is theirs.
 */
const mustOwn = (store: Guarded, member: PortalMember, reach: Reach, values: RawChanges) =>
  Effect.gen(function* () {
    const cfg = config()

    if (!cfg || rowReach(cfg, member, reach.objectKey, 'write') === null) {
      return undefined
    }

    const checks = newRowChecks(cfg, member, reach.objectKey)

    const refused = refuse(
      `${label(member)} can't make a ${reach.objectKey} record out of their reach`,
    )

    if (checks === null) {
      return yield* refused
    }

    if (checks.sets.some((column) => values[column] !== member.id)) {
      return yield* refused
    }

    for (const related of checks.related) {
      const target = objectTables(cfg)[related.objectKey]
      const id = values[related.column]

      const found =
        target && Is.isString(id)
          ? yield* store
              .count(target, {
                where: { id },
                filter: related.filter === null ? undefined : and(eq('id', id), related.filter),
              })
              .pipe(Effect.catchTag('Timeout', () => Effect.succeed(0)))
          : 0

      if (found === 0) {
        return yield* refused
      }
    }

    const row: RuleRow = values
    return checks.holds(row) ? undefined : yield* refused
  })

/**
 * Refuses a member's write that points a relation at a record they don't
 * reach: of an object their portal names, in their `rows` there, or their own
 * roster record. A record that isn't there is refused the same way as one
 * that isn't theirs (portal-access.ts `mustReachRelated` says the same for the
 * record layer).
 */
const relatedReached = (store: Guarded, member: PortalMember, reach: Reach, values: RawChanges) =>
  Effect.gen(function* () {
    const cfg = config()
    const obj = cfg?.objects[reach.objectKey]

    if (!cfg || !obj) {
      return undefined
    }

    for (const [key, field] of Object.entries(obj.fields)) {
      const id = field.type === 'relation' ? values[`${key}Id`] : undefined

      if (field.type !== 'relation' || id === undefined || id === null || id === '') {
        continue
      }

      if (field.to === member.objectKey && id === member.id) {
        continue
      }

      const target = objectTables(cfg)[field.to]
      const rule = rowReach(cfg, member, field.to)

      const found =
        target && Is.isString(id) && portalColumns(cfg, member.portal, field.to) !== null
          ? yield* store
              .count(target, {
                where: { id },
                filter: rule === null ? undefined : and(eq('id', id), rule),
              })
              .pipe(Effect.catchTag('Timeout', () => Effect.succeed(0)))
          : 0

      if (found === 0) {
        return yield* refuse(`${label(member)} reaches no such ${field.to} record`)
      }
    }

    return undefined
  })

/** A portal member's store: their portal's fields, of the rows in their reach. */
export function portalGuard(store: Guarded): Guarded {
  return {
    ...store,
    find: forMember(store.find, (member, table, query) =>
      isLinks(table)
        ? Effect.succeed([])
        : Effect.flatMap(reading(member, table, query), (asked) =>
            Effect.flatMap(store.find(table, asked), (rows) =>
              withoutUnreached(store, member, table, asked.include, rows),
            ),
          ),
    ),
    first: forMember(store.first, (member, table, query) =>
      isLinks(table)
        ? Effect.succeed(null)
        : Effect.flatMap(reading(member, table, query), (asked) =>
            Effect.flatMap(store.first(table, asked), (row) =>
              row
                ? Effect.map(
                    withoutUnreached(store, member, table, asked.include, [row]),
                    ([kept]) => kept ?? null,
                  )
                : Effect.succeed(null),
            ),
          ),
    ),
    count: forMember(store.count, (member, table, which) =>
      isLinks(table)
        ? Effect.succeed(0)
        : Effect.flatMap(reading(member, table, which), (asked) =>
            store.count(table, { ...which, filter: asked.filter }),
          ),
    ),
    countValues: forMember(store.countValues, (member, table, column, which) => {
      if (isLinks(table)) {
        return Effect.succeed([])
      }

      const reach = reachOf(member, table)

      return reach?.columns.read.has(column)
        ? Effect.flatMap(reading(member, table, which), (asked) =>
            store.countValues(table, column, { ...which, filter: asked.filter }),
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
        : Effect.andThen(
            Effect.andThen(
              relatedReached(store, member, reach, values),
              mustOwn(store, member, reach, values),
            ),
            store.insert(table, values),
          )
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
        : Effect.andThen(
            relatedReached(store, member, reach, changes),
            store.update(table, inReach(member, table, reach, which, 'write'), changes),
          )
    }),
    remove: forMember(store.remove, (member, table, which) => {
      const reach = reachOf(member, table)

      if (!reach?.columns.delete) {
        return refuse(`${label(member)} can't delete from ${reach?.objectKey ?? table.name}`)
      }

      const unread = unreadWhich(member, table, picking(reach), which)

      return unread
        ? refuse(`${label(member)} can't pick records by ${unread}`)
        : store.remove(table, inReach(member, table, reach, which, 'write'))
    }),
    refreshDates: forMember(store.refreshDates, (member, table) =>
      refuse(`${label(member)} can't refresh ${table.name}`),
    ),
    lock: forMember(store.lock, (member, table, which) => {
      const reach = reachOf(member, table)
      const unread = reach && unreadWhich(member, table, picking(reach), which)

      return !reach || unread
        ? refuse(`${label(member)} can't hold ${unread ?? table.name}`)
        : store.lock(table, inReach(member, table, reach, which))
    }),
  }
}
