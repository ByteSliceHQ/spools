import { tableName } from '../../core/naming'

/**
 * Tables, as the framework describes them: plain data that says what is stored
 * and in which type, with no database in it. The system tables are in
 * tables.ts, an object's in objects.ts. From a description come the rows'
 * TypeScript types, the queries a store runs (store.ts), the Prisma schema
 * (src/core/codegen.ts) and the SQL that creates the tables (schema-sql.ts).
 */

/**
 * What a column holds, and how its values look in TypeScript whatever the
 * database: `decimal` (money) and `date` (a day) are strings, `timestamp` a `Date`.
 */
export type Kind = 'text' | 'integer' | 'float' | 'decimal' | 'boolean' | 'date' | 'timestamp'

export type Column<Value = unknown> = {
  readonly kind: Kind
  readonly nullable: boolean
  /** The value of a row that doesn't say. */
  readonly default?: string | number | boolean
  /** Filled in by the store: a new id, when the row was made, when it last changed. */
  readonly auto?: 'id' | 'created' | 'updated'
  readonly doc?: string
  /** Types only: what a row holds here. */
  readonly value?: Value
}

/** A link to another table. `one` is held here (`column` is the key on this table), `many` points back (`column` is the key on the other). */
export type Relation = {
  readonly kind: 'one' | 'many'
  readonly table: () => AnyTable
  readonly column: string
  /** For `one`: what happens to this row when the one it points to is deleted. `cascade` deletes it too. */
  readonly onDelete?: 'restrict' | 'set null' | 'cascade'
}

/**
 * How a table's rows belong to a record scope (src/core/scopes.ts), for the
 * guard every store is behind (scope.ts). A table without one is shared.
 *
 * - `own`: the row says itself, in `column` (an object named in `scopes.objects`).
 * - `owner`: the row hangs off a record, named by the `object` and `record`
 *   columns, and `column` holds a copy of that record's scope. A row on no
 *   record holds the scope it was made in. `personal` rows are a person's own
 *   (a favourite): whoever can read the record may make and remove them.
 *
 * - `link`: the row joins two records (a links table of a many-to-many
 *   relation, objects.ts) and has no scope of its own: it belongs to the scope
 *   of each scoped record it joins. `ends` names its relations to those two
 *   records. Only a links table with a scoped object at one end or both has it.
 */
export type TableScope =
  | { readonly kind: 'own'; readonly column: string }
  | { readonly kind: 'link'; readonly ends: readonly string[] }
  | {
      readonly kind: 'owner'
      readonly column: string
      readonly object: string
      readonly record: string
      readonly personal?: boolean
    }

type ColumnValue = string | number | boolean

/**
 * A condition on one column: it holds a value, one of several, none of them
 * (empty holds none), or is (or isn't) empty.
 */
export type ColumnCondition =
  | { readonly column: string; readonly equals: ColumnValue }
  | { readonly column: string; readonly empty: boolean }
  | { readonly column: string; readonly in: readonly ColumnValue[] }
  | { readonly column: string; readonly notIn: readonly ColumnValue[] }

/** A condition, or at least one of several groups of conditions that each all hold. */
export type ColumnClause =
  | ColumnCondition
  | { readonly anyOf: readonly (readonly ColumnCondition[])[] }

/**
 * Columns no two rows may share the values of, among the rows that meet every
 * clause of `where` (a partial unique index; all rows when it is empty). An
 * empty value never clashes. `rule` is the name a refusal is known by: an
 * object's `unique` rule in spool.config.json (src/core/rules.ts).
 */
export type UniqueWhere = {
  readonly rule: string
  readonly columns: readonly string[]
  readonly where: readonly ColumnClause[]
}

export type Table<Row = unknown, Insert = unknown> = {
  /** The name of one row, e.g. "Task". Also its Prisma model. */
  readonly model: string
  /** The table's name in the database, e.g. "tasks". */
  readonly name: string
  readonly doc?: string
  /** The column that identifies a row. */
  readonly primary: string
  readonly columns: Readonly<Record<string, Column>>
  readonly relations: Readonly<Record<string, Relation>>
  /** Sets of columns no two rows may share. */
  readonly unique: readonly (readonly string[])[]
  /** Uniqueness rules, each optionally over the rows a condition picks out (an object's `unique` in the config). */
  readonly uniqueWhere?: readonly UniqueWhere[] | undefined
  readonly indexes: readonly (readonly string[])[]
  /** Columns searched as text, most important first. */
  readonly search?: { readonly name: string; readonly columns: readonly string[] }
  /** Which record scope a row belongs to. Only looked at in a Spool whose config has `scopes`. */
  readonly scope?: TableScope | undefined
  /** Types only: what a row looks like, and what inserting one takes. */
  readonly row?: Row
  readonly insert?: Insert
}

// Any table, whatever its rows are.
export type AnyTable = Table<any, any>

/** The column's name in the database. */
export const columnName = (key: string): string => tableName(key)

// ── Columns ─────────────────────────────────────────────────────────────────

type Options = { doc?: string }

const column =
  <Value>(kind: Kind) =>
  (options: Options = {}): Column<Value> & { readonly nullable: false } => ({
    kind,
    nullable: false,
    ...options,
  })

export const text = column<string>('text')
export const integer = column<number>('integer')
export const float = column<number>('float')
export const boolean = column<boolean>('boolean')
/** A day, as "2026-11-23". */
export const date = column<string>('date')
export const timestamp = column<Date>('timestamp')

/** The same column, which may be empty. */
export const optional = <Value>(
  c: Column<Value>,
): Column<Value | null> & { readonly nullable: true } => ({ ...c, nullable: true })

/** The same column, with a value for rows that don't say. */
export const withDefault = <Value extends string | number | boolean>(
  c: Column<Value>,
  value: Value,
): Column<Value> & { readonly nullable: false; readonly default: Value } => ({
  ...c,
  nullable: false,
  default: value,
})

/** The row's id: a UUID the store makes, unless the insert gives one. */
export const id = () =>
  ({ kind: 'text', nullable: false, auto: 'id' }) as const satisfies Column<string>
/** When the row was made. */
export const createdAt = () =>
  ({ kind: 'timestamp', nullable: false, auto: 'created' }) as const satisfies Column<Date>
/** When the row last changed. */
export const updatedAt = () =>
  ({ kind: 'timestamp', nullable: false, auto: 'updated' }) as const satisfies Column<Date>

// ── Types of rows ───────────────────────────────────────────────────────────

type ValueOf<C> = C extends { readonly kind: 'timestamp'; readonly auto: string }
  ? Date
  : C extends { readonly auto: 'id' }
    ? string
    : C extends Column<infer Value>
      ? Value
      : never

type RowOf<C> = { -readonly [K in keyof C]: ValueOf<C[K]> }

/** Columns an insert may leave out: the ones that fill themselves in, have a default, or may be empty. */
type OptionalKeys<C> = {
  [K in keyof C]: C[K] extends
    | { readonly auto: string }
    | { readonly nullable: true }
    | { readonly default: unknown }
    ? K
    : never
}[keyof C]

type InsertOf<C> = { [K in Exclude<keyof C, OptionalKeys<C>>]: ValueOf<C[K]> } & {
  [K in OptionalKeys<C>]?: ValueOf<C[K]>
}

/** What a table is described with: its columns, and what is said about them. */
export type TableSpec<C extends Record<string, Column>> = {
  model: string
  name: string
  doc?: string
  /** The column that identifies a row, when it isn't `id`. */
  primary?: keyof C & string
  columns: C
  unique?: readonly (readonly (keyof C & string)[])[]
  indexes?: readonly (readonly (keyof C & string)[])[]
  search?: { name: string; columns: readonly (keyof C & string)[] }
  scope?: TableScope
}

/** The table these columns describe, with its rows' types. */
export type TableOf<C extends Record<string, Column>> = Table<RowOf<C>, InsertOf<C>>

/** Describe a table. Its rows' types follow from its columns. */
export function defineTable<const C extends Record<string, Column>>(
  spec: TableSpec<C>,
): TableOf<C> {
  return { primary: 'id', unique: [], indexes: [], ...spec, relations: {} }
}
