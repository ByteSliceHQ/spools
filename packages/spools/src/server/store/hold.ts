import { Effect } from 'effect'

import { oneOf, or, type Predicate } from './query'
import type { AnyTable } from './table'

/**
 * The one order rows are held in (`lock` in store.ts), wherever several are
 * held in one transaction:
 *
 * 1. records first: table by table in the order of the tables' names, and
 *    within a table by primary key;
 * 2. then rows of links tables: table by table in the order of the tables'
 *    names, and within a table by primary key.
 *
 * One `lock` takes its rows in the order of their primary keys, so each table
 * is one statement. Two transactions that hold some of the same rows then wait
 * for each other in turn. Held any other way, each could end up waiting for a
 * row the other has.
 *
 * Everything that holds more than one row holds through here: creating,
 * changing and deleting a record (`holdRecords` and `holdLinks` in
 * src/server/records.ts) and the scope guard (scope.ts), for the record a row
 * points at, the records a link joins, and a record that moves or goes. So a
 * record's change and what the guard holds for it are in the same order.
 */

/** A row to hold: a record by its id, or the rows of a links table that meet a condition. */
export type Wanted =
  | { readonly table: AnyTable; readonly id: string }
  | { readonly links: AnyTable; readonly rows: Predicate }

/** One `lock`: a table, and which of its rows. */
export type Hold = { readonly table: AnyTable; readonly filter: Predicate }

const byName = (a: { table: AnyTable }, b: { table: AnyTable }) =>
  a.table.name < b.table.name ? -1 : a.table.name > b.table.name ? 1 : 0

/** The rows wanted, as one `lock` for each table, in the order to take them. */
export function inHoldOrder(wanted: Iterable<Wanted>): Hold[] {
  const records = new Map<string, { table: AnyTable; ids: Set<string> }>()
  const links = new Map<string, { table: AnyTable; rows: Predicate[] }>()

  for (const each of wanted) {
    if ('links' in each) {
      const known = links.get(each.links.name)

      if (known) {
        known.rows.push(each.rows)
      } else {
        links.set(each.links.name, { table: each.links, rows: [each.rows] })
      }

      continue
    }

    const known = records.get(each.table.name)

    if (known) {
      known.ids.add(each.id)
    } else {
      records.set(each.table.name, { table: each.table, ids: new Set([each.id]) })
    }
  }

  return [
    ...[...records.values()]
      .toSorted(byName)
      .map(({ table, ids }) => ({ table, filter: oneOf(table.primary, [...ids].toSorted()) })),
    ...[...links.values()].toSorted(byName).map(({ table, rows }) => {
      const [only] = rows
      return { table, filter: rows.length === 1 && only ? only : or(...rows) }
    }),
  ]
}

/** Holds the rows wanted until the transaction ends, with `lock`, in the one order. */
export const holdAll = <E, R>(
  lock: (table: AnyTable, which: { readonly filter: Predicate }) => Effect.Effect<number, E, R>,
  wanted: Iterable<Wanted>,
): Effect.Effect<void, E, R> =>
  Effect.forEach(inHoldOrder(wanted), ({ table, filter }) => lock(table, { filter }), {
    discard: true,
  })
