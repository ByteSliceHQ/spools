import { z } from 'zod'

import {
  createRecordFn,
  getRecordFn,
  runActionFn,
  updateRecordFn,
} from '../../../server/crm.functions'
import { layoutRecordsFn, layoutSummaryFn } from '../../../server/layouts.functions'
import { createTaskFn, saveNoteFn } from '../../../server/workspace.functions'
import type { PublicCrmConfig } from '../../config'
import { type LayoutToolName, OBJECT_KEY } from '../../openui/tools'
import { whereSchema } from '../../openui/where'

/**
 * What each of a layout's tools does (their names and shapes are
 * src/crm/openui/tools.ts): a call to the server function the CRM's own pages
 * use for the same thing. So a layout reads what its reader may read and
 * changes what they may change, and nothing else: there is no other way in.
 *
 * Every record a tool gives carries `_object`, its object's key, so a component
 * handed the record alone (`Field(job.record, "stage")`) knows what it is.
 */

/** What a tool is called with, and a record as one comes and goes: named values, whatever they are. */
const rowSchema = z.record(z.string(), z.unknown())
const rowsSchema = z.array(z.unknown())

type Row = z.output<typeof rowSchema>

/** What `getRecordFn` gives: the record page's own data. */
export type RecordPayload = Awaited<ReturnType<typeof getRecordFn>>

/** A record nested under a relation field, with its object's key; anything else as it was. */
const nestedUnder = (objectKey: string) =>
  z.union([rowSchema.transform((row) => ({ ...row, [OBJECT_KEY]: objectKey })), z.unknown()])

/** A record with `_object`, and the records nested under its relation fields with theirs. */
export function tagged(config: PublicCrmConfig, objectKey: string, row: Row) {
  const fields = config.objects[objectKey]?.fields ?? {}

  const nested = Object.entries(fields).flatMap(([key, field]) => {
    if (field.type !== 'relation' && field.type !== 'relations') {
      return []
    }

    const one = nestedUnder(field.to)
    const many = rowsSchema.safeParse(row[key])
    return [[key, many.success ? many.data.map((held) => one.parse(held)) : one.parse(row[key])]]
  })

  return { ...row, ...Object.fromEntries(nested), [OBJECT_KEY]: objectKey }
}

/** What the `record` tool gives, from the record page's data. */
export function recordResult(config: PublicCrmConfig, objectKey: string, data: RecordPayload) {
  return {
    record: data.record ? tagged(config, objectKey, data.record) : {},
    activities: data.activities,
    tasks: data.tasks,
    notes: data.notes,
    // By "<object>.<field>": `job.related["payments.project"]`.
    related: Object.fromEntries(
      data.related.map((group) => [
        `${group.objectKey}.${group.field}`,
        group.rows.map((row) => tagged(config, group.objectKey, row)),
      ]),
    ),
  }
}

const EMPTY_RECORD = { record: {}, activities: [], tasks: [], notes: [], related: {} }

const recordArgs = z.object({ object: z.string().min(1), id: z.string().min(1) })
const text = z.string().trim().min(1)

const recordsArgs = z.object({
  object: z.string().min(1),
  where: whereSchema.optional(),
  q: z.string().optional(),
  sort: z.object({ field: z.string(), dir: z.enum(['asc', 'desc']).default('asc') }).optional(),
  limit: z.number().optional(),
})

const summaryArgs = z.object({
  object: z.string().min(1),
  by: z.string().optional(),
  sum: z.string().optional(),
  where: whereSchema.optional(),
  top: z.number().optional(),
  fields: z.array(z.string()).optional(),
})

const valuesArgs = z.object({ values: rowSchema })

/** Says what was wrong with a call in the layout author's terms, not the schema's. */
function read<Schema extends z.ZodType>(tool: string, schema: Schema, args: Row): z.output<Schema> {
  const result = schema.safeParse(args)

  if (!result.success) {
    const [issue] = result.error.issues
    const at = issue?.path.join('.') ?? ''
    throw new Error(
      `${tool}: ${at ? `\`${at}\` ` : ''}${issue?.message ?? 'was given the wrong arguments'}`,
    )
  }

  return result.data
}

export type LayoutToolOptions = {
  readonly config: PublicCrmConfig
  /** Whoever is signed in, with the roles they hold. */
  readonly me: { id: string; name: string; email: string; roles: readonly string[] }
  /**
   * A record the page already holds (a record page's own data): the `record`
   * tool gives it once instead of asking the server again. Null when there is
   * none, or it has been given.
   */
  readonly held?: (objectKey: string, id: string) => RecordPayload | null
  /** Runs after a tool changed something, so the rest of the page (the sidebar's counts) follows. */
  readonly changed?: () => Promise<void> | void
}

/** The tools as OpenUI's Renderer takes them: a function by name. */
export function layoutToolProvider({ config, me, held, changed }: LayoutToolOptions) {
  const after = async <Result extends object>(result: Result): Promise<Result> => {
    await changed?.()
    return result
  }

  return {
    record: async (args: Row) => {
      // A layout draws once before its `$id` is known to it: nothing to read yet.
      const ref = recordArgs.safeParse(args)

      if (!ref.success) {
        return EMPTY_RECORD
      }

      const data =
        held?.(ref.data.object, ref.data.id) ??
        (await getRecordFn({ data: { objectKey: ref.data.object, id: ref.data.id } }))

      return recordResult(config, ref.data.object, data)
    },

    records: async (args: Row) => {
      const { object, ...rest } = read('records', recordsArgs, args)
      const page = await layoutRecordsFn({ data: { objectKey: object, ...rest } })
      return { rows: page.rows.map((row) => tagged(config, object, row)), total: page.total }
    },

    summary: async (args: Row) => {
      const { object, ...rest } = read('summary', summaryArgs, args)
      const summary = await layoutSummaryFn({ data: { objectKey: object, ...rest } })

      return {
        ...summary,
        groups: summary.groups.map((group) => ({
          ...group,
          rows: group.rows.map((row) => tagged(config, object, row)),
        })),
      }
    },

    me: () => Promise.resolve(me),

    update_record: async (args: Row) => {
      const { object, id } = read('update_record', recordArgs, args)
      const { values } = read('update_record', valuesArgs, args)
      return after(await updateRecordFn({ data: { objectKey: object, id, values } }))
    },

    create_record: async (args: Row) => {
      const { object } = read('create_record', z.object({ object: z.string().min(1) }), args)
      const { values } = read('create_record', valuesArgs, args)
      return after(await createRecordFn({ data: { objectKey: object, values } }))
    },

    run_action: async (args: Row) => {
      const { object, id } = read('run_action', recordArgs, args)
      const { action } = read('run_action', z.object({ action: text }), args)
      const result = await runActionFn({ data: { objectKey: object, id, actionId: action } })
      return after({ message: result.message })
    },

    create_task: async (args: Row) => {
      const task = read(
        'create_task',
        z.object({
          title: text,
          dueDate: z.string().nullish(),
          object: z.string().optional(),
          id: z.string().optional(),
        }),
        args,
      )

      const created = await createTaskFn({
        data: {
          title: task.title,
          dueDate: task.dueDate || null,
          assigneeId: me.id,
          objectKey: task.object ?? null,
          recordId: task.id ?? null,
        },
      })

      return after(created)
    },

    add_note: async (args: Row) => {
      const { object, id } = read('add_note', recordArgs, args)

      const note = read(
        'add_note',
        z.object({ title: z.string().optional(), body: z.string().min(1) }),
        args,
      )

      const saved = await saveNoteFn({
        data: { title: note.title ?? '', body: note.body, objectKey: object, recordId: id },
      })

      return after(saved)
    },
  } satisfies Record<LayoutToolName, (args: Row) => Promise<object>>
}
