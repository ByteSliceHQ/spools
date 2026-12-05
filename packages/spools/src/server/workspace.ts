import { Effect } from 'effect'
import { z } from 'zod'

import {
  activityTable,
  type DateRange,
  type LoggableKind,
  logSummary,
  type PersonActivity,
  summariseActivity,
} from '../core/activity'
import { addDays, type Condition, type Filters, type Sort, todayIn } from '../core/filters'
import {
  OPEN_PIPELINE_LIMIT,
  ownerFields,
  summariseByOwner,
  summariseOpen,
  WIN_RATE_DAYS,
} from '../core/home'
import { LINKS_EXPORT, LINKS_SEPARATOR } from '../core/links'
import { hasProbabilities, weighted } from '../core/options'
import { roleHome } from '../core/roles'
import { fieldPath } from '../core/sequences'
import { textToHtml } from './email'
import { hasFeature } from './features'
import { sendFromMailbox } from './mailbox'
import { canSee, editsNothing, mustEdit, mustSee, outsideHidden, seen } from './object-access'
import {
  type ActivityInput,
  addActivity,
  countMatching,
  type SpoolValue,
  emailSummary,
  getRecord,
  listRecords,
  recordTitlesOf,
  refreshStats,
  relatedField,
  relatedRecord,
  valueText,
} from './records'
import { Email } from './runtime/email'
import {
  type DatabaseError,
  Invalid,
  NotFound,
  type ScopeRefused,
  type Timeout,
} from './runtime/errors'
import { mustWrite } from './scopes'
import { touchHanging } from './signals'
import { spoolConfig, getObject } from './spool'
import { and, asc, desc, gte, isNull, lt, oneOf, or } from './store/query'
import { Store } from './store/store'
import { Activity, Favorite, Note, Task } from './store/tables'
import type { StaffUser } from './users'

/**
 * Workspace features that sit beside records: tasks, notes, favourites, reports
 * and CSV import/export. All server-only; reached through operations/workspace.ts.
 */

type RecordRef = { objectKey: string | null; recordId: string | null }

/** Look up titles for a set of record references: one query per object, however many records. */
export const recordTitles = Effect.fn('workspace.recordTitles')(function* (refs: RecordRef[]) {
  const byObject = new Map<string, string[]>()

  for (const r of refs) {
    if (r.objectKey && r.recordId && Object.hasOwn(spoolConfig().objects, r.objectKey)) {
      const ids = byObject.get(r.objectKey) ?? []
      ids.push(r.recordId)
      byObject.set(r.objectKey, ids)
    }
  }

  const titles: Record<string, string> = {}

  yield* Effect.forEach(
    [...byObject.entries()],
    ([objectKey, ids]) =>
      Effect.map(recordTitlesOf(objectKey, ids), (found) => {
        for (const [id, title] of found) {
          titles[`${objectKey}:${id}`] = title
        }
      }),
    { concurrency: 'unbounded', discard: true },
  )

  return titles
})

/** `NotFound` when any of these objects is kept from whoever asks: a task or note on such a record is not there for them. */
const mustSeeAll = Effect.fn('workspace.mustSeeAll')(function* (
  objectKeys: readonly (string | null | undefined)[],
) {
  for (const key of objectKeys) {
    if (key) {
      yield* mustSee(key)
    }
  }
})

/**
 * Fails unless whoever asks may change what hangs off these records (role
 * access, object-access.ts): a task or note on a record whose object they may
 * only read is refused in words, as a change to the record is, and one on a
 * record kept from them is not found. One on no record is refused only to
 * someone who may change nothing at all, as record scopes refuse it.
 */
const mustEditAll = Effect.fn('workspace.mustEditAll')(function* (
  objectKeys: readonly (string | null | undefined)[],
) {
  // Not found comes before "you may only read", whichever is named first.
  yield* mustSeeAll(objectKeys)
  const keys = objectKeys.filter((key): key is string => !!key)

  for (const key of keys) {
    yield* mustEdit(key)
  }

  // Record scopes' store guard refuses this itself, with its own words.
  if (keys.length === 0 && (yield* editsNothing)) {
    return yield* new Invalid({ message: 'You can look at these records, but not change them.' })
  }

  return undefined
})

// ── Tasks ───────────────────────────────────────────────────────────────────

export type TaskInput = {
  title: string
  dueDate?: string | null
  assigneeId?: string | null
  objectKey?: string | null
  recordId?: string | null
}

export const listTasks = Effect.fn('workspace.listTasks')(function* (
  filter: { assigneeId?: string; objectKey?: string; recordId?: string } = {},
) {
  const store = yield* Store
  const onRecord = Boolean(filter.objectKey && filter.recordId)
  const visible = yield* seen

  // A record kept from whoever asks has no tasks for them, and its tasks are not in their lists.
  if (onRecord && filter.objectKey) {
    yield* mustSee(filter.objectKey)
  }

  const tasks = yield* store.find(Task, {
    // A column left undefined is not a condition.
    where: {
      assigneeId: filter.assigneeId || undefined,
      objectKey: onRecord ? filter.objectKey : undefined,
      recordId: onRecord ? filter.recordId : undefined,
    },
    order: [desc('createdAt')],
    limit: 500,
  })

  const titles = yield* recordTitles(tasks)
  return tasks
    .filter((t) => visible(t.objectKey))
    .map((t) => ({
      ...t,
      recordTitle:
        t.objectKey && t.recordId ? (titles[`${t.objectKey}:${t.recordId}`] ?? null) : null,
    }))
})

/** A task changed: the record it is on shows a different "next task due", and its pages hear of it. */
const taskChanged = (
  task: { objectKey?: string | null; recordId?: string | null } | null | undefined,
) =>
  task?.objectKey && task.recordId
    ? Effect.andThen(
        refreshStats(task.objectKey, task.recordId),
        touchHanging(task.objectKey, task.recordId),
      )
    : Effect.void

export const createTask = Effect.fn('workspace.createTask')(function* (
  input: TaskInput,
  userId: string,
) {
  const store = yield* Store
  // A task on a record is a change to what hangs off it: for whoever may change the record.
  yield* mustEditAll([input.objectKey])

  const task = yield* store.insert(Task, {
    title: input.title,
    dueDate: input.dueDate ?? null,
    assigneeId: input.assigneeId ?? userId,
    objectKey: input.objectKey ?? null,
    recordId: input.recordId ?? null,
    createdBy: userId,
  })

  yield* taskChanged(task)
  return task
})

/** `userId` is whoever made the change; it is recorded as the person who completed the task. */
export const updateTask = Effect.fn('workspace.updateTask')(function* (
  id: string,
  patch: Partial<TaskInput> & { completed?: boolean },
  userId?: string,
) {
  const { completed, ...fields } = patch
  const store = yield* Store
  const before = yield* store.first(Task, { where: { id } })

  // A task on a record kept from whoever asks is not there for them; nor is moving one onto such a
  // record. One on a record they may only read, or moved onto one, they don't change.
  yield* mustEditAll([before?.objectKey, fields.objectKey])

  // Only a change to `completed` touches when the task was completed, and by whom.
  const changes =
    completed === undefined
      ? fields
      : {
          ...fields,
          completedAt: completed ? new Date() : null,
          completedBy: completed ? (userId ?? null) : null,
        }

  yield* store.update(Task, { where: { id } }, changes)

  const task = yield* store.first(Task, { where: { id } })
  yield* taskChanged(task)

  // Moved to another record: the one it left has a different "next task due" too.
  if (before && (before.recordId !== task?.recordId || before.objectKey !== task?.objectKey)) {
    yield* taskChanged(before)
  }

  return task
})

export const deleteTask = Effect.fn('workspace.deleteTask')(function* (id: string) {
  const store = yield* Store
  const task = yield* store.first(Task, { where: { id } })
  yield* mustEditAll([task?.objectKey])
  yield* store.remove(Task, { where: { id } })
  yield* taskChanged(task)
})

/** Open tasks assigned to a user that are due today or overdue (a front end's badge). */
export const dueTaskCount = Effect.fn('workspace.dueTaskCount')(function* (userId: string) {
  const today = new Date().toISOString().slice(0, 10)
  const store = yield* Store

  const open = yield* store.find(Task, {
    where: { assigneeId: userId, completedAt: null },
    limit: 500,
  })

  return open.filter((t) => t.dueDate && t.dueDate <= today).length
})

// ── Notes ───────────────────────────────────────────────────────────────────

export type NoteInput = {
  title: string
  body: string
  objectKey?: string | null
  recordId?: string | null
}

export const listNotes = Effect.fn('workspace.listNotes')(function* (
  filter: { objectKey?: string; recordId?: string } = {},
) {
  const store = yield* Store
  const visible = yield* seen

  if (filter.objectKey && filter.recordId) {
    yield* mustSee(filter.objectKey)
  }

  const notes = yield* store.find(Note, {
    where:
      filter.objectKey && filter.recordId
        ? { objectKey: filter.objectKey, recordId: filter.recordId }
        : undefined,
    order: [desc('updatedAt')],
    limit: 200,
  })

  const titles = yield* recordTitles(notes)
  return notes
    .filter((n) => visible(n.objectKey))
    .map((n) => ({
      ...n,
      recordTitle:
        n.objectKey && n.recordId ? (titles[`${n.objectKey}:${n.recordId}`] ?? null) : null,
    }))
})

export const createNote = Effect.fn('workspace.createNote')(function* (
  input: NoteInput,
  author: { id: string; name: string },
) {
  const store = yield* Store
  yield* mustEditAll([input.objectKey])

  const note = yield* store.insert(Note, {
    title: input.title || 'Untitled note',
    body: input.body,
    objectKey: input.objectKey ?? null,
    recordId: input.recordId ?? null,
    authorId: author.id,
    authorName: author.name,
  })

  yield* touchHanging(note.objectKey, note.recordId)
  return note
})

export const updateNote = Effect.fn('workspace.updateNote')(function* (
  id: string,
  patch: { title?: string; body?: string },
) {
  const store = yield* Store
  yield* mustEditAll([(yield* store.first(Note, { where: { id } }))?.objectKey])
  yield* store.update(Note, { where: { id } }, patch)
  const note = yield* store.first(Note, { where: { id } })
  yield* touchHanging(note?.objectKey, note?.recordId)
  return note
})

export const deleteNote = Effect.fn('workspace.deleteNote')(function* (id: string) {
  const store = yield* Store
  const note = yield* store.first(Note, { where: { id } })
  yield* mustEditAll([note?.objectKey])
  yield* store.remove(Note, { where: { id } })
  yield* touchHanging(note?.objectKey, note?.recordId)
})

// ── Favourites ──────────────────────────────────────────────────────────────

export const listFavorites = Effect.fn('workspace.listFavorites')(function* (userId: string) {
  const store = yield* Store

  const rows = yield* store.find(Favorite, {
    where: { userId },
    order: [asc('createdAt')],
    limit: 50,
  })

  const titles = yield* recordTitles(rows)
  return rows.flatMap((f) => {
    const title = titles[`${f.objectKey}:${f.recordId}`]
    return title ? [{ objectKey: f.objectKey, recordId: f.recordId, title }] : []
  })
})

export const isFavorite = Effect.fn('workspace.isFavorite')(function* (
  userId: string,
  objectKey: string,
  recordId: string,
) {
  const store = yield* Store
  return (yield* store.count(Favorite, { where: { userId, objectKey, recordId } })) > 0
})

export const toggleFavorite = Effect.fn('workspace.toggleFavorite')(function* (
  userId: string,
  objectKey: string,
  recordId: string,
) {
  yield* mustSee(objectKey)
  const store = yield* Store
  const existing = yield* store.first(Favorite, { where: { userId, objectKey, recordId } })

  if (existing) {
    yield* store.remove(Favorite, { where: { id: existing.id } })
    return false
  }

  yield* store.insert(Favorite, { userId, objectKey, recordId })
  return true
})

// ── Logged activities ───────────────────────────────────────────────────────

export type LogActivityInput = {
  objectKey: string
  recordId: string
  kind: LoggableKind
  outcome?: string | null
  /** When the call or meeting took place. Defaults to now. */
  occurredAt?: Date | null
  notes?: string | null
}

/**
 * A line the app's own code puts on a record's timeline (`addActivity` in
 * `@swirls/spools/extensions`), for whoever it runs for: a change to the
 * record, so refused to someone who may only read its object, and not found to
 * someone it is kept from. The server's own lines go through
 * `records.addActivity`, which asks nothing.
 */
export const addActivityFor = Effect.fn('workspace.addActivityFor')(function* (
  input: ActivityInput,
) {
  yield* mustEdit(input.objectKey)
  return yield* addActivity(input)
})

/**
 * Put a call or meeting on a record's timeline, credited to the teammate who
 * logged it. A line on the timeline is a change to the record: for whoever may
 * change its object (role access).
 */
export const logActivity = Effect.fn('workspace.logActivity')(function* (
  input: LogActivityInput,
  user: { id: string; name: string },
) {
  yield* mustEdit(input.objectKey)

  return yield* addActivity({
    objectKey: input.objectKey,
    recordId: input.recordId,
    kind: input.kind,
    summary: logSummary(input.kind, input.outcome),
    body: input.notes?.trim() || null,
    actor: user.name,
    actorId: user.id,
    occurredAt: input.occurredAt ?? new Date(),
    outcome: input.outcome ?? null,
  })
})

// ── One-to-one email ────────────────────────────────────────────────────────

export type RecordEmailInput = {
  objectKey: string
  recordId: string
  /** The email field the message goes to: the record's own, or a related record's (`client.email`). */
  field: string
  subject: string
  body: string
  /** Which of their mailboxes to send from, when the teammate has more than one. */
  from?: { provider: 'google' | 'microsoft'; accountEmail: string } | undefined
}

/** What an email field must at least hold to be written to. */
const emailAddress = z.string()

/**
 * Send a one-to-one email to a record's address and keep it on the timeline.
 * An email to a record's address is a change to that record: it is sent only
 * for someone who may change it (`mustWrite`), and that is settled before
 * anything is sent. The line on the timeline is written afterwards, and by
 * then it is too late to refuse: the message has gone.
 */
export const sendRecordEmail = Effect.fn('workspace.sendRecordEmail')(function* (
  input: RecordEmailInput,
  user: StaffUser,
) {
  // An email to a record is a change to it: refused first to whoever may only read its object.
  yield* mustEdit(input.objectKey)
  const obj = getObject(input.objectKey)
  // The record's own address, or that of a record it is related to (`client.email` on a deal).
  const { relation, field } = fieldPath(input.field)

  const via =
    relation !== undefined && Object.hasOwn(obj.fields, relation) ? obj.fields[relation] : undefined

  const holder =
    relation === undefined ? obj : via?.type === 'relation' ? getObject(via.to) : undefined

  if (!holder || !Object.hasOwn(holder.fields, field) || holder.fields[field]?.type !== 'email') {
    return yield* new Invalid({ message: 'Not an email field' })
  }

  const record = yield* getRecord(input.objectKey, input.recordId)

  if (!record) {
    return yield* new NotFound({ what: 'Record' })
  }

  // Before any mailbox or provider is asked for anything: by record scopes, as by role access above.
  yield* mustWrite(input.objectKey, record)

  const to = emailAddress.safeParse(
    relation === undefined ? record[field] : relatedField(record[relation], field),
  ).data

  if (to === undefined || !to.includes('@')) {
    return yield* new Invalid({ message: 'This record has no email address' })
  }

  const message = { to, subject: input.subject, text: input.body, html: textToHtml(input.body) }
  // From one of the teammate's own mailboxes when one may send, so it sits in
  // their Sent folder; otherwise through the app's email provider.
  let fallback: string | undefined

  const from = yield* (
    hasFeature('mailbox') ? sendFromMailbox(user, message, input.from) : Effect.succeed(null)
  ).pipe(
    Effect.catchTag('MailboxError', (error) =>
      Effect.sync(() => {
        fallback = error.message
        return null
      }),
    ),
  )

  const sent = from ? true : (yield* Email.use((email) => email.send(message))).sent

  yield* addActivity({
    objectKey: input.objectKey,
    recordId: input.recordId,
    kind: 'email',
    summary: sent
      ? emailSummary('sent', input.subject)
      : `drafted an email (email is not configured, so it was not sent): ${input.subject}`,
    body: input.body,
    actor: user.name,
    actorId: user.id,
    outcome: sent ? 'sent' : 'not_sent',
  })

  return {
    sent,
    /** The teammate's own address when it went from their mailbox. */
    from: from?.accountEmail ?? null,
    /** Why their mailbox wasn't used, when it should have been. */
    fallback: fallback ?? null,
  }
})

const ACTIVITY_REPORT_LIMIT = 20_000

/** Every row of a query, a page at a time, up to the report limit. */
const drain = <T>(
  page: (paging: {
    limit: number
    offset: number
  }) => Effect.Effect<T[], DatabaseError | Timeout | ScopeRefused>,
) =>
  Effect.gen(function* () {
    const rows: T[] = []

    for (let offset = 0; offset < ACTIVITY_REPORT_LIMIT; offset += 1000) {
      const batch = yield* page({ limit: 1000, offset })
      rows.push(...batch)

      if (batch.length < 1000) {
        break
      }
    }

    return rows
  })

export type ActivityReport = { rows: PersonActivity[]; truncated: boolean }

/**
 * Calls, emails, meetings, completed tasks and notes per person between two
 * moments. A logged call or meeting counts on the day it took place, not the
 * day it was entered.
 */
export const activityReport = Effect.fn('workspace.activityReport')(function* (
  range: DateRange,
  users: { id: string; name: string }[],
) {
  const store = yield* Store
  // Work on records kept from whoever asks is not counted for them (object-access.ts).
  const outside = yield* outsideHidden()

  const within = (column: string) =>
    outside
      ? and(gte(column, range.from), lt(column, range.to), outside)
      : and(gte(column, range.from), lt(column, range.to))

  const [activities, tasks, notes] = yield* Effect.all(
    [
      drain((paging) =>
        store.find(Activity, {
          filter: and(
            oneOf('kind', ['call', 'meeting', 'email']),
            or(within('occurredAt'), and(isNull('occurredAt'), within('createdAt'))),
          ),
          // The id settles ties, so no row is read twice or missed between pages.
          order: [asc('createdAt'), asc('id')],
          ...paging,
        }),
      ),
      drain((paging) =>
        store.find(Task, {
          filter: within('completedAt'),
          order: [asc('createdAt'), asc('id')],
          ...paging,
        }),
      ),
      drain((paging) =>
        store.find(Note, {
          filter: within('createdAt'),
          order: [asc('createdAt'), asc('id')],
          ...paging,
        }),
      ),
    ],
    { concurrency: 'unbounded' },
  )

  const report: ActivityReport = {
    rows: summariseActivity({ users, activities, tasks, notes }),
    truncated: [activities, tasks, notes].some((list) => list.length >= ACTIVITY_REPORT_LIMIT),
  }

  return report
})

/** The activity report as CSV, one line per person and a totals line. */
export function activityReportCsv(report: ActivityReport): string {
  return activityTable(report.rows)
    .map((line) => line.map(csvCell).join(','))
    .join('\n')
}

// ── Reports ─────────────────────────────────────────────────────────────────

export type Breakdown = {
  objectKey: string
  field: string
  /** A currency field summed per option, when the object has one. */
  valueField: string | null
  /** True when the field's options carry win probabilities, so `weighted` means something. */
  weighted: boolean
  rows: {
    value: string
    label: string
    color?: string
    count: number
    total: number
    weighted: number
  }[]
}

const REPORT_ROW_LIMIT = 5000

const allRows = Effect.fn('workspace.allRows')(function* (objectKey: string) {
  const rows = []

  for (let offset = 0; offset < REPORT_ROW_LIMIT; offset += 500) {
    // Reports read each row's own columns only.
    const page = yield* listRecords({ objectKey, limit: 500, offset, relations: 'none' })
    rows.push(...page)

    if (page.length < 500) {
      break
    }
  }

  return rows
})

/** The Monday that starts a date's week, as YYYY-MM-DD in UTC. */
const weekStart = (d: Date) => {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7))
  return day.toISOString().slice(0, 10)
}

/** A stored value as text, and an empty field as no text at all (`valueText` writes "null"). */
const textOrNone = (value: SpoolValue): string =>
  value === null || value === undefined ? '' : valueText(value)

/** A stored date as its day, YYYY-MM-DD; empty when there is none. */
const dayOf = (value: SpoolValue): string =>
  value instanceof Date ? value.toISOString().slice(0, 10) : textOrNone(value).slice(0, 10)

/**
 * One breakdown per select field, plus records created per week, for every
 * object. With `home.pipeline` in the config, also the pipeline per person:
 * `users` are the teammates to name them by.
 */
export const buildReports = Effect.fn('workspace.buildReports')(function* (
  users: readonly { id: string; name: string }[] = [],
) {
  const breakdowns: Breakdown[] = []
  const created: { objectKey: string; weeks: { week: string; count: number }[] }[] = []
  const selling = spoolConfig().home?.pipeline
  let pipeline = null

  const visible = yield* seen

  for (const [objectKey, obj] of Object.entries(spoolConfig().objects)) {
    // An object kept from whoever asks is not in their reports.
    if (!visible(objectKey)) {
      continue
    }

    const rows = yield* allRows(objectKey)

    if (selling?.object === objectKey) {
      const { stage, owner, value, closed } = selling

      const since = closed
        ? addDays(todayIn(spoolConfig().app.timezone), -WIN_RATE_DAYS)
        : undefined

      pipeline = {
        /** How many days back won and lost reach; null when they count every record. */
        days: closed ? WIN_RATE_DAYS : null,
        truncated: rows.length >= REPORT_ROW_LIMIT,
        /** The same records counted once for each owner field: by who sold them, by who designs them. */
        by: ownerFields(owner).map((field) => ({
          field,
          rows: summariseByOwner(
            rows.map((r) => ({
              owner: textOrNone(r[field]),
              stage: textOrNone(r[stage]),
              value: value ? Number(r[value]) || 0 : 0,
              closedOn: closed ? dayOf(r[closed]) : '',
            })),
            selling,
            users,
            since,
          ),
        })),
      }
    }

    const valueField =
      Object.keys(obj.fields).find((k) => obj.fields[k]?.type === 'currency') ?? null

    for (const [field, def] of Object.entries(obj.fields)) {
      if (def.type !== 'select') {
        continue
      }

      breakdowns.push({
        objectKey,
        field,
        valueField,
        weighted: valueField !== null && hasProbabilities(def),
        rows: def.options.map((o) => {
          const matching = rows.filter((r) => r[field] === o.value)

          const total = valueField
            ? matching.reduce((sum, r) => sum + (Number(r[valueField]) || 0), 0)
            : 0

          return {
            value: o.value,
            label: o.label ?? o.value,
            color: o.color,
            count: matching.length,
            total,
            weighted: weighted(total, o),
          }
        }),
      })
    }

    const weeks = new Map<string, number>()
    const now = new Date()

    for (let i = 11; i >= 0; i--) {
      weeks.set(weekStart(new Date(now.getTime() - i * 7 * 86_400_000)), 0)
    }

    for (const r of rows) {
      const week = weekStart(new Date(r.createdAt))

      if (weeks.has(week)) {
        weeks.set(week, (weeks.get(week) ?? 0) + 1)
      }
    }

    created.push({
      objectKey,
      weeks: [...weeks.entries()].map(([week, count]) => ({ week, count })),
    })
  }

  return { breakdowns, created, pipeline }
})

// ── Home ────────────────────────────────────────────────────────────────────

/**
 * The pipeline Home shows someone (`home.pipeline`): their open records by
 * stage, and how many they won and lost. Someone no record names (an owner, a
 * bookkeeper) is shown everyone's. Null in a Spool whose config has no
 * `home.pipeline`.
 */
export const pipelineSummary = Effect.fn('workspace.pipelineSummary')(function* (
  userId: string,
  /** The roles this person holds: they decide which owner fields make a record theirs. */
  held: readonly string[] = [],
) {
  const pipeline = spoolConfig().home?.pipeline
  const part = roleHome(spoolConfig(), held).pipeline

  // No pipeline in the config, or every role this person holds leaves it off their Home, or its
  // object is kept from them.
  if (!pipeline || !part || !(yield* canSee(pipeline.object))) {
    return null
  }

  const { object: objectKey, stage, value, closed, won, lost } = pipeline
  const stageField = getObject(objectKey).fields[stage]

  // The config is checked as it loads: this only tells the compiler what it found.
  if (stageField?.type !== 'select') {
    return null
  }

  // A record is someone's when any of the owner fields names them: one group of conditions
  // for each field, and a record that meets any group is counted once.
  const mine = (conditions: Condition[]): Filters =>
    part.owners.map((field) => [{ field, op: 'in', value: [userId] }, ...conditions])

  // 'team': a role that is shown everyone's. 'everyone': nobody's record names this person.
  const whose: 'mine' | 'everyone' | 'team' = part.team
    ? 'team'
    : (yield* countMatching({ objectKey, filters: mine([]) })) > 0
      ? 'mine'
      : 'everyone'

  const theirs = (conditions: Condition[]): Filters =>
    whose === 'mine' ? mine(conditions) : [conditions]

  const within: Condition[] = closed ? [{ field: closed, op: 'inLast', value: WIN_RATE_DAYS }] : []

  const closedAt = (stages: string[]) =>
    stages.length === 0
      ? Effect.succeed(0)
      : countMatching({
          objectKey,
          filters: theirs([{ field: stage, op: 'in', value: stages }, ...within]),
        })

  const open = Effect.gen(function* () {
    const rows = []

    for (let offset = 0; offset < OPEN_PIPELINE_LIMIT; offset += 500) {
      const page = yield* listRecords({
        objectKey,
        filters: theirs([{ field: stage, op: 'notIn', value: [...won, ...lost] }]),
        fields: value ? [stage, value] : [stage],
        relations: 'none',
        limit: 500,
        offset,
      })

      rows.push(...page)

      if (page.length < 500) {
        return { rows, truncated: false }
      }
    }

    return { rows, truncated: true }
  })

  const [{ rows, truncated }, wonCount, lostCount] = yield* Effect.all(
    [open, closedAt(won), closedAt(lost)],
    { concurrency: 'unbounded' },
  )

  return {
    ...summariseOpen(
      stageField.options,
      rows.map((r) => ({
        stage: textOrNone(r[stage]),
        value: value ? Number(r[value]) || 0 : 0,
      })),
    ),
    /** Whose records these are: the person's own, everyone's when none name them, or the team's for a role that sees it. */
    whose,
    /** The owner fields that make a record this person's. */
    owners: part.owners,
    won: wonCount,
    lost: lostCount,
    /** How many days back `won` and `lost` reach; null when they count every record. */
    days: closed ? WIN_RATE_DAYS : null,
    /** There are more open records than were read: the figures cover the first of them. */
    truncated,
  }
})

// ── CSV ─────────────────────────────────────────────────────────────────────

function csvCell(value: SpoolValue): string {
  if (value === null || value === undefined) {
    return ''
  }

  const text = value instanceof Date ? value.toISOString() : valueText(value)
  // Neutralise spreadsheet formulas, then quote anything with separators.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/**
 * CSV of every record matching a query (up to 10,000). Relations export as the
 * related title; a `relations` field as its titles in one cell, with "; "
 * between them (up to `LINKS_EXPORT` of them), which an import reads back.
 */
export const exportCsv = Effect.fn('workspace.exportCsv')(function* (
  objectKey: string,
  filter: { q?: string; filters?: Filters; sort?: Sort[]; viewerId?: string },
) {
  const obj = getObject(objectKey)
  const keys = Object.keys(obj.fields)
  const lines = [['id', ...keys].map(csvCell).join(',')]

  for (let offset = 0; offset < 10_000; offset += 500) {
    const page = yield* listRecords({
      objectKey,
      ...filter,
      limit: 500,
      offset,
      relations: 'titles',
      links: LINKS_EXPORT,
    })

    for (const r of page) {
      lines.push(
        [
          r.id,
          ...keys.map((k) => {
            const field = obj.fields[k]
            const value = r[k]
            const related = field?.type === 'relation' ? relatedRecord(value) : undefined

            if (field?.type === 'relation' && related) {
              return related[getObject(field.to).titleField]
            }

            if (field?.type === 'relations') {
              const titleField = getObject(field.to).titleField

              return (Array.isArray(value) ? value : [])
                .map((item) => valueText(relatedField(item, titleField) ?? ''))
                .join(`${LINKS_SEPARATOR} `)
            }

            return value
          }),
        ]
          .map(csvCell)
          .join(','),
      )
    }

    if (page.length < 500) {
      break
    }
  }

  return lines.join('\n')
})
