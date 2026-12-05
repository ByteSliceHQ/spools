import { Effect, Predicate as Is } from 'effect'

import { EVERY_SCOPE, type ScopeAccess, sharedObjectKeys } from '../../core/scopes'
import { presentSystemTables } from '../features'
import { type BoundRecord, CurrentAccess, CurrentRecord } from '../runtime/access'
import { DatabaseError, ScopeRefused, type Timeout } from '../runtime/errors'
import { holdAll, type Wanted } from './hold'
import { linkTables, objectTables } from './objects'
import {
  and,
  eq,
  isNull,
  neq,
  not,
  oneOf,
  or,
  type Order,
  type OrderBy,
  type PerGroup,
  type Predicate,
  type Query,
  type Scalar,
  some,
} from './query'
import type { DateKinds, RawChanges, RawRow, StoreShape, ValueCount } from './store'
import type { AnyTable, TableScope } from './table'

/**
 * Record scopes, where they are enforced: between every caller and every
 * database (src/core/scopes.ts says what a scope is). `makeStore` puts each
 * store it makes behind `guard`, so the rule holds for every adapter, and for
 * code that reaches the store without going through records.ts or service.ts
 * (views, workspace, search, campaigns, files, an adapter's own tables).
 *
 * In a Spool whose config has `scopes`:
 *
 * - a table that says it is scoped (`scope` in table.ts: an object named in
 *   `scopes.objects`, and the system tables that hang off a record) only shows,
 *   counts, changes, deletes and holds the rows `CurrentAccess` can read or write;
 * - a condition that reaches another table (`some`, `none`) is narrowed on that
 *   table too, a related record `include` brings back is left out when it is
 *   out of reach, and a list sorted by a relation sorts such a row as one with
 *   no related record;
 * - a new row takes the active scope, a row that hangs off a record takes that
 *   record's, and a scope that isn't held is refused whoever sends it;
 * - "*" on a row that hangs off a record means everyone's, and is only taken at
 *   its word while that record's object is a shared one now (`everyones`). On a
 *   record of an object that has since been named in `scopes.objects` it is a
 *   stale copy: the row is out of reach of everyone but a role that reaches
 *   every scope, until `spools scopes backfill` has given it its record's scope.
 *   And "*" in a record's own scope field is no scope at all (`ownScope`);
 * - a relation between two scoped objects must stay inside one scope, and a
 *   record can't move to another scope while scoped records point at it;
 * - a link of a many-to-many relation (a row of a links table, objects.ts)
 *   belongs to the scope of each scoped record it joins. It is read by whoever
 *   reads both records and written by whoever writes both, two scoped records
 *   it joins must be of one scope, and a record doesn't move or go while links
 *   of its would be left across scopes or be removed out of the caller's reach;
 * - with no access set, a scoped table refuses the call, and so does a change
 *   to any record, a shared object's included: work with nobody signed in must
 *   say it is the system's (`asSystem` in src/server/scopes.ts).
 *
 * In a Spool without `scopes` every call goes through as it was given.
 *
 * A refusal is a `ScopeRefused` (runtime/errors.ts), whose message is written
 * for staff. It is in every store method's failures beside `DatabaseError`, and
 * is never one: catching a database failure doesn't catch a refusal.
 */

export { CurrentAccess } from '../runtime/access'

/** What the store underneath the guard answers with: it knows nothing of scopes. */
type Read<A> = Effect.Effect<A, DatabaseError | Timeout>
type Write<A> = Effect.Effect<A, DatabaseError>
/** What a write answers with once it is behind the guard: the same, or a refusal. */
type GuardedWrite<A> = Effect.Effect<A, DatabaseError | ScopeRefused>

/** Which rows, with the types gone. */
export type AnyWhich = {
  readonly where?: Readonly<Record<string, Scalar | undefined>>
  readonly filter?: Predicate
}

export type AnyQuery = AnyWhich &
  Pick<Query<unknown>, 'order' | 'limit' | 'offset' | 'include'> & {
    readonly perGroup?: PerGroup
    readonly select?: readonly string[]
  }

/**
 * Each store method on rows with their types gone, which is what `makeStore`
 * builds and the guard wraps. `Refusal` is what a call can fail with besides
 * the database's own failures: nothing underneath the guard, `ScopeRefused`
 * once it is behind it.
 */
type RawMethods<Refusal> = {
  readonly find: (
    table: AnyTable,
    query?: AnyQuery,
  ) => Effect.Effect<RawRow[], DatabaseError | Timeout | Refusal>
  readonly first: (
    table: AnyTable,
    query: AnyQuery,
  ) => Effect.Effect<RawRow | null, DatabaseError | Timeout | Refusal>
  readonly count: (
    table: AnyTable,
    which?: AnyWhich,
  ) => Effect.Effect<number, DatabaseError | Timeout | Refusal>
  readonly countValues: (
    table: AnyTable,
    column: string,
    which: AnyWhich & { atLeast: number },
  ) => Effect.Effect<ValueCount[], DatabaseError | Timeout | Refusal>
  readonly insert: (
    table: AnyTable,
    values: RawChanges,
  ) => Effect.Effect<RawRow, DatabaseError | Refusal>
  readonly update: (
    table: AnyTable,
    which: AnyWhich,
    changes: RawChanges,
  ) => Effect.Effect<number, DatabaseError | Refusal>
  readonly remove: (
    table: AnyTable,
    which: AnyWhich,
  ) => Effect.Effect<number, DatabaseError | Refusal>
  readonly refreshDates: (
    table: AnyTable,
    objectKey: string,
    kinds: DateKinds,
    recordId?: string,
  ) => Effect.Effect<void, DatabaseError | Refusal>
  readonly transaction: StoreShape['transaction']
  readonly lock: (
    table: AnyTable,
    which: AnyWhich,
  ) => Effect.Effect<number, DatabaseError | Refusal>
  readonly ping: StoreShape['ping']
}

/**
 * The store with its types gone. Mapped over `StoreShape`, so a method added
 * to the store doesn't build until it is given a raw form here, a line in
 * `SCOPE_DECISIONS` and a body in `guard`.
 */
export type RawStore<Refusal = never> = {
  readonly [Method in keyof StoreShape]: RawMethods<Refusal>[Method]
}

/** A store behind the guard: every method may refuse. */
export type Guarded = RawStore<ScopeRefused>

/** What the guard does with each store method. Every method has to say. */
export const SCOPE_DECISIONS = {
  find: 'rows are narrowed to what can be read; so are conditions through relations, related records brought back, and the related records an order sorts by. With `perGroup` the narrowing is part of the condition the backend cuts each group down under, so the first rows of a group are the first that can be read',
  first: 'as find',
  count: 'narrowed to what can be read',
  countValues: 'narrowed to what can be read',
  insert:
    'takes the active scope (or its record’s, read with the record held); a scope that is not held, "*", a value the scope field doesn’t offer and a relation out of the scope are refused; a record it points at is held until it is written. A link is written by whoever writes each scoped record it joins, with those records held, and never joins two scopes. With nobody said, no record is added, a shared object’s included',
  update:
    'narrowed to what can be written; with nobody said no record is changed, a shared object’s included; a move to a scope that is not held or is no scope, a relation out of the scope and a change of a record’s id are refused; a move and its rows’ new scope are one transaction, and it is refused while the record’s links would be left across scopes. The records a link joins are never changed',
  remove:
    'narrowed to what can be written; with nobody said no record is deleted, a shared object’s included; refused while records the caller can’t write point at the record or are linked to it (the database would clear their relation, and remove their links), and for anyone while records take their scope from it',
  refreshDates: 'one record: only when it can be read; every record: only as the system',
  transaction: 'passes: the access set outside it is still set inside it',
  lock: 'narrowed to what can be written; the guard’s own holds are taken in one order (hold.ts)',
  ping: 'passes: it reads no table',
} as const satisfies { readonly [Method in keyof StoreShape]: string }

/** Refuses a call. The message is what staff read. */
const refuse = (message: string) => Effect.fail(new ScopeRefused({ message }))

/** A read the guard makes on a write's way in: giving up on it is the write failing. */
const within = <A>(read: Read<A>): Write<A> =>
  Effect.catchTag(read, 'Timeout', (timeout) => Effect.fail(new DatabaseError({ cause: timeout })))

/** The `scopes` of this process's Spool, if it has any. A store made where no Spool is defined has none. */
const scopesOf = () => globalThis.spoolsSpool?.config.scopes

const label = () => (scopesOf()?.label ?? 'scope').toLowerCase()

/** How a table is scoped, in a Spool with scopes. */
const markerOf = (table: AnyTable): TableScope | undefined => (scopesOf() ? table.scope : undefined)

/** What a call is told when nobody said whose work it is. A shared object's records are read then, and not changed. */
const NOBODY = (table: AnyTable, changing = false) =>
  `Nothing said whose work this is, so ${table.name} can't be ${changing && !markerOf(table) ? 'changed' : 'reached'}. Work with nobody signed in runs inside asSystem(...), or carries a grant.`

const NOT_FOUND = 'Record not found'

/**
 * What is wrong with a value as a record's scope, or null. "*" stands for every
 * scope (a row on a shared object's record carries it), so a record that held it
 * would hand its timeline, tasks and notes to everyone. A select field's scopes
 * are its options, and nothing else is one. A text field takes any other value
 * here: which of those is a scope is the resolver's to say (`mustBeScope` in
 * src/server/scopes.ts).
 */
function scopeProblem(table: AnyTable, scope: string): string | null {
  if (scope === EVERY_SCOPE) {
    return `"${EVERY_SCOPE}" stands for every ${label()}, so a record can't be given it.`
  }

  const config = globalThis.spoolsSpool?.config
  const objectKey = Object.entries(objectTablesNow()).find(([, t]) => t === table)?.[0]
  const fieldKey = objectKey === undefined ? undefined : config?.scopes?.objects[objectKey]

  const field =
    objectKey === undefined || fieldKey === undefined
      ? undefined
      : config?.objects[objectKey]?.fields[fieldKey]

  return field?.type === 'select' && !field.options.some((option) => option.value === scope)
    ? `There is no ${label()} "${scope}".`
    : null
}

/** A scope's value as text, or null for an empty one. Scopes are text or keys: nothing else is one. */
function scopeText(value: Scalar | RawRow | undefined): string | null {
  if (Is.isString(value)) {
    return value === '' ? null : value
  }

  return Is.isNumber(value) ? String(value) : null
}

/**
 * A record's own scope, as its row holds it. "*" is no scope: it stands for
 * every scope, so a record that held it (text typed before scopes were turned
 * on) would be read as everyone's, and hand its timeline, tasks and notes to
 * everyone with it. It reads as a record with no scope, which only a role that
 * reaches every scope sees, until someone gives it one.
 */
function ownScope(value: Scalar | RawRow | undefined): string | null {
  const scope = scopeText(value)
  return scope === EVERY_SCOPE ? null : scope
}

const holds = (held: ScopeAccess['read'], scope: string | null): boolean =>
  held === 'all' || (scope !== null && scope !== EVERY_SCOPE && held.includes(scope))

/** The scopes held, by name. "*" names none: no record is filed under it (`ownScope`). */
const named = (held: readonly string[]): string[] => held.filter((scope) => scope !== EVERY_SCOPE)

/** The keys of the objects that are shared now (src/core/scopes.ts). */
const sharedObjects = (): string[] => {
  const config = globalThis.spoolsSpool?.config
  return config ? sharedObjectKeys(config) : []
}

type OwnerMarker = Extract<TableScope, { kind: 'owner' }>

/**
 * The rows of a hanging table that are everyone's: stamped "*", and either on
 * no record or on a record of an object that is shared now. The stamp alone is
 * not enough. A row was given "*" because its record's object was shared when
 * the row was written; once that object is named in `scopes.objects` the stamp
 * is a stale copy, and taking it at its word would show every scope a note on
 * one scope's record. So is "*" on a row whose object the config doesn't have.
 */
const everyones = (marker: OwnerMarker): Predicate =>
  and(
    eq(marker.column, EVERY_SCOPE),
    or(isNull(marker.object), isNull(marker.record), oneOf(marker.object, sharedObjects())),
  )

const writesNothing = (access: ScopeAccess) => access.write !== 'all' && access.write.length === 0

/** The rows of a table an access reaches, as a condition. Undefined when it reaches them all. */
function reach(table: AnyTable, held: ScopeAccess['read']): Predicate | undefined {
  const marker = markerOf(table)

  if (!marker || held === 'all') {
    return undefined
  }

  // A link is reached by whoever reaches each scoped record it joins. A shared object's record is everyone's.
  if (marker.kind === 'link') {
    const rules = linkEnds(table, marker).flatMap((end) =>
      end.column === undefined ? [] : [some(end.name, oneOf(end.column, named(held)))],
    )

    return rules.length > 1 ? and(...rules) : rules[0]
  }

  const theirs = oneOf(marker.column, named(held))
  // A row that hangs off a shared object's record is everyone's, for as long as the object is shared.
  return marker.kind === 'owner' ? or(theirs, everyones(marker)) : theirs
}

type LinkMarker = Extract<TableScope, { kind: 'link' }>

/**
 * The two records a link joins: the link's relation to each, the table the
 * record is in, and the column that record's scope is in when its object is
 * scoped (`column` is undefined for a shared object's record).
 */
const linkEnds = (table: AnyTable, marker: LinkMarker) =>
  marker.ends.flatMap((name) => {
    const relation = Object.hasOwn(table.relations, name) ? table.relations[name] : undefined

    if (!relation) {
      return []
    }

    const target = relation.table()
    const theirs = markerOf(target)
    return [{ name, relation, target, column: theirs?.kind === 'own' ? theirs.column : undefined }]
  })

/**
 * The links tables a table's records are an end of, each with the column that
 * holds this table's record and the end the other record is at. A relation of
 * an object to itself is there twice, once from each end.
 */
const linksOf = (table: AnyTable) =>
  Object.values(table.relations).flatMap((back) => {
    const links = back.kind === 'many' ? back.table() : undefined
    const marker = links && markerOf(links)

    return links && marker?.kind === 'link'
      ? linkEnds(links, marker)
          .filter((end) => end.relation.column !== back.column)
          .map((far) => ({ links, near: back.column, far }))
      : []
  })

/** No row at all. */
const nothing = (table: AnyTable): Predicate => oneOf(table.primary, [])

/**
 * The links a grant made for one record may write: the ones that record is an
 * end of. A grant is for the one record its work was started for
 * (`CurrentRecord`), so it adds and removes that record's links and no others.
 */
function onBound(table: AnyTable, marker: LinkMarker, bound: BoundRecord): Predicate {
  const owner = tableOf(bound.objectKey)

  const rules = linkEnds(table, marker)
    .filter((end) => end.target === owner)
    .map((end) => eq(end.relation.column, bound.recordId))

  return rules.length > 1 ? or(...rules) : (rules[0] ?? nothing(table))
}

/** A condition with every table it reaches through a relation narrowed to what can be read. */
function narrowed(table: AnyTable, p: Predicate, access: ScopeAccess): Predicate {
  switch (p.op) {
    case 'and':
    case 'or':
      return { op: p.op, of: p.of.map((part) => narrowed(table, part, access)) }
    case 'not':
      return { op: 'not', of: narrowed(table, p.of, access) }

    case 'related': {
      const target = table.relations[p.relation]?.table()

      if (!target) {
        return p
      }

      const inner = p.where && narrowed(target, p.where, access)
      const rule = reach(target, access.read)
      const where = inner && rule ? and(inner, rule) : (inner ?? rule)
      return where ? { ...p, where } : p
    }

    default:
      return p
  }
}

/** Whether a condition reaches a scoped table through a relation. */
function reaches(table: AnyTable, p: Predicate | undefined): boolean {
  if (!p) {
    return false
  }

  switch (p.op) {
    case 'and':
    case 'or':
      return p.of.some((part) => reaches(table, part))
    case 'not':
      return reaches(table, p.of)

    case 'related': {
      const target = table.relations[p.relation]?.table()
      return !!target && (markerOf(target) !== undefined || reaches(target, p.where))
    }

    default:
      return false
  }
}

/** What an order sorts by when it sorts by a related record's column: the relation, the column and the table it is in. */
function relatedOrder(table: AnyTable, by: OrderBy) {
  if (Is.isString(by) || 'firstOf' in by) {
    return undefined
  }

  const [name, column] = 'related' in by ? by.related : by
  const target = Object.hasOwn(table.relations, name) ? table.relations[name]?.table() : undefined
  return target && { name, column, target, where: 'related' in by ? by.where : undefined }
}

/**
 * An order with every related record it sorts by narrowed to what can be read:
 * a row whose related record is out of reach sorts as one that has none.
 * Without this a list sorted by a relation would be in the order of titles its
 * reader is never shown, and could be read back from where a row lands.
 */
function orderInReach(
  table: AnyTable,
  order: AnyQuery['order'],
  access: ScopeAccess,
): AnyQuery['order'] {
  return order?.map((each): Order => {
    const found = relatedOrder(table, each.by)

    if (!found) {
      return each
    }

    const asked = found.where && narrowed(found.target, found.where, access)
    const rule = reach(found.target, access.read)
    const where = asked && rule ? and(asked, rule) : (asked ?? rule)
    return where ? { ...each, by: { related: [found.name, found.column], where } } : each
  })
}

/** The relations of a table that lead to a scoped object's record, by the column that holds the key. */
const scopedRelations = (table: AnyTable) =>
  Object.entries(table.relations).flatMap(([name, relation]) => {
    const marker = relation.kind === 'one' ? markerOf(relation.table()) : undefined
    return marker?.kind === 'own' ? [{ name, relation, target: relation.table(), marker }] : []
  })

/**
 * The scoped objects whose records point at a table's rows, by the column that
 * holds the key. `keyed` is the relation a scoped object's scope field is: its
 * records take their scope from the row they point at.
 */
const pointingAt = (table: AnyTable) =>
  Object.values(table.relations).flatMap((back) => {
    const marker = back.kind === 'many' ? markerOf(back.table()) : undefined

    return marker?.kind === 'own'
      ? [{ from: back.table(), column: back.column, marker, keyed: back.column === marker.column }]
      : []
  })

/** Whether a table is an object's (scoped or shared), not one of the Spool's own. */
const isObjectTable = (table: AnyTable): boolean => Object.values(objectTablesNow()).includes(table)

/** Whether a table holds records or the links between them: what someone who writes nothing never changes. */
const isRecordTable = (table: AnyTable): boolean => {
  const config = globalThis.spoolsSpool?.config
  return isObjectTable(table) || (!!config && linkTables(config).some((l) => l.table === table))
}

/** Whether a query touches a scoped table at all: its own, one a condition reaches, or one it brings records of. */
const touches = (table: AnyTable, query: AnyQuery, mode: 'read' | 'write' = 'read'): boolean =>
  markerOf(table) !== undefined ||
  // A change to a shared object's record, or to a link between two, is checked too: whoever writes nothing may not make it.
  (mode === 'write' && isRecordTable(table)) ||
  reaches(table, query.filter) ||
  Object.keys(query.include ?? {}).some((name) => {
    const target = table.relations[name]?.table()
    return !!target && markerOf(target) !== undefined
  }) ||
  (query.order ?? []).some(({ by }) => {
    const found = relatedOrder(table, by)
    return !!found && (markerOf(found.target) !== undefined || reaches(found.target, found.where))
  })

/**
 * Which rows, narrowed to what the access can read or write. Fails when nobody
 * said whose work this is, and for a write by someone who can write nothing.
 */
const scoped = (table: AnyTable, which: AnyQuery, mode: 'read' | 'write') =>
  Effect.flatMap(
    Effect.all([CurrentAccess, CurrentRecord]),
    ([access, bound]): Effect.Effect<AnyWhich, ScopeRefused> => {
      if (!scopesOf() || !touches(table, which, mode)) {
        return Effect.succeed(which)
      }

      // With nobody said, a shared object's records are still read. They are not changed: every
      // write of a record is somebody's, or the system's, and says so.
      if (!access) {
        return refuse(NOBODY(table, mode === 'write'))
      }

      const marker = markerOf(table)

      // A person's own rows (a favourite) are theirs to make and remove wherever they can read.
      const held =
        mode === 'read' || (marker?.kind === 'owner' && marker.personal) ? 'read' : 'write'

      // Whoever can write nothing changes nothing: a shared object's records included.
      if ((marker || isRecordTable(table)) && held === 'write' && writesNothing(access)) {
        return refuse('You can look at these records, but not change them.')
      }

      const reached = reach(table, access[held])

      // Under a grant made for one record, only that record's links are written.
      const granted =
        mode === 'write' && marker?.kind === 'link' && bound
          ? onBound(table, marker, bound)
          : undefined

      const rule = reached && granted ? and(reached, granted) : (reached ?? granted)
      const filter = which.filter && narrowed(table, which.filter, access)
      return Effect.succeed({
        where: which.where,
        filter: filter && rule ? and(filter, rule) : (filter ?? rule),
      })
    },
  )

/**
 * The related records a query brings back, with what is out of reach left out.
 * The scope column is asked for with each, to tell, and taken off again when
 * the caller didn't ask for it.
 */
function relatedInReach(table: AnyTable, include: AnyQuery['include'], access: ScopeAccess) {
  const asked: Record<string, 'all' | readonly string[]> = {}
  const checks: { name: string; column: string; added: boolean }[] = []

  for (const [name, wanted] of Object.entries(include ?? {})) {
    const target = table.relations[name]?.table()
    const marker = target && access.read !== 'all' ? markerOf(target) : undefined

    if (!marker) {
      asked[name] = wanted
      continue
    }

    // A links table has no scope column to tell by. Its rows are read through the store, never brought with a record.
    if (marker.kind === 'link') {
      continue
    }

    const added = wanted !== 'all' && !wanted.includes(marker.column)
    asked[name] = added ? [...wanted, marker.column] : wanted
    checks.push({ name, column: marker.column, added })
  }

  const hide = (rows: RawRow[]): RawRow[] => {
    for (const row of rows) {
      for (const { name, column, added } of checks) {
        const related = row[name]

        // Anything but a record: nothing was brought back for this row.
        if (
          related === null ||
          related === undefined ||
          related instanceof Date ||
          Is.isString(related) ||
          Is.isNumber(related) ||
          Is.isBoolean(related)
        ) {
          continue
        }

        if (!holds(access.read, ownScope(related[column]))) {
          row[name] = null
        } else if (added) {
          delete related[column]
        }
      }
    }

    return rows
  }

  return { include: include && asked, hide }
}

/** Which rows, as one condition. */
function matching(which: AnyWhich): Predicate {
  const columns = Object.entries(which.where ?? {}).flatMap(([column, value]) =>
    value === undefined ? [] : [value === null ? isNull(column) : eq(column, value)],
  )

  const parts = [...columns, ...(which.filter ? [which.filter] : [])]
  const [only] = parts
  return parts.length === 1 && only ? only : and(...parts)
}

/** Every object's table in this process's Spool, by the object's key. */
const objectTablesNow = (): Record<string, AnyTable> => {
  const config = globalThis.spoolsSpool?.config
  return config ? objectTables(config) : {}
}

/** The object table a hanging row's record is in, by the object's key. */
const tableOf = (objectKey: string): AnyTable | undefined => {
  const tables = objectTablesNow()
  return Object.hasOwn(tables, objectKey) ? tables[objectKey] : undefined
}

/** Whether a hanging row is on a scoped object's record: the one case where its record has to be held. */
const onScopedRecord = (marker: OwnerMarker, values: RawChanges): boolean => {
  const objectKey = scopeText(values[marker.object])
  const owner = objectKey === null ? undefined : tableOf(objectKey)
  return scopeText(values[marker.record]) !== null && !!owner && markerOf(owner)?.kind === 'own'
}

/** A store that keeps to `CurrentAccess`. */
export function guard(store: RawStore): Guarded {
  /** Holds records until the transaction ends, in the one order everything holds them in (hold.ts). */
  const hold = (wanted: readonly Wanted[]) => holdAll(store.lock, wanted)

  /**
   * The records a row's relations point at must be ones it may point at: of the
   * row's own scope when the row has one, and within reach of whoever is
   * writing when it has none. One that isn't reads as one that isn't there.
   *
   * With `holding`, each record a scoped row points at is held until the row is
   * written (`linked`), so it can't move scope in between: a move waits for
   * this, and then finds the row pointing at it. All of them are taken at once,
   * in the one order (hold.ts), before any is looked at.
   */
  const relationsInScope = Effect.fn('scope.relationsInScope')(function* (
    table: AnyTable,
    values: RawChanges,
    scope: string | null | undefined,
    access: ScopeAccess,
    holding: boolean,
  ) {
    const pointed = scopedRelations(table).flatMap(({ relation, target, marker }) => {
      const key = scopeText(values[relation.column])
      return key === null ? [] : [{ target, marker, key }]
    })

    if (holding && scope !== undefined) {
      yield* hold(pointed.map(({ target, key }) => ({ table: target, id: key })))
    }

    for (const { target, marker, key } of pointed) {
      const found = yield* within(
        store.first(target, {
          where: { [target.primary]: key },
          select: [target.primary, marker.column],
        }),
      )

      const theirs = found ? ownScope(found[marker.column]) : null
      const allowed = scope === undefined ? holds(access.read, theirs) : theirs === scope

      if (!found || !allowed) {
        return yield* refuse(NOT_FOUND)
      }
    }

    return undefined
  })

  /**
   * Writing a row whose relations `relationsInScope` checks. The check holds
   * each record the row points at, and a hold lasts only as long as the
   * transaction it is made in: so the check and the write are one. Inside the
   * caller's transaction, when it has one.
   */
  const linked = <A>(
    table: AnyTable,
    values: RawChanges,
    write: GuardedWrite<A>,
  ): GuardedWrite<A> =>
    scopedRelations(table).some((r) => scopeText(values[r.relation.column]) !== null)
      ? store.transaction(write)
      : write

  /**
   * The scope of the record a hanging row is on: the record's own, or everyone's
   * for a shared object's. A row on an object the config doesn't have is on no
   * record anyone can be shown to reach: it is refused, and for a role that
   * writes every scope it is kept with no scope, never as everyone's.
   */
  const ownerScope = Effect.fn('scope.ownerScope')(function* (
    marker: OwnerMarker,
    values: RawChanges,
    access: ScopeAccess,
  ) {
    const objectKey = scopeText(values[marker.object])
    const recordId = scopeText(values[marker.record])

    // On no record: it belongs to the scope it is made in.
    if (objectKey === null || recordId === null) {
      return access.active === EVERY_SCOPE ? null : access.active
    }

    const owner = tableOf(objectKey)
    const theirs = owner && markerOf(owner)

    if (!owner) {
      const held = marker.personal ? access.read : access.write
      return held === 'all' ? null : yield* refuse(NOT_FOUND)
    }

    if (theirs?.kind !== 'own') {
      return EVERY_SCOPE
    }

    // Held until the row is written (`hung`), so the record can't move scope in between: a move
    // waits for this, and then takes the new row with it.
    yield* store.lock(owner, { where: { [owner.primary]: recordId } })

    const record = yield* within(
      store.first(owner, {
        where: { [owner.primary]: recordId },
        select: [owner.primary, theirs.column],
      }),
    )

    const scope = record ? ownScope(record[theirs.column]) : null
    const held = marker.personal ? access.read : access.write

    // A record out of reach reads as one that isn't there.
    if (!record || !holds(held, scope)) {
      return yield* refuse(NOT_FOUND)
    }

    return scope
  })

  /**
   * Writing a hanging row, given its record's scope by `ownerScope`. The read
   * of the scope and the write are one transaction with the record held in it,
   * so the row can't be stamped with a scope its record is leaving. A row on a
   * shared object's record, or on none, has nothing to hold.
   */
  const hung = <A>(
    marker: OwnerMarker,
    values: RawChanges,
    write: GuardedWrite<A>,
  ): GuardedWrite<A> => (onScopedRecord(marker, values) ? store.transaction(write) : write)

  /**
   * A new link. It belongs to the scope of each scoped record it joins, so
   * whoever adds it must be able to change each of them, and two scoped records
   * must be of one scope: a link across scopes would show each scope a record
   * of the other. Under a grant made for one record, that record is one of the
   * two. The scoped records are held from the check to the write, in the one
   * order (hold.ts), so neither moves scope in between: a move waits for this,
   * and then finds the link.
   */
  const insertLink = Effect.fn('scope.insertLink')(function* (
    table: AnyTable,
    marker: LinkMarker,
    values: RawChanges,
  ) {
    const access = yield* CurrentAccess

    if (!access) {
      return yield* refuse(NOBODY(table))
    }

    if (writesNothing(access)) {
      return yield* refuse('You can look at these records, but not change them.')
    }

    const ends = linkEnds(table, marker).map((end) => ({
      ...end,
      key: scopeText(values[end.relation.column]),
    }))

    const bound = yield* CurrentRecord

    if (
      bound &&
      !ends.some((end) => end.target === tableOf(bound.objectKey) && end.key === bound.recordId)
    ) {
      return yield* refuse("This call's grant is for one record, and the link is not on it.")
    }

    const joined = ends.flatMap(({ target, column, key }) =>
      column === undefined || key === null ? [] : [{ target, column, key }],
    )

    return yield* store.transaction(
      Effect.gen(function* () {
        yield* hold(joined.map(({ target, key }) => ({ table: target, id: key })))
        const scopes = new Set<string | null>()

        for (const { target, column, key } of joined) {
          const found = yield* within(
            store.first(target, {
              where: { [target.primary]: key },
              select: [target.primary, column],
            }),
          )

          const theirs = found ? ownScope(found[column]) : null

          // A record out of reach reads as one that isn't there.
          if (!found || !holds(access.read, theirs)) {
            return yield* refuse(NOT_FOUND)
          }

          if (!holds(access.write, theirs)) {
            return yield* refuse('You can look at these records, but not change them.')
          }

          scopes.add(theirs)
        }

        if (scopes.size > 1) {
          return yield* refuse(
            `These two records don't belong to the same ${label()}, so they can't be linked.`,
          )
        }

        return yield* store.insert(table, values)
      }),
    )
  })

  const insert: Guarded['insert'] = Effect.fn('scope.insert')(function* (table, values) {
    const marker = markerOf(table)

    if (marker?.kind === 'link') {
      return yield* insertLink(table, marker, values)
    }

    if (
      !marker &&
      (!scopesOf() || (scopedRelations(table).length === 0 && !isRecordTable(table)))
    ) {
      return yield* store.insert(table, values)
    }

    const access = yield* CurrentAccess

    // Every record is somebody's to add, or the system's: with nobody said, none is.
    if (!access) {
      return yield* refuse(NOBODY(table, true))
    }

    // A shared object's record: anyone who can write something may add one.
    if (!marker && scopedRelations(table).length === 0) {
      return writesNothing(access)
        ? yield* refuse('You can look at these records, but not add to them.')
        : yield* store.insert(table, values)
    }

    if (!marker) {
      if (writesNothing(access)) {
        return yield* refuse('You can look at these records, but not add to them.')
      }

      yield* relationsInScope(table, values, undefined, access, false)
      return yield* store.insert(table, values)
    }

    if (marker.kind === 'owner') {
      if (!marker.personal && writesNothing(access)) {
        return yield* refuse('You can look at these records, but not add to them.')
      }

      return yield* hung(
        marker,
        values,
        Effect.gen(function* () {
          const scope = yield* ownerScope(marker, values, access)
          const held = marker.personal ? access.read : access.write

          if (scope !== EVERY_SCOPE && !holds(held, scope) && !(scope === null && held === 'all')) {
            return yield* refuse(
              scope === null
                ? `Choose a ${label()} to work in first.`
                : 'You can look at these records, but not change them.',
            )
          }

          return yield* store.insert(table, { ...values, [marker.column]: scope })
        }),
      )
    }

    if (writesNothing(access)) {
      return yield* refuse('You can look at these records, but not add to them.')
    }

    const scope = scopeText(values[marker.column]) ?? access.active

    if (scope === null) {
      return yield* refuse(`Say which ${label()} this is for.`)
    }

    const problem = scopeProblem(table, scope)

    if (problem !== null) {
      return yield* refuse(problem)
    }

    if (!holds(access.write, scope)) {
      return yield* refuse(`You can't add records to that ${label()}.`)
    }

    const row = { ...values, [marker.column]: scope }

    return yield* linked(
      table,
      row,
      Effect.gen(function* () {
        yield* relationsInScope(table, row, scope, access, true)
        return yield* store.insert(table, row)
      }),
    )
  })

  /** The rows of every hanging table that are on these records, given the records' new scope. */
  const restamp = Effect.fn('scope.restamp')(function* (
    objectKey: string,
    recordIds: readonly string[],
    scope: string,
  ) {
    // Only the tables this Spool has: a built-in feature's are there with its module.
    for (const hanging of presentSystemTables()) {
      const marker = hanging.scope

      if (marker?.kind !== 'owner' || recordIds.length === 0) {
        continue
      }

      yield* store.update(
        hanging,
        { where: { [marker.object]: objectKey }, filter: oneOf(marker.record, recordIds) },
        { [marker.column]: scope },
      )
    }
  })

  const update: Guarded['update'] = Effect.fn('scope.update')(function* (table, which, changes) {
    const marker = markerOf(table)
    const related = scopedRelations(table).filter((r) => changes[r.relation.column] !== undefined)
    const moves = marker?.kind === 'own' && changes[marker.column] !== undefined
    const rows = yield* scoped(table, which, 'write')

    // Other records point at a record by its id, and a scoped object whose scope field is a
    // relation takes its scope from one. Nothing in the Spool renames a record: only the system may.
    if (
      scopesOf() &&
      isObjectTable(table) &&
      changes[table.primary] !== undefined &&
      !(yield* CurrentAccess)?.system
    ) {
      return yield* refuse("A record's id can't be changed.")
    }

    // A link is the two records it joins: put onto another record it would be another link, which
    // nothing has checked. It is removed and another added.
    if (marker?.kind === 'link') {
      const joins = [table.primary, ...linkEnds(table, marker).map((end) => end.relation.column)]

      if (
        joins.some((column) => changes[column] !== undefined) &&
        !(yield* CurrentAccess)?.system
      ) {
        return yield* refuse("A link's records can't be changed. Remove the link and add another.")
      }

      return yield* store.update(table, rows, changes)
    }

    if (marker?.kind === 'owner') {
      const access = yield* CurrentAccess
      const says = changes[marker.column] !== undefined
      const onto = [changes[marker.object], changes[marker.record]]

      // A hanging row's scope is its record's. Only the guard, and the system, set it.
      if (says && !access?.system) {
        return yield* refuse(`A row of ${table.name} takes its ${label()} from its record.`)
      }

      // Put onto another record, it takes that record's scope.
      if (!says && access && onto.some((value) => value !== undefined)) {
        if (onto.some((value) => value === undefined)) {
          return yield* refuse('Say both the object and the record a row is moved onto.')
        }

        return yield* hung(
          marker,
          changes,
          Effect.gen(function* () {
            const scope = yield* ownerScope(marker, changes, access)
            return yield* store.update(table, rows, { ...changes, [marker.column]: scope })
          }),
        )
      }

      return yield* store.update(table, rows, changes)
    }

    if (!moves && related.length === 0) {
      return yield* store.update(table, rows, changes)
    }

    const access = yield* CurrentAccess

    if (!access) {
      return yield* refuse(NOBODY(table))
    }

    if (marker?.kind !== 'own') {
      yield* relationsInScope(table, changes, undefined, access, false)
      return yield* store.update(table, rows, changes)
    }

    const all = scopedRelations(table)

    const checkedAndChanged = Effect.gen(function* () {
      // A record that moves is held from here until its rows have moved with it: a row being
      // hung on it (`hung`) or linked to it (`insertLink`) waits, and is then given the scope the
      // record came to, or refused. The records this change points the rows at are held with
      // them until the change is written, so none of those moves scope in between. All of it is
      // taken in the one order (hold.ts): the rows themselves where their table comes in it.
      const pointedAt = related.flatMap((r) => {
        const key = scopeText(changes[r.relation.column])
        return key === null ? [] : [{ table: r.target, id: key }]
      })

      // A relation to the rows' own object: its records are taken with the rows, by id.
      const own = pointedAt.filter((wanted) => wanted.table.name === table.name)

      yield* hold(pointedAt.filter((wanted) => wanted.table.name < table.name))

      yield* store.lock(
        table,
        own.length > 0
          ? {
              filter: or(
                matching(rows),
                oneOf(
                  table.primary,
                  own.map((wanted) => wanted.id),
                ),
              ),
            }
          : rows,
      )

      yield* hold(pointedAt.filter((wanted) => wanted.table.name > table.name))

      // Each row is checked as it will be once changed. Inside the caller's transaction, when it has one.
      const matched = yield* within(
        store.find(table, {
          ...rows,
          select: [table.primary, marker.column, ...all.map((r) => r.relation.column)],
        }),
      )

      const moved: string[] = []

      for (const row of matched) {
        const current = ownScope(row[marker.column])
        const next = moves ? scopeText(changes[marker.column]) : current
        const id = scopeText(row[table.primary]) ?? ''

        if (moves && next !== current) {
          const problem = next === null ? null : scopeProblem(table, next)

          if (problem !== null) {
            return yield* refuse(problem)
          }

          if (next === null || !holds(access.write, next)) {
            return yield* refuse(
              next === null
                ? `A record can't be left without a ${label()}.`
                : `You can't move records to that ${label()}.`,
            )
          }

          // Its links to records that stay behind would cross scopes. A link to a shared object's
          // record crosses nothing, and goes with it.
          for (const { links, near, far } of linksOf(table)) {
            if (far.column === undefined) {
              continue
            }

            const staying = and(
              eq(near, id),
              some(far.name, or(isNull(far.column), neq(far.column, next))),
            )

            if ((yield* within(store.count(links, { filter: staying }))) > 0) {
              return yield* refuse(
                `This record can't move to another ${label()} while it is linked to ${far.target.name} of the one it is leaving. Unlink those first.`,
              )
            }
          }

          // What points at it would be left in the scope it came from.
          for (const [, back] of Object.entries(table.relations)) {
            if (back.kind !== 'many' || markerOf(back.table())?.kind !== 'own') {
              continue
            }

            const pointing = yield* within(
              store.count(back.table(), { where: { [back.column]: id } }),
            )

            if (pointing > 0) {
              return yield* refuse(
                `This record can't move to another ${label()} while ${back.table().name} point at it. Move or unlink those first.`,
              )
            }
          }

          // And what it points at, unless this change points it elsewhere. Those records are not
          // held: none of them can move while this row points at it (a move is refused for as long
          // as anything does), and this row is held, so it goes on pointing at them.
          const kept = Object.fromEntries(
            all
              .filter((r) => changes[r.relation.column] === undefined)
              .map((r) => [r.relation.column, scopeText(row[r.relation.column])]),
          )

          yield* relationsInScope(table, kept, next, access, false)
          moved.push(id)
        }

        const pointed = Object.fromEntries(
          related.map((r) => [r.relation.column, changes[r.relation.column]]),
        )

        // Held above, with the rows.
        yield* relationsInScope(table, pointed, next, access, false)
      }

      const changed = yield* store.update(table, rows, changes)
      const objectKey = Object.entries(objectTablesNow()).find(([, t]) => t === table)?.[0]
      const to = scopeText(changes[marker.column])

      if (moved.length > 0 && objectKey && to !== null) {
        yield* restamp(objectKey, moved, to)
      }

      return changed
    })

    // The move and the scope of everything that hangs off the record are kept together, or
    // neither is. And a record a row is pointed at is held from the check to the change.
    return yield* store.transaction(checkedAndChanged)
  })

  /**
   * Deleting a record clears the relation of every record that points at it (an
   * optional relation is ON DELETE SET NULL): the database writes those rows,
   * whoever they belong to. So the delete is refused while any of them is out of
   * the caller's reach to write, counted underneath the guard, where every scope
   * is seen. And a record that others take their scope from (a scope field that
   * is a relation) is deleted by nobody while they do: clearing it would leave
   * each of them without a scope.
   *
   * The rows are held from the count to the delete, so a record can't be
   * pointed at them in between: the database makes whoever adds one wait, and
   * then refuses it.
   */
  const remove: Guarded['remove'] = Effect.fn('scope.remove')(function* (table, which) {
    const rows = yield* scoped(table, which, 'write')
    const pointing = pointingAt(table)
    const linking = linksOf(table).filter(({ far }) => far.column !== undefined)

    if (pointing.length === 0 && linking.length === 0) {
      return yield* store.remove(table, rows)
    }

    const access = yield* CurrentAccess

    return yield* store.transaction(
      Effect.gen(function* () {
        yield* store.lock(table, rows)

        const going = (yield* within(store.find(table, { ...rows, select: [table.primary] })))
          .map((row) => scopeText(row[table.primary]))
          .filter((id) => id !== null)

        for (const { from, column, marker, keyed } of going.length > 0 ? pointing : []) {
          const theirs = oneOf(column, going)

          if (keyed) {
            if ((yield* within(store.count(from, { filter: theirs }))) > 0) {
              return yield* refuse(
                `This can't be deleted while ${from.name} have it as their ${label()}. Move or delete those first.`,
              )
            }

            continue
          }

          // Whoever writes every scope may clear them all. With nobody said, none.
          if (access?.write === 'all') {
            continue
          }

          const beyond = access
            ? and(theirs, or(isNull(marker.column), not(oneOf(marker.column, access.write))))
            : theirs

          if ((yield* within(store.count(from, { filter: beyond }))) > 0) {
            return yield* refuse(
              access
                ? `This record can't be deleted while ${from.name} of a ${label()} you can't change point at it. Someone who can change them has to unlink those first.`
                : NOBODY(from),
            )
          }
        }

        // Its links go with it, by the database (ON DELETE CASCADE), whoever the record at the
        // other end belongs to: that record would lose a link with nobody who can change it
        // having said so. A link to a shared object's record is the deleter's to remove.
        for (const { links, near, far } of going.length > 0 ? linking : []) {
          // Whoever writes every scope may remove them all. With nobody said, none.
          if (access?.write === 'all' || far.column === undefined) {
            continue
          }

          const theirs = oneOf(near, going)

          const beyond = access
            ? and(
                theirs,
                some(far.name, or(isNull(far.column), not(oneOf(far.column, access.write)))),
              )
            : theirs

          if ((yield* within(store.count(links, { filter: beyond }))) > 0) {
            return yield* refuse(
              access
                ? `This record can't be deleted while it is linked to ${far.target.name} of a ${label()} you can't change. Someone who can change them has to unlink those first.`
                : NOBODY(links),
            )
          }
        }

        return yield* store.remove(table, rows)
      }),
    )
  })

  return {
    find: (table, query = {}) =>
      Effect.gen(function* () {
        const which = yield* scoped(table, query, 'read')
        const access = yield* CurrentAccess

        if (!access || !scopesOf()) {
          return yield* store.find(table, { ...query, ...which })
        }

        const related = relatedInReach(table, query.include, access)

        const rows = yield* store.find(table, {
          ...query,
          ...which,
          include: related.include,
          order: orderInReach(table, query.order, access),
        })

        return related.hide(rows)
      }),
    first: (table, query) =>
      Effect.gen(function* () {
        const which = yield* scoped(table, query, 'read')
        const access = yield* CurrentAccess

        if (!access || !scopesOf()) {
          return yield* store.first(table, { ...query, ...which })
        }

        const related = relatedInReach(table, query.include, access)

        const row = yield* store.first(table, {
          ...query,
          ...which,
          include: related.include,
          order: orderInReach(table, query.order, access),
        })

        return row ? (related.hide([row])[0] ?? null) : null
      }),
    count: (table, which = {}) =>
      Effect.flatMap(scoped(table, which, 'read'), (rows) => store.count(table, rows)),
    countValues: (table, column, which) =>
      Effect.flatMap(scoped(table, which, 'read'), (rows) =>
        store.countValues(table, column, { ...rows, atLeast: which.atLeast }),
      ),
    insert,
    update,
    remove,
    refreshDates: (table, objectKey, kinds, recordId) =>
      Effect.gen(function* () {
        if (!markerOf(table)) {
          return yield* store.refreshDates(table, objectKey, kinds, recordId)
        }

        const access = yield* CurrentAccess

        if (!access) {
          return yield* refuse(NOBODY(table))
        }

        // Every record of an object: a backfill, which is the system's to run.
        if (recordId === undefined) {
          return access.system
            ? yield* store.refreshDates(table, objectKey, kinds)
            : yield* refuse('Only the system refreshes every record at once.')
        }

        // It is worked out by the database from a bare id, so the record is looked for first.
        const which = yield* scoped(table, { where: { [table.primary]: recordId } }, 'read')

        const there = (yield* within(store.count(table, which))) > 0
        return there ? yield* store.refreshDates(table, objectKey, kinds, recordId) : undefined
      }),
    transaction: store.transaction,
    lock: (table, which) =>
      Effect.flatMap(scoped(table, which, 'write'), (rows) => store.lock(table, rows)),
    ping: store.ping,
  }
}
