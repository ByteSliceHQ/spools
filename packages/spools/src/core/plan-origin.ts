/**
 * Where a migration plan should start, from what is on disk. `prisma migration
 * plan` starts from the `db` ref (`migrations/app/refs/db.json`). When the ref
 * is behind the last migration (the last one was applied with `db:migrate`,
 * which leaves the ref where it was), the plan it writes starts again from the
 * older state: it makes tables later migrations made already, and branches off
 * the path a database has taken. Prisma warns and writes it all the same.
 * `spools plan` asks this first, and stops instead.
 *
 * Pure: the command reads the folders and the ref, and prints what this says.
 */

/** A migration on disk: its folder, and the contracts it leads from and to (`migration.json`). */
export type PlannedMigration = {
  readonly name: string
  readonly from: string | null
  readonly to: string
}

export type PlanOrigin =
  /** The ref is where the migrations end, or there are none yet: plan as it is. */
  | { readonly ok: true }
  /** The plan would start from the wrong place. `from` is the folder to name with `--from`, when one is right. */
  | { readonly ok: false; readonly why: string; readonly from?: string }

/**
 * The migrations no other starts from: where the path ends. One, unless the
 * path has branched. A migration that leads nowhere new (a plan with nothing
 * in it) is no end of anything.
 */
export function lastMigrations(migrations: readonly PlannedMigration[]): PlannedMigration[] {
  const starts = new Set(migrations.map((each) => each.from))
  return migrations.filter((each) => each.from !== each.to && !starts.has(each.to))
}

/** Whether a plan made now would start where the migrations on disk end. */
export function planOrigin(
  migrations: readonly PlannedMigration[],
  /** The contract the `db` ref points at, or null when there is no ref. */
  ref: string | null,
): PlanOrigin {
  // Nothing on disk: Prisma makes the first migration from the ref, or from nothing.
  if (migrations.length === 0) {
    return { ok: true }
  }

  const ends = lastMigrations(migrations)
  const [last, ...others] = ends

  if (!last) {
    return { ok: true }
  }

  if (others.length > 0) {
    return {
      ok: false,
      why: `The migrations end in ${ends.length} places (${ends.map((each) => each.name).join(', ')}): an earlier plan branched off. Delete the migration that was never applied, or say which one to go on from.`,
    }
  }

  if (ref === last.to) {
    return { ok: true }
  }

  if (ref === null) {
    return {
      ok: false,
      from: last.name,
      why: 'There is no `db` ref (migrations/app/refs/db.json), so the plan has nowhere to start.',
    }
  }

  const behind = migrations.find((each) => each.to === ref || each.from === ref)

  return {
    ok: false,
    from: last.name,
    why: behind
      ? `The \`db\` ref is behind the last migration (${last.name}): a plan from it would make again what later migrations made already, and branch off them. \`db:migrate\` leaves the ref where it was.`
      : `The \`db\` ref points at tables no migration leads to (\`db:push\` moved it on), so the plan has nowhere to start.`,
  }
}
