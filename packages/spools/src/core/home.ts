/**
 * The pipeline Home shows each person (`home.pipeline` in spool.config.json):
 * their open records by stage, and how often they win. Pure and shared by
 * server and client: the server reads the records (`pipelineSummary` in
 * src/server/workspace.ts) and the page shows what this makes of them.
 *
 * The types here are not exported. A page's loader data is part of an app's
 * route types, and a type an app cannot import by name fails its build
 * (TS2883); unexported, they are written out in full there.
 */
import { weighted } from './options'

type StageOption = { value: string; label?: string; color?: string; probability?: number }

type PipelineStage = {
  /** The stage's value; empty for records that have no stage, or one the config no longer lists. */
  value: string
  label: string
  color?: string
  count: number
  /** The sum of the value field over the stage's records; 0 when nothing is totalled. */
  total: number
}

type OpenPipeline = {
  /** The stages that hold open records, in the order the config lists them. */
  stages: PipelineStage[]
  count: number
  total: number
  /** `total` with each record scaled by its stage's win probability. Null when no stage has one. */
  weighted: number | null
}

/**
 * The fields that say whose a record is: `home.pipeline.owner` names one, or a
 * few when a record has more than one person on it (who sold it, who designs it).
 */
export const ownerFields = (owner: string | readonly string[]): string[] => [owner].flat()

/** How far back the win rate looks, when the config names the date a record closed. */
export const WIN_RATE_DAYS = 90
/** Home reads at most this many open records. A person's own pipeline is far smaller. */
export const OPEN_PIPELINE_LIMIT = 2000

/** Records with no stage, or with one that is no longer an option. */
const NO_STAGE = 'No stage'

/**
 * Open records by stage. `rows` are the open records' stage and value: a
 * record with no stage has an empty one, and one with no value has 0.
 */
export function summariseOpen(
  options: StageOption[],
  rows: { stage: string; value: number }[],
): OpenPipeline {
  const byStage = new Map<string, { count: number; total: number }>()

  for (const row of rows) {
    const stage = options.some((o) => o.value === row.stage) ? row.stage : ''
    const at = byStage.get(stage) ?? { count: 0, total: 0 }
    at.count += 1
    at.total += row.value
    byStage.set(stage, at)
  }

  const stages: PipelineStage[] = options.flatMap((o) => {
    const at = byStage.get(o.value)
    return at ? [{ value: o.value, label: o.label ?? o.value, color: o.color, ...at }] : []
  })

  const unplaced = byStage.get('')

  if (unplaced) {
    stages.push({ value: '', label: NO_STAGE, ...unplaced })
  }

  const weighs = options.some((o) => o.probability !== undefined)

  return {
    stages,
    count: stages.reduce((n, s) => n + s.count, 0),
    total: stages.reduce((n, s) => n + s.total, 0),
    weighted: weighs
      ? stages.reduce(
          (n, s) =>
            n +
            weighted(
              s.total,
              options.find((o) => o.value === s.value),
            ),
          0,
        )
      : null,
  }
}

/** The share of closed records that were won, 0 to 100; null when none closed. */
export const winRate = (won: number, lost: number): number | null =>
  won + lost === 0 ? null : Math.round((won / (won + lost)) * 100)

type OwnedRecord = {
  /** The user id the record names; empty when it names nobody. */
  owner: string
  stage: string
  value: number
  /** The day it was won or lost, YYYY-MM-DD; empty when the record doesn't say. */
  closedOn: string
}

type PersonPipeline = {
  /** A user id; empty for records that name nobody. */
  id: string
  name: string
  open: number
  total: number
  won: number
  lost: number
}

/**
 * The pipeline per person, for Reports: each owner's open records and what
 * they add up to, and how many they won and lost. With `since`, a record
 * counts as won or lost only if it closed on or after that day. People with
 * nothing to count are left out; the busiest pipeline comes first.
 */
export function summariseByOwner(
  rows: OwnedRecord[],
  pipeline: { won: readonly string[]; lost: readonly string[] },
  users: readonly { id: string; name: string }[],
  since?: string,
): PersonPipeline[] {
  const people = new Map<string, PersonPipeline>()

  for (const row of rows) {
    const known = users.find((u) => u.id === row.owner)

    const person = people.get(row.owner) ?? {
      id: row.owner,
      name: known?.name ?? (row.owner === '' ? 'Nobody' : 'Former teammate'),
      open: 0,
      total: 0,
      won: 0,
      lost: 0,
    }

    const won = pipeline.won.includes(row.stage)

    if (!won && !pipeline.lost.includes(row.stage)) {
      person.open += 1
      person.total += row.value
    } else if (since === undefined || row.closedOn >= since) {
      person[won ? 'won' : 'lost'] += 1
    } else {
      // Closed before the period: nothing of this record is counted.
      continue
    }

    people.set(row.owner, person)
  }

  return [...people.values()].toSorted(
    (a, b) => b.total - a.total || b.open - a.open || b.won - a.won || a.name.localeCompare(b.name),
  )
}
