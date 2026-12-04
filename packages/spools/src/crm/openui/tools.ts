/**
 * The tools a layout reads and changes the CRM with: what `Query("record", …)`
 * and `Mutation("update_record", …)` name. Pure: the names, what each takes and
 * gives, for the prompt and for `spools ui check`. What each does is
 * src/crm/ui/openui/tools.ts, which calls the CRM's own server functions, so a
 * layout reaches nothing its reader couldn't reach on the classic pages.
 */

import type { ToolSpec } from '@openuidev/lang-core'

/** A tool as the prompt describes it, and whether it only reads: one for `Query`, or one that changes something, for `Mutation`. */
export type LayoutTool = ToolSpec & { readonly name: string; readonly reads: boolean }

/** The key a tool puts a record's object under: `job.record._object` is "projects". */
export const OBJECT_KEY = '_object'

const text = { type: 'string' }
const object = { type: 'string', description: 'An object key: "deals"' }
const id = { type: 'string', description: "A record's id" }
const values = { type: 'object', description: 'Field keys and their new values' }

const input = <Properties>(properties: Properties, required: string[]) => ({
  type: 'object',
  properties,
  required,
})

export const layoutTools = [
  {
    name: 'record',
    description:
      'One record with what hangs off it. `record` has its fields (a relation as the related record, and `<field>Id`), `activities` its timeline, `tasks`, `notes`, and `related` the records of other objects that point at it, keyed "<object>.<field>": `job.related["payments.project"]`.',
    inputSchema: input({ object, id }, ['object', 'id']),
    outputSchema: {
      type: 'object',
      properties: {
        record: { type: 'object' },
        activities: { type: 'array' },
        tasks: { type: 'array' },
        notes: { type: 'array' },
        related: { type: 'object' },
      },
    },
    reads: true,
  },
  {
    name: 'records',
    description:
      'Records of an object. `where` keeps those whose fields equal the values given (a list means any of them; "@me" is whoever is signed in): `{stage: ["won", "ordering"], owner: "@me"}`. A relation is matched by id: `{client: $id}`. For more than equality a field takes `{op, value}`, one of the list filters\' questions: `{closeDate: {op: "inNext", value: 30}}`, `{amount: {op: "gte", value: 10000}}`, `{status: {op: "notIn", value: ["received"]}}`, `{dueDate: {op: "before", value: $today}}`. `q` searches the object\'s searchable fields; `sort` is `{field, dir}`; `limit` is at most 200 (50 when left out). Gives `rows` and `total`, how many match in all.',
    inputSchema: input(
      {
        object,
        where: { type: 'object' },
        q: text,
        sort: {
          type: 'object',
          properties: { field: text, dir: { type: 'string', enum: ['asc', 'desc'] } },
        },
        limit: { type: 'number' },
      },
      ['object'],
    ),
    outputSchema: {
      type: 'object',
      properties: { rows: { type: 'array' }, total: { type: 'number' } },
    },
    reads: true,
  },
  {
    name: 'summary',
    description:
      'Every record of an object that `where` keeps, counted, and a number field of theirs added up: not a page of them, all of them. `by` is a select, user, relation, boolean or text field whose values are the `groups`; `sum` is a number or currency field. Each group has `value`, `label` (the option\'s label, the teammate\'s name, the record\'s title), `color`, `count`, `sum`, `weighted` (the sum by the option\'s `probability`, when options have one) and `rows`, its `top` largest records (at most 10; none when left out) with their title and the `fields` asked for. A select\'s groups are its options in order, empty ones too, or only the ones `where` names: `{object: "deals", by: "stage", sum: "amount", where: {stage: ["proposal", "negotiation"], owner: "@me"}, top: 5}`. Gives `groups`, and `count`, `sum` and `weighted` over them all; `capped` is true when there were more than 10,000 records to count.',
    inputSchema: input(
      {
        object,
        by: { type: 'string', description: 'The field to group by' },
        sum: { type: 'string', description: 'A number or currency field to add up' },
        where: { type: 'object' },
        top: { type: 'number' },
        fields: { type: 'array', items: text },
      },
      ['object'],
    ),
    outputSchema: {
      type: 'object',
      properties: {
        groups: { type: 'array' },
        count: { type: 'number' },
        sum: { type: 'number' },
        weighted: { type: 'number' },
        capped: { type: 'boolean' },
      },
    },
    reads: true,
  },
  {
    name: 'me',
    description: 'Whoever is signed in: `id`, `name`, `email` and the `roles` they hold.',
    inputSchema: input({}, []),
    outputSchema: {
      type: 'object',
      properties: { id: text, name: text, email: text, roles: { type: 'array' } },
    },
    reads: true,
  },
  {
    name: 'update_record',
    description: 'Change fields of a record. Gives its `id`.',
    inputSchema: input({ object, id, values }, ['object', 'id', 'values']),
    outputSchema: { type: 'object', properties: { id: text } },
    reads: false,
  },
  {
    name: 'create_record',
    description: 'Make a record. Gives its `id`.',
    inputSchema: input({ object, values }, ['object', 'values']),
    outputSchema: { type: 'object', properties: { id: text } },
    reads: false,
  },
  {
    name: 'run_action',
    description:
      "Run one of an object's actions (`actions` in crm.config.json) on a record. Gives its `message`.",
    inputSchema: input({ object, id, action: { type: 'string', description: "The action's id" } }, [
      'object',
      'id',
      'action',
    ]),
    outputSchema: { type: 'object', properties: { message: text } },
    reads: false,
  },
  {
    name: 'create_task',
    description:
      'Add a task, for a record when `object` and `id` are given. `dueDate` is a day: "2026-12-31".',
    inputSchema: input({ title: text, dueDate: text, object, id }, ['title']),
    outputSchema: { type: 'object', properties: { id: text } },
    reads: false,
  },
  {
    name: 'add_note',
    description: 'Add a note to a record.',
    inputSchema: input({ object, id, title: text, body: text }, ['object', 'id', 'body']),
    outputSchema: { type: 'object', properties: { id: text } },
    reads: false,
  },
] as const satisfies readonly LayoutTool[]

export type LayoutToolName = (typeof layoutTools)[number]['name']

export const layoutToolNames: readonly string[] = layoutTools.map((tool) => tool.name)
