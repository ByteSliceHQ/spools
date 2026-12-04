import { action, markReactive } from '@openuidev/lang-core'
import { z } from 'zod'

/**
 * The Spools kit: the components a layout (`ui` in crm.config.json) is written
 * with, in OpenUI Lang. Each is a name, what it is for, and its arguments in
 * order (OpenUI Lang arguments are positional: the order of a schema's keys is
 * the order they are written in).
 *
 * This file has no React in it, so the command line can check a layout and
 * write the prompt a coding agent authors one from (`spools ui`). What each
 * draws is src/crm/ui/openui/components.tsx, which must have one renderer for
 * every spec here: the type there fails when one is missing.
 *
 * The kit is the CRM's own parts under other names: a `Field` is the record
 * page's editable field, a `Timeline` its activity list. A layout arranges
 * them; it never restyles them. What an app needs beyond the kit it adds as a
 * component of its own (`components` in src/spool.ui.ts, docs/layouts.md).
 */

/** A record as a tool gave it: its fields, `id`, and `_object`, the key of its object. */
const record = z
  .record(z.string(), z.unknown())
  .describe('A record from the `record` or `records` tool')

const records = z.array(z.record(z.string(), z.unknown())).describe('Records from a tool')
const children = z.array(z.unknown()).describe('Child components, in order')
const fields = z.array(z.string()).describe('Field keys of the object, in order')

/** A prop a `$variable` is bound to: the control reads it and writes it back. */
function bound() {
  const schema = z.unknown().optional().describe('The $variable it reads and writes')
  markReactive(schema)
  return schema
}

export type KitSpec<Schema extends z.ZodObject = z.ZodObject> = {
  readonly name: string
  readonly description: string
  readonly props: Schema
}

const spec = <Schema extends z.ZodObject>(value: KitSpec<Schema>): KitSpec<Schema> => value

// ── Layout ────────────────────────────────────────────────────────────────────

export const pageSpec = spec({
  name: 'Page',
  description:
    'The root of every layout: a scrolling page. `width` is narrow (a form), content (reading, the default), wide (a dashboard) or full.',
  props: z.object({
    children,
    width: z.enum(['narrow', 'content', 'wide', 'full']).optional(),
    title: z.string().optional().describe('A heading above the page'),
    subtitle: z.string().optional(),
  }),
})

export const stackSpec = spec({
  name: 'Stack',
  description: 'Children one under another.',
  props: z.object({ children, gap: z.enum(['sm', 'md', 'lg']).optional() }),
})

export const rowSpec = spec({
  name: 'Row',
  description: 'Children side by side, wrapping when there is no room.',
  props: z.object({ children, align: z.enum(['start', 'center', 'end', 'between']).optional() }),
})

export const columnsSpec = spec({
  name: 'Columns',
  description:
    'Children in columns that stack on a narrow screen. `widths` shares the space: "2:1" makes the first twice the second.',
  props: z.object({ children, widths: z.string().optional() }),
})

export const cardSpec = spec({
  name: 'Card',
  description: 'A bordered panel, with an optional heading and a control beside it.',
  props: z.object({
    children,
    title: z.string().optional(),
    action: z.unknown().optional().describe('A Button or Link shown beside the heading'),
  }),
})

export const sectionSpec = spec({
  name: 'Section',
  description: 'A titled group that folds away. Open unless `open` is false.',
  props: z.object({
    title: z.string(),
    children,
    open: z.boolean().optional(),
    count: z.number().optional().describe('A count shown beside the title'),
  }),
})

export const tabSpec = spec({
  name: 'Tab',
  description: 'One tab of Tabs.',
  props: z.object({ label: z.string(), children, count: z.number().optional() }),
})

export const tabsSpec = spec({
  name: 'Tabs',
  description: 'Tabs: one Tab shown at a time.',
  props: z.object({ tabs: z.array(z.unknown()).describe('Tab components') }),
})

export const dividerSpec = spec({
  name: 'Divider',
  description: 'A thin line between two things.',
  props: z.object({}),
})

// ── Text and numbers ──────────────────────────────────────────────────────────

export const headingSpec = spec({
  name: 'Heading',
  description: 'A heading. `level` 1 is the largest, 3 the smallest (default 2).',
  props: z.object({ text: z.string(), level: z.number().optional() }),
})

export const textSpec = spec({
  name: 'Text',
  description: 'A line or paragraph of plain text.',
  props: z.object({
    text: z.string(),
    tone: z.enum(['default', 'muted', 'danger', 'success']).optional(),
  }),
})

export const badgeSpec = spec({
  name: 'Badge',
  description:
    'A short label in a pill. `color` is one of the colours select options use: gray, red, orange, amber, green, teal, blue, indigo, purple, pink.',
  props: z.object({ text: z.string(), color: z.string().optional() }),
})

export const statSpec = spec({
  name: 'Stat',
  description:
    'One number with its label. `format` is number, currency or percent; `hint` is a line under it; `to` makes the tile a link to a page of the CRM ("/deals").',
  props: z.object({
    label: z.string(),
    value: z.union([z.number(), z.string()]).nullable(),
    hint: z.string().optional(),
    format: z.enum(['number', 'currency', 'percent']).optional(),
    to: z.string().optional(),
  }),
})

/** Groups as the `summary` tool gives them. */
const groups = z
  .array(z.record(z.string(), z.unknown()))
  .describe('`groups` from the `summary` tool')

export const statsSpec = spec({
  name: 'Stats',
  description:
    'A tile for each group of a summary: its label and its count, with its sum as the line under it. `show` "sum" puts the sum first; `format` (number or currency) is how the sum is written.',
  props: z.object({
    groups,
    show: z.enum(['count', 'sum']).optional(),
    format: z.enum(['number', 'currency']).optional(),
  }),
})

export const funnelSpec = spec({
  name: 'Funnel',
  description:
    "A summary as bars, one for each group in order: its label, a bar of its sum (of its count when nothing is summed), the sum and the count. A group that came with `rows` (the tool's `top`) opens to list them, each a link to its record, with `fields` of theirs beside the title. `object` is the object of those records; `format` (number or currency) is how sums are written; `hideEmpty` leaves out groups with no records; `empty` is what it says with none at all.",
  props: z.object({
    groups,
    object: z.string().describe('The object key of the groups’ records'),
    format: z.enum(['number', 'currency']).optional(),
    fields: fields.optional().describe('Fields shown beside each record’s title'),
    hideEmpty: z.boolean().optional(),
    empty: z.string().optional(),
  }),
})

export const stepsSpec = spec({
  name: 'Steps',
  description:
    'One line of steps that a record, and the records it leads to, move along: a deal and then the job it became. Each step is `{label, on}`, where `on` names the values that put a record on it by "<object>.<field>": `{label: "Proposal", on: {"deals.stage": ["proposal", "negotiation"]}}`. `records` are given in the order the story goes, and the last one that is on a step says where things stand; one that is missing or still loading is passed over. `stops` are values that end the line early, with what to say: `{"deals.stage": {lost: "This deal was lost."}}`. Read only: Stages is the one that moves a record.',
  props: z.object({
    steps: z.array(z.record(z.string(), z.unknown())).describe('`{label, on}` in order'),
    records: z.array(z.unknown()).describe('Records, earliest in the story first'),
    stops: z.record(z.string(), z.unknown()).optional(),
  }),
})

export const emptySpec = spec({
  name: 'Empty',
  description: 'A quiet line for when there is nothing to show.',
  props: z.object({ text: z.string() }),
})

// ── Records ───────────────────────────────────────────────────────────────────

export const recordHeaderSpec = spec({
  name: 'RecordHeader',
  description:
    "A record's title, with a few of its fields beside it. Give `fields` the ones that sum it up.",
  props: z.object({ record, fields: fields.optional() }),
})

export const recordActionsSpec = spec({
  name: 'RecordActions',
  description:
    "What people do to a record: write an email, log a call or meeting, add a note or task, and the object's own actions. Nothing is shown to someone who can't change the record.",
  props: z.object({ record }),
})

export const fieldSpec = spec({
  name: 'Field',
  description:
    'One field of a record with its label, edited in place by whoever may change it. The same control as the classic record page.',
  props: z.object({
    record,
    field: z.string().describe('A field key of the record’s object'),
    label: z.string().optional().describe('Instead of the field’s own label'),
  }),
})

export const fieldsSpec = spec({
  name: 'Fields',
  description: 'Several fields of a record, each edited in place, in one or two columns.',
  props: z.object({ record, fields, columns: z.number().optional() }),
})

export const valueSpec = spec({
  name: 'Value',
  description: 'A field of a record as it is shown, without its label and not editable.',
  props: z.object({ record, field: z.string() }),
})

export const stagesSpec = spec({
  name: 'Stages',
  description:
    "A record's place in a select field's options, as steps in order: the story so far. Whoever may change the record moves it by choosing a step.",
  props: z.object({ record, field: z.string().describe('A select field of the record’s object') }),
})

export const recordsSpec = spec({
  name: 'Records',
  description:
    'A list of records, each a link to its page, with a few of their fields as columns. `empty` is what it says with none.',
  props: z.object({
    object: z.string().describe('The object key of the rows'),
    rows: records,
    fields: fields
      .optional()
      .describe('Columns after the title; a few of the object’s when left out'),
    empty: z.string().optional(),
  }),
})

export const recordLinkSpec = spec({
  name: 'RecordLink',
  description: "A link to a record's page, labelled with its title unless `label` says otherwise.",
  props: z.object({ record, label: z.string().optional() }),
})

export const timelineSpec = spec({
  name: 'Timeline',
  description: "Activities, newest first: a record's history as the `record` tool gives it.",
  props: z.object({
    activities: records,
    limit: z.number().optional().describe('Show only the first so many'),
    empty: z.string().optional(),
  }),
})

export const tasksSpec = spec({
  name: 'Tasks',
  description:
    'Tasks, open ones first, each ticked off in place. With `record`, whoever may change it can add one for it.',
  props: z.object({ tasks: records, record: record.optional() }),
})

export const notesSpec = spec({
  name: 'Notes',
  description: 'Notes as cards. With `record`, whoever may change it can add one and open each.',
  props: z.object({ notes: records, record: record.optional() }),
})

export const filesSpec = spec({
  name: 'Files',
  description: "A record's files: its folder in the drive, to browse and upload to.",
  props: z.object({ record }),
})

export const panelsSpec = spec({
  name: 'Panels',
  description: "The panels modules put on this object's record pages (src/spool.ui.ts).",
  props: z.object({ record }),
})

// ── Controls ──────────────────────────────────────────────────────────────────

export const buttonSpec = spec({
  name: 'Button',
  description:
    'A button that runs an action: @Run a Mutation or Query, @Set a $variable, @Navigate, @Refresh, @Alert. `confirm` asks before it does.',
  props: z.object({
    label: z.string(),
    action: action().optional(),
    variant: z.enum(['default', 'primary', 'danger']).optional(),
    confirm: z.string().optional().describe('A question to answer yes to first'),
  }),
})

export const linkSpec = spec({
  name: 'Link',
  description: 'A link to a page of the CRM ("/deals", "/pages/today") or to a web address.',
  props: z.object({ label: z.string(), to: z.string() }),
})

export const newRecordSpec = spec({
  name: 'NewRecord',
  description:
    'A button that opens the new-record form for an object. `preset` fills fields in: `{clientId: job.record.clientId}`.',
  props: z.object({
    object: z.string(),
    label: z.string().optional(),
    preset: z.record(z.string(), z.unknown()).optional(),
  }),
})

export const inputSpec = spec({
  name: 'Input',
  description:
    'A text box bound to a $variable, to use in a Query or Mutation. `type` is text, number, date or search.',
  props: z.object({
    name: z.string(),
    placeholder: z.string().optional(),
    type: z.enum(['text', 'number', 'date', 'search']).optional(),
    value: bound(),
  }),
})

export const choiceSpec = spec({
  name: 'Choice',
  description: 'A dropdown bound to a $variable. Each option is a value, or `{value, label}`.',
  props: z.object({
    name: z.string(),
    options: z.array(z.union([z.string(), z.object({ value: z.string(), label: z.string() })])),
    value: bound(),
  }),
})

/** Every component of the kit, in the order the prompt lists them. */
export const kitSpecs = {
  Page: pageSpec,
  Stack: stackSpec,
  Row: rowSpec,
  Columns: columnsSpec,
  Card: cardSpec,
  Section: sectionSpec,
  Tabs: tabsSpec,
  Tab: tabSpec,
  Divider: dividerSpec,
  Heading: headingSpec,
  Text: textSpec,
  Badge: badgeSpec,
  Stat: statSpec,
  Stats: statsSpec,
  Funnel: funnelSpec,
  Empty: emptySpec,
  RecordHeader: recordHeaderSpec,
  RecordActions: recordActionsSpec,
  Field: fieldSpec,
  Fields: fieldsSpec,
  Value: valueSpec,
  Stages: stagesSpec,
  Steps: stepsSpec,
  Records: recordsSpec,
  RecordLink: recordLinkSpec,
  Timeline: timelineSpec,
  Tasks: tasksSpec,
  Notes: notesSpec,
  Files: filesSpec,
  Panels: panelsSpec,
  Button: buttonSpec,
  Link: linkSpec,
  NewRecord: newRecordSpec,
  Input: inputSpec,
  Choice: choiceSpec,
} as const

export type KitName = keyof typeof kitSpecs

/** The component every layout's `root` is. */
export const ROOT = 'Page'

/** How the prompt groups the kit. */
export const kitGroups = [
  {
    name: 'Layout',
    components: ['Page', 'Stack', 'Row', 'Columns', 'Card', 'Section', 'Tabs', 'Tab', 'Divider'],
  },
  {
    name: 'Text and numbers',
    components: ['Heading', 'Text', 'Badge', 'Stat', 'Stats', 'Funnel', 'Empty'],
    notes: [
      'Numbers over every record come from the `summary` tool, never from counting the rows of `records`, which is one page of them: `open = Query("summary", {object: "deals", by: "stage", sum: "amount", top: 5}, {groups: [], count: 0, sum: 0})`, then `Stat("Open deals", open.count, @Money(open.sum))` and `Funnel(open.groups, "deals", "currency")`.',
    ],
  },
  {
    name: 'Records',
    components: [
      'RecordHeader',
      'RecordActions',
      'Field',
      'Fields',
      'Value',
      'Stages',
      'Steps',
      'Records',
      'RecordLink',
      'Timeline',
      'Tasks',
      'Notes',
      'Files',
      'Panels',
    ],
    notes: [
      'A record comes from a Query: `job = Query("record", {object: "projects", id: $id}, {record: {}})`, then `Field(job.record, "stage")`.',
      'Field, Fields and Stages save a change themselves: no Mutation is needed for them.',
    ],
  },
  { name: 'Controls', components: ['Button', 'Link', 'NewRecord', 'Input', 'Choice'] },
] satisfies { name: string; components: KitName[]; notes?: string[] }[]

// ── Actions and functions ─────────────────────────────────────────────────────

/** `@Navigate("/deals")`: go to a page of the CRM. */
export const navigateAction = {
  name: 'Navigate',
  description: 'Go to a page of the CRM, by its path: "/deals", "/deals/<id>", "/pages/today"',
  params: z.object({ to: z.string() }),
} as const

/** `@Refresh()`: read everything on the page again. */
export const refreshAction = {
  name: 'Refresh',
  description: 'Read every Query on the page again, after something changed',
  params: z.object({}),
} as const

/** `@Alert("Marked won", "success")`: tell whoever pressed the button what happened. */
export const alertAction = {
  name: 'Alert',
  description:
    'Raise an alert over the page: a few words on what happened, and how it reads (info, success, warning or danger; info when left out). After a Mutation in the same Action it is raised only when the Mutation worked',
  params: z.object({
    text: z.string(),
    tone: z.enum(['info', 'success', 'warning', 'danger']).optional(),
  }),
} as const

const amount = z.union([z.number(), z.string()]).nullable()

/** Money as the CRM writes it. A currency field comes from the server as text: "12400.00". */
export function formatMoney(value: number | string | null | undefined): string {
  // Nothing is not zero: an empty amount is shown as nothing.
  if (value === null || value === undefined || value === '') {
    return ''
  }

  const number = Number(value)

  if (!Number.isFinite(number)) {
    return ''
  }

  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: Number.isInteger(number) ? 0 : 2,
  }).format(number)
}

const day = /^(\d{4})-(\d{2})-(\d{2})/

/** A date as the CRM writes one: "Dec 3, 2026". Empty for what is not a date. */
export function formatDay(value: string | null | undefined): string {
  const parts = value ? day.exec(value) : null

  if (!parts) {
    return ''
  }

  // Noon UTC, so no time zone turns the day into the one before.
  const at = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), 12))

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(at)
}

/** `@Money(deal.record.amount)`. */
export const moneyFunction = {
  name: 'Money',
  description: 'An amount as money: @Money(12400) is "$12,400"',
  params: z.object({ amount }),
  returns: z.string(),
  fn: ({ amount: value }: { amount: number | string | null }) => formatMoney(value),
} as const

/** `@Day(deal.record.closeDate)`. */
export const dayFunction = {
  name: 'Day',
  description: 'A date as people read one: @Day("2026-12-03") is "Dec 3, 2026"',
  params: z.object({ date: z.string().nullable() }),
  returns: z.string(),
  fn: ({ date }: { date: string | null }) => formatDay(date),
} as const
