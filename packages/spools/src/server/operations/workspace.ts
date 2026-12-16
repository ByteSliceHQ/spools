import { isDeepStrictEqual } from 'node:util'

import { Effect } from 'effect'
import { z } from 'zod'

import { LOGGABLE, loggableKinds } from '../../core/activity'
import {
  cleanFilters,
  droppedFilters,
  validStrictValues,
  relationIds,
  SYSTEM_COLUMNS,
} from '../../core/filters'
import { activeRuns, sequencesTick } from '../campaigns'
import { hasFeature } from '../features'
import { hiddenObjects } from '../object-access'
import * as records from '../records'
import * as config from '../runtime/config'
import { Invalid, NotFound } from '../runtime/errors'
import * as service from '../service'
import { spoolConfig, getObject } from '../spool'
import { Users } from '../users'
import * as views from '../views'
import * as workspace from '../workspace'
import { answers } from './answers'
import { nothing, staff } from './define'

/**
 * Everything beside plain record CRUD: views, tasks, notes, favourites,
 * reports, CSV and one-to-one email. Each is defined once here
 * (operations/define.ts) and reached by the HTTP API and the server's own code alike.
 */

const objectKey = z
  .string()
  .refine((k) => Object.hasOwn(spoolConfig().objects, k), 'Unknown object')

const id = z.string().uuid()
const recordLink = { objectKey: objectKey.nullish(), recordId: id.nullish() }

// ── Lists and views ─────────────────────────────────────────────────────────

const filterValue = z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))])

const plainCondition = z.object({
  field: z.string(),
  op: z.string(),
  value: filterValue.optional(),
})

const condition = plainCondition.extend({ where: z.array(plainCondition).optional() })
/**
 * Filters and sort as the browser sends them: the shape only. What they may
 * be, and how many, is decided by `cleanFilters` and `cleanSort`, which trim
 * and drop rather than refuse, so an address someone edited by hand shows a
 * list instead of an error. The page address is what bounds their size.
 */
const filtersInput = z.array(z.array(condition))
const sortField = z.object({ field: z.string(), dir: z.enum(['asc', 'desc']) })
const sortInput = z.array(sortField)
/** Search text, cut to a length worth searching for. */
const searchText = z.string().transform((q) => q.slice(0, 200))

/**
 * The view a request names, or none when it names none. A name that is no view
 * of the object's (one deleted since, one only its maker sees, a typing
 * mistake) is refused: read through no view instead, the page would hold
 * records the view was made to leave out, and nothing would say so.
 */
const namedView = (all: readonly views.ResolvedView[], viewId: string | undefined) => {
  if (viewId === undefined) {
    return Effect.succeed(null)
  }

  const view = all.find((v) => v.id === viewId)
  return view ? Effect.succeed(view) : Effect.fail(new NotFound({ what: 'View' }))
}

// Validate before the ordinary object parser strips misspelled keys or nested predicates.
const strictCondition = plainCondition
  .strict()
  .extend({ where: z.array(plainCondition.strict()).optional() })

const pageNumber = z.number().int().positive().max(10_000)
const pageLength = z.number().int().positive().max(500)

const listInput = z.object({
  objectKey,
  viewId: z.string().optional(),
  q: searchText.optional(),
  // A page number nobody could mean is the first page, not an error.
  page: pageNumber.catch(1).default(1),
  /** How many records a page holds: 50 unless it says, 500 at most (a board's worth). */
  pageSize: pageLength.catch(50).default(50),
  filters: filtersInput.optional(),
  sort: sortInput.optional(),
  /** The fields each record comes back with. Without it, all of them. */
  fields: z.array(z.string()).max(60).optional(),
  /** Totals over every record that matches, by field: `{ "value": "sum" }`. */
  calculations: z
    .record(z.string(), z.enum(['sum', 'avg', 'min', 'max', 'filled', 'empty']))
    .optional(),
})

/**
 * A page of an object's records: through the view the request names, or with
 * the filters and sort it carries, which stand in for the view's own. A request
 * that names no view is read through none: every record, newest first, unless
 * it carries filters or a sort of its own. A view is never chosen for it, so a
 * count taken without one is the object's whole count.
 */
export const getList = staff('records.list', {
  kind: 'read',
  summary:
    "A page of an object's records, through the view named by viewId or through none (every record) when it names none, with the views, the total, any totals asked for and the titles its filters name.",
  input: z.union([
    listInput.extend({ strict: z.literal(false).optional() }),
    listInput.strict().extend({
      strict: z.literal(true),
      q: z.string().max(200).optional(),
      page: pageNumber.default(1),
      pageSize: pageLength.default(50),
      sort: z.array(sortField.strict()).optional(),
      filters: z.array(z.array(strictCondition)).optional(),
    }),
  ]),
  answer: answers.list,
  run: ({ data, user }) =>
    Effect.gen(function* () {
      const all = yield* views.resolveViews(data.objectKey, user.id)
      const view = yield* namedView(all, data.viewId)
      const { page, pageSize } = data
      const { filters, sort } = views.activeSettings(data.objectKey, view ?? undefined, data)
      const query = { objectKey: data.objectKey, q: data.q, filters, viewerId: user.id }
      const obj = getObject(data.objectKey)

      const isColumn = (k: string) =>
        Object.hasOwn(obj.fields, k) || Object.hasOwn(SYSTEM_COLUMNS, k)

      if (data.strict) {
        if (view && data.filters === undefined) {
          return yield* new Invalid({
            message: 'Pass explicit filters. Saved views can discard obsolete conditions.',
          })
        }

        if (data.q !== undefined) {
          const words = records.searchWords(data.q)

          if (
            !words.length ||
            words.length > records.MAX_SEARCH_WORDS ||
            !records.searchableFields(obj).length
          ) {
            return yield* new Invalid({
              message: 'Supply one to eight search terms on an object with searchable fields.',
            })
          }
        }

        const hidden = yield* hiddenObjects

        // A count alone misses truncated values and conditions inside a reverse relation.
        for (const [i, group] of (data.filters ?? []).entries()) {
          if (!group.length) {
            return yield* new Invalid({ message: 'Empty filter group ' + (i + 1) })
          }

          for (const [j, item] of group.entries()) {
            const kept = filters[i]?.[j]

            if (
              !kept ||
              !isDeepStrictEqual(item, kept) ||
              records.reachesHidden(data.objectKey, kept, hidden) ||
              !validStrictValues(spoolConfig().objects, data.objectKey, kept)
            ) {
              return yield* new Invalid({
                message: `Invalid or truncated filter ${i + 1}.${j + 1} (${item.field} ${item.op}). Check field, operator, value and limits. Use records.get for id.`,
              })
            }
          }
        }

        const unknown = [...(data.fields ?? []), ...Object.keys(data.calculations ?? {})].find(
          (k) => !isColumn(k),
        )

        if (unknown !== undefined || (data.sort && !isDeepStrictEqual(data.sort, sort))) {
          return yield* new Invalid({
            message:
              unknown === undefined ? 'Invalid or truncated sort' : 'Unknown field ' + unknown,
          })
        }
      }

      const fields = data.fields?.filter(isColumn)

      const asked = Object.fromEntries(
        Object.entries(data.calculations ?? {}).filter(([k]) => isColumn(k)),
      )

      // A filter on a relation holds the related records' ids; a front end shows their titles.
      const named = Object.entries(relationIds(spoolConfig().objects, data.objectKey, filters))

      const [rows, total, calculations, filterTitles] = yield* Effect.all(
        [
          records.listRecords({
            ...query,
            sort,
            limit: pageSize,
            offset: (page - 1) * pageSize,
            // A list shows a related record's title and links to it; it needs no more of it.
            relations: 'titles',
            fields: fields && fields.length > 0 ? fields : undefined,
          }),
          records.countMatching(query),
          views.calculate(data.objectKey, query, asked),
          Effect.forEach(
            named,
            ([to, ids]) =>
              Effect.map(records.recordTitlesOf(to, ids), (found) => [to, found] as const),
            {
              concurrency: 'unbounded',
            },
          ),
        ],
        { concurrency: 'unbounded' },
      )

      const titles: Record<string, records.TitleOption[]> = {}

      for (const [to, found] of filterTitles) {
        titles[to] = [...found].map(([recordId, title]) => ({ id: recordId, title }))
      }

      return {
        views: all,
        view,
        /** The filters and sort in force: the view's, or the ones the request carried. */
        active: { filters, sort },
        // A filter is never refused, so one that did nothing is said here: which, and why.
        dropped:
          data.filters === undefined
            ? []
            : droppedFilters(spoolConfig().objects, data.objectKey, data.filters),
        rows,
        total,
        hasMore: page * pageSize < total,
        calculations,
        titles,
      }
    }),
})

const viewPatch = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  sort: sortInput.optional(),
  filters: filtersInput.optional(),
})

export const saveView = staff('views.save', {
  kind: 'write',
  summary: "Changes the settings given of one of an object's views.",
  input: z.object({ objectKey, viewId: z.string(), patch: viewPatch }),
  run: ({ data, user }) =>
    Effect.gen(function* () {
      const { filters, ...rest } = data.patch
      // Filters left out of the patch keep the view's own.
      const patch: views.ViewPatch = { ...rest }

      if (filters) {
        patch.filters = cleanFilters(spoolConfig().objects, data.objectKey, filters)
      }

      yield* views.saveView(data.objectKey, data.viewId, patch, user.id)

      return { ok: true }
    }),
})

export const createView = staff('views.create', {
  kind: 'write',
  summary: 'Creates a view of an object, copying what it is not given from another view.',
  input: z.object({
    objectKey,
    label: z.string().trim().min(1).max(80),
    copyFrom: z.string().optional(),
    /** The filters and sort to save with the new view. */
    filters: filtersInput.optional(),
    sort: sortInput.optional(),
    /** Only the person creating it will see it. */
    private: z.boolean().optional(),
  }),
  run: ({ data, user }) =>
    Effect.gen(function* () {
      const { filters, sort: sorted, ...input } = data

      // What isn't given is copied from the view it starts from.
      const settings: Partial<Pick<views.ViewSettings, 'filters' | 'sort'>> = {}

      if (filters) {
        settings.filters = cleanFilters(spoolConfig().objects, data.objectKey, filters)
      }

      if (sorted) {
        settings.sort = sorted
      }

      return { id: yield* views.createView(data.objectKey, { ...input, settings }, user.id) }
    }),
})

export const deleteView = staff('views.delete', {
  kind: 'write',
  summary: "Deletes one of an object's views.",
  input: z.object({ objectKey, viewId: z.string() }),
  run: ({ data, user }) =>
    Effect.gen(function* () {
      yield* views.deleteView(data.objectKey, data.viewId, user.id)
      return { ok: true }
    }),
})

// ── Import / export ─────────────────────────────────────────────────────────

export const exportCsv = staff('records.exportCsv', {
  kind: 'read',
  summary:
    "An object's records, through the view named by viewId or through none (every record) when it names none, with the search, filters and sort given, as CSV.",
  input: z.object({
    objectKey,
    viewId: z.string().optional(),
    q: searchText.optional(),
    filters: filtersInput.optional(),
    sort: sortInput.optional(),
  }),
  run: ({ data, user }) =>
    Effect.gen(function* () {
      const all = yield* views.resolveViews(data.objectKey, user.id)
      const view = yield* namedView(all, data.viewId)

      // The filters and sort the request carries, else the view's.
      const { filters, sort: sorted } = views.activeSettings(
        data.objectKey,
        view ?? undefined,
        data,
      )

      return {
        csv: yield* workspace.exportCsv(data.objectKey, {
          q: data.q,
          filters,
          sort: sorted,
          viewerId: user.id,
        }),
      }
    }),
})

/**
 * The records of one object that an import's relation cells name, by title or
 * id. Matching happens here, against every record of the object, so the browser
 * needn't hold (and be limited to) a list of titles.
 */
export const matchRelationTitles = staff('records.matchTitles', {
  kind: 'read',
  summary: 'The records of one object that up to 1,000 titles or ids name.',
  input: z.object({ objectKey, values: z.array(z.string().max(2000)).min(1).max(1000) }),
  run: ({ data }) => records.matchTitles(data.objectKey, data.values),
})

/** Create records from parsed CSV rows: `service.importRecords`. */
export const importRecords = staff('records.import', {
  kind: 'write',
  summary:
    'Creates up to 1,000 records of one object from rows of text values, as a CSV import does.',
  input: z.object({
    objectKey,
    rows: z
      .array(z.record(z.string().max(60), z.string().max(20_000)))
      .min(1)
      .max(1000),
  }),
  run: ({ data, user }) => service.importRecords(data.objectKey, data.rows, user),
})

// ── Tasks ───────────────────────────────────────────────────────────────────

const dueDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullish()

export const listTasks = staff('tasks.list', {
  kind: 'read',
  summary: "Tasks: the asker's own, everyone's, or a record's.",
  input: z.object({ scope: z.enum(['mine', 'all']).default('mine'), ...recordLink }),
  run: ({ data, user }) =>
    workspace.listTasks({
      assigneeId: data.scope === 'mine' && !data.recordId ? user.id : undefined,
      objectKey: data.objectKey ?? undefined,
      recordId: data.recordId ?? undefined,
    }),
})

export const createTask = staff('tasks.create', {
  kind: 'write',
  summary: "Creates a task, on a record's timeline when it is for one.",
  input: z.object({
    title: z.string().trim().min(1).max(500),
    dueDate,
    assigneeId: z.string().max(200).nullish(),
    ...recordLink,
  }),
  run: ({ data, user }) =>
    Effect.gen(function* () {
      const task = yield* workspace.createTask(data, user.id)

      if (data.objectKey && data.recordId) {
        yield* records.addActivity({
          objectKey: data.objectKey,
          recordId: data.recordId,
          kind: 'task',
          summary: `added a task: ${data.title}`,
          actor: user.name,
          actorId: user.id,
        })
      }

      return { id: task.id }
    }),
})

export const updateTask = staff('tasks.update', {
  kind: 'write',
  summary: "Changes a task's title, due date, assignee or whether it is done.",
  input: z.object({
    id,
    title: z.string().trim().min(1).max(500).optional(),
    dueDate,
    assigneeId: z.string().max(200).nullish(),
    completed: z.boolean().optional(),
  }),
  run: ({ data, user }) =>
    Effect.gen(function* () {
      const { id: taskId, ...patch } = data
      const task = yield* workspace.updateTask(taskId, patch, user.id)

      if (task && data.completed && task.objectKey && task.recordId) {
        yield* records.addActivity({
          objectKey: task.objectKey,
          recordId: task.recordId,
          kind: 'task',
          summary: `completed a task: ${task.title}`,
          actor: user.name,
          actorId: user.id,
        })
      }

      return { ok: true }
    }),
})

export const deleteTask = staff('tasks.delete', {
  kind: 'write',
  summary: 'Deletes a task.',
  input: z.object({ id }),
  run: ({ data }) =>
    Effect.gen(function* () {
      yield* workspace.deleteTask(data.id)
      return { ok: true }
    }),
})

// ── Notes ───────────────────────────────────────────────────────────────────

export const listNotes = staff('notes.list', {
  kind: 'read',
  summary: "Notes: every note, or a record's.",
  input: z.object(recordLink),
  run: ({ data }) =>
    workspace.listNotes({
      objectKey: data.objectKey ?? undefined,
      recordId: data.recordId ?? undefined,
    }),
})

export const saveNote = staff('notes.save', {
  kind: 'write',
  summary:
    "Creates a note, on a record's timeline when it is for one, or changes one given its id.",
  input: z.object({
    id: id.optional(),
    title: z.string().trim().max(200),
    body: z.string().max(50_000),
    ...recordLink,
  }),
  run: ({ data, user }) =>
    Effect.gen(function* () {
      if (data.id) {
        yield* workspace.updateNote(data.id, {
          title: data.title || 'Untitled note',
          body: data.body,
        })

        return { id: data.id }
      }

      const note = yield* workspace.createNote(data, user)

      if (data.objectKey && data.recordId) {
        yield* records.addActivity({
          objectKey: data.objectKey,
          recordId: data.recordId,
          kind: 'note',
          summary: `added a note: ${note.title}`,
          actor: user.name,
          actorId: user.id,
        })
      }

      return { id: note.id }
    }),
})

export const deleteNote = staff('notes.delete', {
  kind: 'write',
  summary: 'Deletes a note.',
  input: z.object({ id }),
  run: ({ data }) =>
    Effect.gen(function* () {
      yield* workspace.deleteNote(data.id)
      return { ok: true }
    }),
})

// ── Favourites ──────────────────────────────────────────────────────────────

export const toggleFavorite = staff('favorites.toggle', {
  kind: 'write',
  summary: "Adds a record to the asker's favourites, or takes it off, and says which it is now.",
  input: z.object({ objectKey, recordId: id }),
  run: ({ data, user }) =>
    Effect.gen(function* () {
      return { favorite: yield* workspace.toggleFavorite(user.id, data.objectKey, data.recordId) }
    }),
})

// ── Reports ─────────────────────────────────────────────────────────────────

export const reports = staff('reports.overview', {
  kind: 'read',
  summary: "The Reports page's figures for the whole team.",
  input: nothing,
  run: () =>
    Effect.gen(function* () {
      return yield* workspace.buildReports(yield* (yield* Users).team)
    }),
})

// ── Logged activities and the activity report ───────────────────────────────

/** Log a call or meeting on a record. */
export const logActivity = staff('activities.log', {
  feature: 'contactTracking',
  kind: 'write',
  summary: "Logs a call or meeting, with its outcome and notes, on a record's timeline.",
  input: z
    .object({
      objectKey,
      recordId: id,
      kind: z.literal(loggableKinds),
      outcome: z.string().max(40).nullish(),
      /** When it took place; now if omitted. */
      occurredAt: z.coerce.date().nullish(),
      notes: z.string().max(20_000).nullish(),
    })
    .refine((d) => !d.outcome || LOGGABLE[d.kind].outcomes.some((o) => o.value === d.outcome), {
      message: 'Unknown outcome',
      path: ['outcome'],
    }),
  run: ({ data, user }) =>
    Effect.gen(function* () {
      if (!(yield* records.getRecord(data.objectKey, data.recordId))) {
        return yield* new NotFound({ what: 'Record' })
      }

      const activity = yield* workspace.logActivity(data, user)

      return { id: activity.id }
    }),
})

/** A report range: `from` inclusive, `to` exclusive, at most two years apart. */
const reportRange = z
  .object({ from: z.coerce.date(), to: z.coerce.date() })
  .refine(
    (r) => r.to > r.from && r.to.getTime() - r.from.getTime() <= 732 * 86_400_000,
    'Pick a range of up to two years',
  )

/** Calls, emails, meetings, completed tasks and notes per teammate. */
export const activityReport = staff('reports.activity', {
  feature: 'contactTracking',
  kind: 'read',
  summary:
    'Calls, emails, meetings, completed tasks and notes per teammate over a range of up to two years.',
  input: reportRange,
  run: ({ data }) =>
    Effect.gen(function* () {
      return yield* workspace.activityReport(data, yield* (yield* Users).team)
    }),
})

export const activityReportCsv = staff('reports.activityCsv', {
  feature: 'contactTracking',
  kind: 'read',
  summary: 'The activity report over a range of up to two years, as CSV.',
  input: reportRange,
  run: ({ data }) =>
    Effect.gen(function* () {
      return {
        csv: workspace.activityReportCsv(
          yield* workspace.activityReport(data, yield* (yield* Users).team),
        ),
      }
    }),
})

// ── Email ───────────────────────────────────────────────────────────────────

/** Send a one-to-one email to a record's address and keep it on the timeline. */
export const sendEmail = staff('email.send', {
  kind: 'write',
  summary:
    "Sends a one-to-one email to an address on a record, and keeps it on the record's timeline.",
  input: z.object({
    objectKey,
    recordId: id,
    field: z.string(),
    subject: z.string().trim().min(1).max(300),
    body: z.string().trim().min(1).max(20_000),
    /** Which of their mailboxes to send from, when the teammate has more than one. */
    from: z
      .object({ provider: z.enum(['google', 'microsoft']), accountEmail: z.string().max(320) })
      .optional(),
  }),
  run: ({ data, user }) => workspace.sendRecordEmail(data, user),
})

// ── Workflows ───────────────────────────────────────────────────────────────

/** What runs automatically: config automations, record actions, and email sequences, with recent runs. */
export const workflows = staff('workflows.overview', {
  kind: 'read',
  summary:
    'What runs automatically (automations, record actions and email sequences), whether it is set up to run, and recent runs.',
  input: nothing,
  run: () =>
    Effect.gen(function* () {
      const recent = (yield* records.recentActivities(200)).filter(
        (a) => a.kind === 'workflow' || a.kind === 'campaign' || a.kind === 'email',
      )

      const [titles, active] = yield* Effect.all(
        [
          workspace.recordTitles(recent),
          hasFeature('sequences') ? activeRuns() : Effect.succeed<Record<string, number>>({}),
        ],
        { concurrency: 2 },
      )

      return {
        swirlsConfigured: !!(yield* config.variable('SWIRLS_PROJECT_ID')),
        emailConfigured:
          !!(yield* config.variable('RESEND_API_KEY')) && !!(yield* config.variable('EMAIL_FROM')),
        // Only worth saying when there are sequences to run.
        sequencesTick:
          Object.keys(spoolConfig().campaigns).length === 0 ||
          sequencesTick(yield* config.environment),
        automations: spoolConfig().automations,
        actions: Object.entries(spoolConfig().objects).flatMap(([key, obj]) =>
          obj.actions.map((a) => ({ objectKey: key, label: a.label, run: a.run })),
        ),
        sequences: Object.entries(spoolConfig().campaigns).map(([key, c]) => ({
          key,
          label: c.label,
          objectKey: c.object,
          steps: c.steps.map((s) => ({ id: s.id, wait: s.wait, subject: s.subject })),
          stopWhen: c.stopWhen,
          active: active[key] ?? 0,
        })),
        runs: recent
          .slice(0, 30)
          .map((a) => ({ ...a, recordTitle: titles[`${a.objectKey}:${a.recordId}`] ?? null })),
      }
    }),
})
