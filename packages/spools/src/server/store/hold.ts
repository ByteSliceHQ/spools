import type { AnyTable } from './table'

/**
 * The one order rows are held in (`lock` in store.ts), wherever several are
 * held in one transaction: table by table in the order of the tables' names,
 * and within a table by primary key, which is how one `lock` takes its rows.
 * Two transactions that hold some of the same rows then wait for each other in
 * turn. Held any other way, each could end up waiting for a row the other has.
 *
 * `holdRecord` (src/server/records.ts) and the scope guard (scope.ts) both
 * hold through this, so a record's change and what the guard holds for it are
 * in the same order.
 */
export type Hold = { readonly table: AnyTable; readonly ids: readonly string[] }

/** The rows wanted, as one `lock` per table, in the order to take them. */
export function inHoldOrder(
  wanted: Iterable<{ readonly table: AnyTable; readonly id: string }>,
): Hold[] {
  const byTable = new Map<string, { table: AnyTable; ids: Set<string> }>()

  for (const { table, id } of wanted) {
    const known = byTable.get(table.name)

    if (known) {
      known.ids.add(id)
    } else {
      byTable.set(table.name, { table, ids: new Set([id]) })
    }
  }

  return [...byTable.values()]
    .toSorted((a, b) => (a.table.name < b.table.name ? -1 : a.table.name > b.table.name ? 1 : 0))
    .map(({ table, ids }) => ({ table, ids: [...ids].toSorted() }))
}
