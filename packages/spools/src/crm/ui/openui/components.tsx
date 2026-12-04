import { isElementNode } from '@openuidev/lang-core'
import {
  type ComponentRenderProps,
  defineComponent,
  useIsQueryLoading,
  useStateField,
  useTriggerAction,
} from '@openuidev/react-lang'
import { Link, useRouter } from '@tanstack/react-router'
import {
  CalendarCheck,
  Check,
  CheckSquare,
  ChevronDown,
  FileText,
  Mail,
  Phone,
  Plus,
  Zap,
} from 'lucide-react'
import {
  createContext,
  type CSSProperties,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { z } from 'zod'

import { runActionFn, updateRecordFn } from '../../../server/crm.functions'
import { recordFolderFn } from '../../../server/files.functions'
import type { CrmRecord } from '../../../server/store/objects'
import type { LoggableKind } from '../../activity'
import { fieldLabel } from '../../naming'
import {
  badgeSpec,
  buttonSpec,
  cardSpec,
  choiceSpec,
  columnsSpec,
  dividerSpec,
  emptySpec,
  fieldSpec,
  fieldsSpec,
  filesSpec,
  formatMoney,
  funnelSpec,
  headingSpec,
  inputSpec,
  type KitName,
  linkSpec,
  newRecordSpec,
  notesSpec,
  pageSpec,
  panelsSpec,
  recordActionsSpec,
  recordHeaderSpec,
  recordLinkSpec,
  recordsSpec,
  rowSpec,
  sectionSpec,
  stackSpec,
  stagesSpec,
  statSpec,
  statsSpec,
  stepsSpec,
  tabSpec,
  tabsSpec,
  tasksSpec,
  textSpec,
  timelineSpec,
  valueSpec,
} from '../../openui/specs'
import { stepAt, stepSchema, stopsSchema } from '../../openui/summary'
import { OBJECT_KEY } from '../../openui/tools'
import { allowedOptions } from '../../options'
import { useAlerts } from '../alerts'
import { Badge, FieldValue, type RecordData, textOf } from '../fields'
import { FileBrowser } from '../files'
import { fieldTypeIcons } from '../icons'
import { InlineField } from '../inline-field'
import { Avatar, Button, Count, cx, dotColor, inputClass } from '../kit'
import { NewRecordDialog } from '../new-record-dialog'
import { usePending } from '../pending'
import { emailTarget } from '../record-email'
import { RecordPanels } from '../slots'
import { useCrmConfig } from '../use-crm'
import {
  type ActivityItem,
  ActivityList,
  ComposeEmailDialog,
  LogActivityDialog,
  NoteCard,
  NoteDialog,
  type NoteItem,
  TaskDialog,
  type TaskItem,
  TaskRow,
} from '../workspace'
import { useWriteReach } from '../write-reach'

/**
 * What each component of the Spools kit draws (their names and arguments are
 * src/crm/openui/specs.ts). They are the CRM's own parts: a `Field` is the
 * record page's editable field, a `Timeline` its activity list, so a layout
 * looks and behaves like the rest of the CRM, and saves the way it does.
 *
 * `kit` at the end has one entry for every spec: TypeScript fails when one is
 * missing.
 */

// ── What the page around a layout tells its components ───────────────────────

export type LayoutPageState = {
  /** Changes when the page's data was read again: every Query then runs again. */
  readonly refreshKey: unknown
  /** The names of the layout's Query statements. */
  readonly queries: readonly string[]
  /**
   * The record the page is for, as the page itself last read it. A layout's own
   * copy of that record (its `record` Query) is read again only after the page's,
   * so a component that draws the record takes this one: it never shows what was
   * true before a save the page already knows about.
   */
  readonly record?: RecordData
}

export const LayoutPageContext = createContext<LayoutPageState>({ refreshKey: null, queries: [] })

/**
 * Runs the layout's queries again when the page around it was reloaded
 * (`router.invalidate()` after a save, or a live refresh), so a layout is never
 * left showing what was true before the change.
 */
function Refresher(): null {
  const { refreshKey, queries } = useContext(LayoutPageContext)
  const trigger = useTriggerAction()
  const latest = useRef({ trigger, queries })
  latest.current = { trigger, queries }
  const seen = useRef(refreshKey)

  useEffect(() => {
    if (Object.is(seen.current, refreshKey)) {
      return
    }

    seen.current = refreshKey

    void latest.current.trigger('', undefined, {
      steps: latest.current.queries.map((statementId) => ({
        type: 'run',
        statementId,
        refType: 'query',
      })),
    })
  }, [refreshKey])

  return null
}

// ── Records as a layout hands them over ──────────────────────────────────────

/** A record from a tool: whatever its fields hold, it is named values. */
const namedValues = z.record(z.string(), z.unknown())
const recordData = z.custom<RecordData>((value) => namedValues.safeParse(value).success)

/** A record as the store sends one, for the panels modules add. */
const stored = z.looseObject({ id: z.string(), createdAt: z.date(), updatedAt: z.date() })
const storedRecord = z.custom<CrmRecord>((value) => stored.safeParse(value).success)

const moment = z.union([z.date(), z.string()])

const activityItem: z.ZodType<ActivityItem> = z.object({
  id: z.string(),
  kind: z.string(),
  summary: z.string(),
  body: z.string().nullable(),
  actor: z.string().nullable(),
  createdAt: moment,
  occurredAt: moment.nullish(),
})

const taskItem: z.ZodType<TaskItem> = z.object({
  id: z.string(),
  title: z.string(),
  dueDate: z.string().nullable(),
  completedAt: moment.nullable(),
  assigneeId: z.string().nullable(),
  objectKey: z.string().nullable(),
  recordId: z.string().nullable(),
  recordTitle: z.string().nullable(),
  scope: z.string().nullish(),
})

const noteItem: z.ZodType<NoteItem> = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  authorName: z.string().nullable(),
  updatedAt: moment,
  objectKey: z.string().nullable(),
  recordId: z.string().nullable(),
  recordTitle: z.string().nullable(),
  scope: z.string().nullish(),
})

/**
 * A list a layout handed over. While a Query is still answering, what it will
 * give can be nothing at all, whatever the component's arguments say: nothing is an empty list.
 */
const anyList = z.array(z.unknown()).catch([])

/** The items of a list that are what the component shows; anything else a layout passed is left out. */
const listOf = <Item,>(item: z.ZodType<Item>) =>
  anyList.transform((values) =>
    values.flatMap((value) => {
      const read = item.safeParse(value)
      return read.success ? [read.data] : []
    }),
  )

const activityList = listOf(activityItem)
const taskList = listOf(taskItem)
const noteList = listOf(noteItem)
const recordList = listOf(recordData)
const keyList = listOf(z.string())

/**
 * A record a component was handed, with its object. Null until the Query that
 * reads it has answered (a layout draws once with its defaults), and for
 * anything that is not a record of this Spool.
 */
function useHeld(given: RecordData | undefined, object?: string) {
  const config = useCrmConfig()
  const page = useContext(LayoutPageContext).record
  const objectKey = object ?? textOf(given?.[OBJECT_KEY])
  const obj = Object.hasOwn(config.objects, objectKey) ? config.objects[objectKey] : undefined
  const id = textOf(given?.id)

  if (!given || !obj || id === '') {
    return null
  }

  // The page's own record: the page read it again before the layout's Query did.
  const record =
    page && textOf(page.id) === id && textOf(page[OBJECT_KEY]) === objectKey ? page : given

  return {
    config,
    objectKey,
    obj,
    record,
    id,
    title: textOf(record[obj.titleField], 'Untitled'),
    titleFieldOf: (key: string) => config.objects[key]?.titleField ?? 'id',
  }
}

type Held = NonNullable<ReturnType<typeof useHeld>>

/** What went wrong, as the server said it. */
const messageOf = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback

// ── Layout ────────────────────────────────────────────────────────────────────

const widths = {
  narrow: 'max-w-2xl',
  content: 'max-w-4xl',
  wide: 'max-w-6xl',
  full: 'max-w-none',
}

const Page = defineComponent({
  ...pageSpec,
  component: ({ props, renderNode }) => (
    <div className="min-h-0 flex-1 overflow-y-auto" data-layout="page">
      <Refresher />
      <div className={cx('mx-auto flex flex-col gap-4 p-4', widths[props.width ?? 'content'])}>
        {(props.title || props.subtitle) && (
          <header>
            {props.title && <h1 className="text-base font-semibold">{props.title}</h1>}
            {props.subtitle && <p className="text-c-fg2 mt-0.5">{props.subtitle}</p>}
          </header>
        )}
        {renderNode(props.children)}
      </div>
    </div>
  ),
})

const gaps = { sm: 'gap-2', md: 'gap-4', lg: 'gap-6' }

const Stack = defineComponent({
  ...stackSpec,
  component: ({ props, renderNode }) => (
    <div className={cx('flex min-w-0 flex-col', gaps[props.gap ?? 'md'])}>
      {renderNode(props.children)}
    </div>
  ),
})

const aligns = {
  start: 'justify-start',
  center: 'justify-center',
  end: 'justify-end',
  between: 'justify-between',
}

const Row = defineComponent({
  ...rowSpec,
  component: ({ props, renderNode }) => (
    <div
      className={cx('flex min-w-0 flex-wrap items-center gap-2', aligns[props.align ?? 'start'])}
    >
      {renderNode(props.children)}
    </div>
  ),
})

/** "2:1" as grid tracks. Anything that is not numbers shares the space evenly. */
function tracks(shares: string | undefined, count: number): string {
  const parts = (shares ?? '')
    .split(':')
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0)

  const each = parts.length === count ? parts : Array.from({ length: count }, () => 1)
  return each.map((n) => `minmax(0, ${n}fr)`).join(' ')
}

/** The tracks as a custom property, which the grid reads only when the screen is wide enough for columns. */
const columnsStyle = (columns: string): CSSProperties & { '--layout-columns': string } => ({
  '--layout-columns': columns,
})

const Columns = defineComponent({
  ...columnsSpec,
  component: ({ props, renderNode }) => (
    <div
      className="grid grid-cols-1 items-start gap-4 lg:[grid-template-columns:var(--layout-columns)]"
      style={columnsStyle(tracks(props.widths, Math.max(anyList.parse(props.children).length, 1)))}
    >
      {anyList.parse(props.children).map((child, index) => (
        // A layout's columns never reorder: their place is their identity.
        // oxlint-disable-next-line react/no-array-index-key
        <div key={index} className="min-w-0">
          {renderNode(child)}
        </div>
      ))}
    </div>
  ),
})

const Card = defineComponent({
  ...cardSpec,
  component: ({ props, renderNode }) => (
    <section className="border-c-line bg-c-panel min-w-0 rounded-xl border">
      {(props.title || props.action !== undefined) && (
        <header className="flex h-9 items-center gap-2 px-3">
          <h2 className="min-w-0 flex-1 truncate font-medium">{props.title}</h2>
          {props.action !== undefined && renderNode(props.action)}
        </header>
      )}
      <div
        className={cx(
          'flex flex-col gap-2 p-2',
          (props.title || props.action !== undefined) && 'pt-0',
        )}
      >
        {renderNode(props.children)}
      </div>
    </section>
  ),
})

function SectionView({
  title,
  count,
  startOpen,
  children,
}: {
  title: string
  count: number | undefined
  startOpen: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(startOpen)
  const id = useId()

  return (
    <section className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="text-c-fg2 hover:text-c-fg focus-visible:ring-c-accent flex h-7 items-center gap-1.5 rounded px-1 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none"
      >
        {title}
        {count !== undefined && <Count>{count}</Count>}
        <ChevronDown className={cx('size-3 transition-transform', !open && '-rotate-90')} />
      </button>
      {open && (
        <div id={id} className="mt-1 flex flex-col gap-2">
          {children}
        </div>
      )}
    </section>
  )
}

const Section = defineComponent({
  ...sectionSpec,
  component: ({ props, renderNode }) => (
    <SectionView title={props.title} count={props.count} startOpen={props.open !== false}>
      {renderNode(props.children)}
    </SectionView>
  ),
})

const Tab = defineComponent({
  ...tabSpec,
  component: ({ props, renderNode }) => (
    <div className="flex flex-col gap-3">{renderNode(props.children)}</div>
  ),
})

function TabsView({
  tabs,
  renderNode,
}: {
  tabs: readonly unknown[]
  renderNode: ComponentRenderProps['renderNode']
}) {
  const [active, setActive] = useState(0)
  const shown = anyList.parse(tabs).filter(isElementNode)
  const current = shown[Math.min(active, shown.length - 1)]

  return (
    <div className="min-w-0">
      <div
        role="tablist"
        className="border-c-line flex h-9 items-end gap-1 overflow-x-auto border-b"
      >
        {shown.map((tab, index) => {
          const label = z.string().safeParse(tab.props.label).data ?? `Tab ${index + 1}`
          const count = z.number().safeParse(tab.props.count).data

          return (
            <button
              // Tabs never reorder: their place is their identity.
              // oxlint-disable-next-line react/no-array-index-key
              key={index}
              type="button"
              role="tab"
              aria-selected={tab === current}
              onClick={() => setActive(index)}
              className={cx(
                '-mb-px flex h-9 shrink-0 items-center gap-1.5 border-b-2 px-2',
                tab === current
                  ? 'border-c-fg font-medium'
                  : 'border-transparent text-c-fg2 hover:text-c-fg',
              )}
            >
              {label}
              {count !== undefined && <Count>{count > 99 ? '99+' : count}</Count>}
            </button>
          )
        })}
      </div>
      <div role="tabpanel" className="pt-3">
        {current ? renderNode(current) : null}
      </div>
    </div>
  )
}

const Tabs = defineComponent({
  ...tabsSpec,
  component: ({ props, renderNode }) => <TabsView tabs={props.tabs} renderNode={renderNode} />,
})

const Divider = defineComponent({
  ...dividerSpec,
  component: () => <hr className="border-c-line" />,
})

// ── Text and numbers ──────────────────────────────────────────────────────────

const Heading = defineComponent({
  ...headingSpec,
  component: ({ props }) => {
    if (props.level === 1) {
      return <h1 className="text-base font-semibold">{props.text}</h1>
    }

    return props.level === 3 ? (
      <h3 className="text-c-fg2 text-xs font-medium">{props.text}</h3>
    ) : (
      <h2 className="font-medium">{props.text}</h2>
    )
  },
})

const tones = {
  default: '',
  muted: 'text-c-fg2',
  danger: 'text-c-danger',
  success: 'text-green-700 dark:text-green-300',
}

const Text = defineComponent({
  ...textSpec,
  component: ({ props }) => (
    <p className={cx('whitespace-pre-wrap', tones[props.tone ?? 'default'])}>{props.text}</p>
  ),
})

const BadgeView = defineComponent({
  ...badgeSpec,
  component: ({ props }) => <Badge color={props.color}>{props.text}</Badge>,
})

const Empty = defineComponent({
  ...emptySpec,
  component: ({ props }) => <p className="text-c-fg3 px-1 py-4 text-center">{props.text}</p>,
})

function statText(value: number | string | null, format: string | undefined): string {
  if (value === null || value === '') {
    return '—'
  }

  if (format === 'currency') {
    return formatMoney(value) || String(value)
  }

  const number = Number(value)

  if (!Number.isFinite(number)) {
    return String(value)
  }

  return format === 'percent'
    ? `${number.toLocaleString('en-US')}%`
    : number.toLocaleString('en-US')
}

const tileClass = 'border-c-line bg-c-raised block min-w-36 flex-1 rounded-xl border p-3'

/** One number with its label: a tile, and a link when it leads somewhere in the CRM. */
function StatTile({
  label,
  value,
  hint,
  to,
}: {
  label: string
  value: string
  hint?: string | undefined
  to?: string | undefined
}) {
  const body = (
    <>
      <div className="text-c-fg2 truncate text-xs">{label}</div>
      <div className="mt-1.5 truncate text-base font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-c-fg3 mt-0.5 truncate text-xs">{hint}</div>}
    </>
  )

  return to !== undefined && isCrmPath(to) ? (
    <Link
      to={to}
      className={cx(
        tileClass,
        'hover:border-c-line2 focus-visible:ring-c-accent focus-visible:ring-2 focus-visible:outline-none',
      )}
    >
      {body}
    </Link>
  ) : (
    <div className={tileClass}>{body}</div>
  )
}

const Stat = defineComponent({
  ...statSpec,
  component: ({ props }) => (
    <StatTile
      label={props.label}
      value={statText(props.value, props.format)}
      hint={props.hint}
      to={props.to}
    />
  ),
})

// ── Summaries ─────────────────────────────────────────────────────────────────

/** A group as the `summary` tool gives one. A Query that has not answered yet gives none. */
const summaryGroup = z.object({
  value: z.string().nullable().catch(null),
  label: z.string().catch(''),
  color: z.string().nullish().catch(null),
  count: z.number().catch(0),
  sum: z.number().catch(0),
  rows: anyList,
})

type SummaryGroupData = z.output<typeof summaryGroup>

const groupList = listOf(summaryGroup)

const plural = (count: number, one: string) =>
  `${count.toLocaleString('en-US')} ${one}${count === 1 ? '' : 's'}`

const Stats = defineComponent({
  ...statsSpec,
  component: ({ props }) => {
    const sumFirst = props.show === 'sum'
    const sumText = (group: SummaryGroupData) => statText(group.sum, props.format)

    return (
      <div className="flex flex-wrap gap-3" data-layout="stats">
        {groupList.parse(props.groups).map((group) => (
          <StatTile
            key={group.value ?? ''}
            label={group.label}
            value={sumFirst ? sumText(group) : group.count.toLocaleString('en-US')}
            hint={
              sumFirst
                ? plural(group.count, 'record')
                : group.sum === 0
                  ? undefined
                  : sumText(group)
            }
          />
        ))}
      </div>
    )
  },
})

function FunnelRow({
  group,
  object,
  widest,
  bySum,
  format,
  fields,
}: {
  group: SummaryGroupData
  object: string
  /** The largest group's measure: the bar that fills the line. */
  widest: number
  bySum: boolean
  format: string | undefined
  fields: readonly string[]
}) {
  const config = useCrmConfig()
  const [open, setOpen] = useState(false)
  const id = useId()
  const obj = Object.hasOwn(config.objects, object) ? config.objects[object] : undefined
  const rows = recordList.parse(group.rows).filter((row) => textOf(row.id) !== '')
  const measure = bySum ? group.sum : group.count
  // A group with records always shows a sliver, so it is never read as empty.
  const width = widest > 0 ? Math.max(group.count > 0 ? 3 : 0, (measure / widest) * 100) : 0
  const more = group.count - rows.length
  const opens = obj !== undefined && rows.length > 0
  const titleFieldOf = (key: string) => config.objects[key]?.titleField ?? 'id'

  const line = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <span
          className={cx('size-2 shrink-0 rounded-full', dotColor(group.color ?? undefined))}
          aria-hidden="true"
        />
        <span className="truncate">{group.label}</span>
      </span>
      <span className="bg-c-hov h-2 overflow-hidden rounded-full" aria-hidden="true">
        <span
          className={cx('block h-full rounded-full', dotColor(group.color ?? undefined))}
          style={{ width: `${width}%` }}
        />
      </span>
      <span className="flex items-baseline gap-3 tabular-nums">
        {bySum && (
          <span className="text-c-fg2 w-24 text-right">
            {group.count > 0 ? statText(group.sum, format) : ''}
          </span>
        )}
        <span className="w-8 text-right font-medium">{group.count.toLocaleString('en-US')}</span>
      </span>
    </>
  )

  const lineClass =
    'grid w-full grid-cols-[minmax(7rem,13rem)_1fr_auto] items-center gap-3 px-3 py-2 text-left'

  return (
    <li
      className="border-c-line border-b last:border-b-0"
      data-layout="funnel-group"
      data-value={group.value ?? ''}
    >
      {opens ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className={cx(
            lineClass,
            'hover:bg-c-hov focus-visible:ring-c-accent focus-visible:ring-2 focus-visible:outline-none',
          )}
        >
          {line}
        </button>
      ) : (
        <div className={cx(lineClass, group.count === 0 && 'text-c-fg3')}>{line}</div>
      )}
      {opens && open && (
        <ul id={id} className="bg-c-panel border-c-line border-t px-3 py-1">
          {rows.map((row) => (
            <li key={textOf(row.id)}>
              <Link
                to="/$object/$id"
                params={{ object, id: textOf(row.id) }}
                className="focus-visible:ring-c-accent flex items-baseline gap-3 rounded py-1.5 hover:underline focus-visible:ring-2 focus-visible:outline-none"
              >
                <span className="min-w-0 flex-1 truncate">
                  {textOf(row[obj.titleField], 'Untitled')}
                </span>
                {fields
                  .filter((key) => Object.hasOwn(obj.fields, key))
                  .map((key) => (
                    <span key={key} className="text-c-fg2 hidden shrink-0 text-xs sm:block">
                      <FieldValue
                        field={obj.fields[key]}
                        fieldKey={key}
                        record={row}
                        titleFieldOf={titleFieldOf}
                        plain
                      />
                    </span>
                  ))}
              </Link>
            </li>
          ))}
          {more > 0 && (
            <li className="text-c-fg3 py-1.5 text-xs">and {more.toLocaleString('en-US')} more</li>
          )}
        </ul>
      )}
    </li>
  )
}

const Funnel = defineComponent({
  ...funnelSpec,
  component: ({ props }) => {
    const all = groupList.parse(props.groups)
    const shown = props.hideEmpty ? all.filter((group) => group.count > 0) : all
    // Bars of what was added up; of how many there are, when nothing was.
    const bySum = all.some((group) => group.sum !== 0)
    const widest = Math.max(0, ...all.map((group) => (bySum ? group.sum : group.count)))

    if (!all.some((group) => group.count > 0)) {
      return (
        <p className="text-c-fg3 px-1 py-4 text-center">{props.empty ?? 'Nothing here yet.'}</p>
      )
    }

    return (
      <ul className="border-c-line bg-c-raised rounded-xl border" data-layout="funnel">
        {shown.map((group) => (
          <FunnelRow
            key={group.value ?? ''}
            group={group}
            object={props.object}
            widest={widest}
            bySum={bySum}
            format={props.format}
            fields={keyList.parse(props.fields)}
          />
        ))}
      </ul>
    )
  },
})

const stepList = listOf(stepSchema)

/** Records as `Steps` is handed them: one, a list of them (`job.related["deals.project"]`), or nothing yet. */
const storyRecords = anyList.transform((given) =>
  given.flat().flatMap((value) => {
    const read = recordData.safeParse(value)
    return read.success && textOf(read.data.id) !== '' ? [read.data] : []
  }),
)

const Steps = defineComponent({
  ...stepsSpec,
  component: ({ props }) => {
    const steps = stepList.parse(props.steps)
    const state = stepAt(steps, storyRecords.parse(props.records), stopsSchema.parse(props.stops))

    return (
      <div data-layout="steps">
        <ol className="flex gap-1">
          {steps.map((step, index) => {
            const done = state.complete || index < state.at
            const here = !state.complete && index === state.at

            return (
              <li
                // Steps never reorder: their place is their identity.
                // oxlint-disable-next-line react/no-array-index-key
                key={index}
                className="min-w-0 flex-1"
                aria-current={here ? 'step' : undefined}
                data-state={here ? 'here' : done ? 'done' : 'ahead'}
              >
                <div
                  className={cx(
                    'h-1.5 rounded-full',
                    done && 'bg-c-accent',
                    here && (state.stopped === null ? 'bg-c-accent/50' : 'bg-zinc-400'),
                    !done && !here && 'bg-c-hov',
                  )}
                />
                <div
                  className={cx(
                    'mt-1.5 truncate text-xs',
                    here ? 'font-semibold' : done ? 'text-c-fg2' : 'text-c-fg3',
                  )}
                >
                  {step.label}
                </div>
              </li>
            )
          })}
        </ol>
        {state.stopped !== null && <p className="text-c-fg2 mt-2">{state.stopped}</p>}
      </div>
    )
  },
})

// ── Records ───────────────────────────────────────────────────────────────────

function RecordHeaderView({
  record,
  fields,
}: {
  record: RecordData | undefined
  fields: readonly string[]
}) {
  const held = useHeld(record)

  if (!held) {
    return <div className="h-8" aria-hidden="true" />
  }

  return (
    <header className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2" data-layout="header">
      <div className="flex min-w-0 items-center gap-2.5">
        <Avatar name={held.title} size="lg" />
        <h1 className="min-w-0 truncate text-base font-semibold">{held.title}</h1>
      </div>
      {fields.map((key) =>
        held.obj.fields[key] ? (
          <div key={key} className="flex min-w-0 items-center gap-1.5">
            <span className="text-c-fg3 text-xs">{fieldLabel(key, held.obj.fields[key])}</span>
            <FieldValue
              field={held.obj.fields[key]}
              fieldKey={key}
              record={held.record}
              titleFieldOf={held.titleFieldOf}
            />
          </div>
        ) : null,
      )}
    </header>
  )
}

const RecordHeader = defineComponent({
  ...recordHeaderSpec,
  component: ({ props }) => (
    <RecordHeaderView
      record={recordData.safeParse(props.record).data}
      fields={keyList.parse(props.fields)}
    />
  ),
})

function RecordActionsView({ record }: { record: RecordData | undefined }) {
  const held = useHeld(record)
  const reach = useWriteReach()
  const router = useRouter()
  const [dialog, setDialog] = useState<'email' | 'task' | 'note' | null>(null)
  const [logging, setLogging] = useState<LoggableKind | null>(null)
  const alerts = useAlerts()

  // Whoever can't change the record is shown nothing that would.
  if (!held || !reach.record(held.objectKey, held.record)) {
    return null
  }

  const link = { objectKey: held.objectKey, recordId: held.id, title: held.title }
  const email = emailTarget(held.config, held.objectKey, held.record)

  const run = async (action: { id: string; label: string; confirm?: string | undefined }) => {
    if (action.confirm && !window.confirm(action.confirm)) {
      return
    }

    try {
      // Said over the page (src/crm/ui/alerts.tsx): that it is running if it takes a while, then how it ended.
      const result = await alerts.during(
        runActionFn({ data: { objectKey: held.objectKey, id: held.id, actionId: action.id } }),
        { doing: action.label, done: (ran) => ran.message },
      )

      await router.invalidate()

      // What the action made (a conversion's new record): go to it.
      if (result.open !== undefined && isCrmPath(result.open)) {
        await router.navigate({ to: result.open })
      }
    } catch {
      // `during` has said why.
    }
  }

  return (
    <div data-layout="actions">
      <div className="flex flex-wrap items-center gap-1.5">
        {email && (
          <Button onClick={() => setDialog('email')}>
            <Mail className="text-c-fg2 size-3.5" /> Email
          </Button>
        )}
        <Button onClick={() => setLogging('call')}>
          <Phone className="text-c-fg2 size-3.5" /> Log call
        </Button>
        <Button onClick={() => setLogging('meeting')}>
          <CalendarCheck className="text-c-fg2 size-3.5" /> Log meeting
        </Button>
        <Button onClick={() => setDialog('note')}>
          <FileText className="text-c-fg2 size-3.5" /> Note
        </Button>
        <Button onClick={() => setDialog('task')}>
          <CheckSquare className="text-c-fg2 size-3.5" /> Task
        </Button>
        {held.obj.actions.map((action) => (
          <Button key={action.id} onClick={() => run(action)}>
            <Zap className="text-c-fg2 size-3.5" /> {action.label}
          </Button>
        ))}
      </div>
      {email && (
        <ComposeEmailDialog
          open={dialog === 'email'}
          onClose={() => setDialog(null)}
          objectKey={held.objectKey}
          recordId={held.id}
          field={email.field}
          to={email.to}
        />
      )}
      <TaskDialog open={dialog === 'task'} onClose={() => setDialog(null)} link={link} />
      <NoteDialog open={dialog === 'note'} onClose={() => setDialog(null)} link={link} />
      <LogActivityDialog kind={logging} onClose={() => setLogging(null)} link={link} />
    </div>
  )
}

const RecordActions = defineComponent({
  ...recordActionsSpec,
  component: ({ props }) => <RecordActionsView record={recordData.safeParse(props.record).data} />,
})

/** One field with its label, edited in place: the record page's own row. */
function FieldRow({ held, fieldKey, label }: { held: Held; fieldKey: string; label?: string }) {
  const field = held.obj.fields[fieldKey]

  if (!field) {
    return null
  }

  const Icon = fieldTypeIcons[field.type]

  return (
    <div data-guide={`field:${fieldKey}`} className="grid grid-cols-[7.25rem_1fr] items-start">
      <dt className="text-c-fg2 flex h-7 items-center gap-2 px-1.5" title={field.description}>
        <Icon className="text-c-fg3 size-3.5 shrink-0" strokeWidth={2} />
        <span className="truncate">{label ?? fieldLabel(fieldKey, field)}</span>
      </dt>
      <dd className="min-w-0">
        <InlineField
          objectKey={held.objectKey}
          record={held.record}
          fieldKey={fieldKey}
          field={field}
          titleFieldOf={held.titleFieldOf}
          variant="detail"
        />
      </dd>
    </div>
  )
}

function FieldsView({
  record,
  fields,
  columns,
  label,
}: {
  record: RecordData | undefined
  fields: readonly string[]
  columns?: number
  label?: string
}) {
  const held = useHeld(record)

  if (!held) {
    return null
  }

  return (
    <dl className={cx('grid grid-cols-1 gap-x-4', columns === 2 && 'sm:grid-cols-2')}>
      {fields.map((key) => (
        <FieldRow key={key} held={held} fieldKey={key} label={label} />
      ))}
    </dl>
  )
}

const Field = defineComponent({
  ...fieldSpec,
  component: ({ props }) => (
    <FieldsView
      record={recordData.safeParse(props.record).data}
      fields={[props.field]}
      label={props.label}
    />
  ),
})

const Fields = defineComponent({
  ...fieldsSpec,
  component: ({ props }) => (
    <FieldsView
      record={recordData.safeParse(props.record).data}
      fields={keyList.parse(props.fields)}
      columns={props.columns}
    />
  ),
})

function ValueView({ record, fieldKey }: { record: RecordData | undefined; fieldKey: string }) {
  const held = useHeld(record)

  return held ? (
    <FieldValue
      field={held.obj.fields[fieldKey]}
      fieldKey={fieldKey}
      record={held.record}
      titleFieldOf={held.titleFieldOf}
    />
  ) : null
}

const Value = defineComponent({
  ...valueSpec,
  component: ({ props }) => (
    <ValueView record={recordData.safeParse(props.record).data} fieldKey={props.field} />
  ),
})

/** Nothing to hold a chosen value against yet: the Query has not answered. */
const NO_RECORD: RecordData = {}

function StagesView({ record, fieldKey }: { record: RecordData | undefined; fieldKey: string }) {
  const held = useHeld(record)
  const reach = useWriteReach()
  const router = useRouter()
  // The step just chosen is the current one until the page has read the record again.
  const pending = usePending<string>(held?.record ?? NO_RECORD)
  const [saving, setSaving] = useState(false)
  const alerts = useAlerts()
  const field = held?.obj.fields[fieldKey]

  if (!held || field?.type !== 'select') {
    return null
  }

  const options = allowedOptions(field, field.dependsOn ? held.record[field.dependsOn] : undefined)

  const current = pending.chosen ?? textOf(held.record[fieldKey])
  const at = options.findIndex((option) => option.value === current)

  const canMove =
    reach.record(held.objectKey, held.record) && reach.field(held.objectKey, fieldKey, held.record)

  const move = async (value: string) => {
    if (value === current) {
      return
    }

    setSaving(true)
    pending.choose(value)

    try {
      await updateRecordFn({
        data: { objectKey: held.objectKey, id: held.id, values: { [fieldKey]: value } },
      })

      // The chosen step stays until the page holds the record as it now is (usePending).
      await router.invalidate()
    } catch (caught) {
      // Not saved: back to the step it was on, and why is said.
      pending.drop()

      alerts.show({
        tone: 'danger',
        text: `${fieldLabel(fieldKey, field)} was not changed`,
        detail: messageOf(caught, 'That could not be saved.'),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div data-layout="stages" data-guide={`field:${fieldKey}`}>
      <ol className="flex gap-1 overflow-x-auto" aria-label={fieldLabel(fieldKey, field)}>
        {options.map((option, index) => {
          const state = index < at ? 'done' : index === at ? 'current' : 'ahead'

          return (
            <li key={option.value} className="min-w-24 flex-1">
              <button
                type="button"
                disabled={!canMove || saving}
                aria-current={state === 'current' ? 'step' : undefined}
                onClick={() => move(option.value)}
                className={cx(
                  'flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-default',
                  state === 'current' && 'border-c-accent bg-c-accent text-white',
                  state === 'done' && 'border-c-line2 bg-c-raised text-c-fg',
                  state === 'ahead' && 'border-c-line text-c-fg3',
                  canMove && state !== 'current' && 'hover:bg-c-hov hover:text-c-fg',
                )}
              >
                {state === 'done' && <Check className="size-3 shrink-0" strokeWidth={2.5} />}
                <span className="truncate">{option.label}</span>
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

const Stages = defineComponent({
  ...stagesSpec,
  component: ({ props }) => (
    <StagesView record={recordData.safeParse(props.record).data} fieldKey={props.field} />
  ),
})

function RecordsView({
  object,
  rows,
  fields,
  empty,
}: {
  object: string
  rows: readonly unknown[]
  fields: readonly string[] | undefined
  empty: string | undefined
}) {
  const config = useCrmConfig()
  const loading = useIsQueryLoading()
  const obj = Object.hasOwn(config.objects, object) ? config.objects[object] : undefined

  if (!obj) {
    return null
  }

  const held = recordList.parse(rows).filter((row) => textOf(row.id) !== '')

  if (held.length === 0) {
    return (
      <p className="text-c-fg3 px-1 py-4 text-center">
        {loading ? 'Loading…' : (empty ?? `No ${obj.labelPlural.toLowerCase()}.`)}
      </p>
    )
  }

  // The title, then the columns asked for, or the first few fields that fit on a line.
  const columns = (
    (fields ? keyList.parse(fields) : null) ??
    Object.keys(obj.fields)
      .filter((key) => key !== obj.titleField && obj.fields[key]?.type !== 'longtext')
      .slice(0, 3)
  ).filter((key) => Object.hasOwn(obj.fields, key))

  const titleFieldOf = (key: string) => config.objects[key]?.titleField ?? 'id'

  return (
    <div data-layout="records">
      {held.map((row) => {
        const id = textOf(row.id)
        const title = textOf(row[obj.titleField], 'Untitled')

        return (
          <Link
            key={id}
            to="/$object/$id"
            params={{ object, id }}
            className="hover:bg-c-hov flex h-9 items-center gap-4 rounded-lg px-2"
          >
            <span className="flex min-w-0 flex-1 items-center gap-2 font-medium">
              <Avatar name={title} size="sm" />
              <span className="truncate">{title}</span>
            </span>
            {columns.map((key) => (
              <span key={key} className="text-c-fg2 hidden w-36 shrink-0 truncate md:block">
                <FieldValue
                  field={obj.fields[key]}
                  fieldKey={key}
                  record={row}
                  titleFieldOf={titleFieldOf}
                  plain
                />
              </span>
            ))}
          </Link>
        )
      })}
    </div>
  )
}

const Records = defineComponent({
  ...recordsSpec,
  component: ({ props }) => (
    <RecordsView
      object={props.object}
      rows={props.rows}
      fields={props.fields}
      empty={props.empty}
    />
  ),
})

function RecordLinkView({
  record,
  label,
}: {
  record: RecordData | undefined
  label: string | undefined
}) {
  const held = useHeld(record)

  return held ? (
    <Link
      to="/$object/$id"
      params={{ object: held.objectKey, id: held.id }}
      className="text-c-accent hover:underline"
    >
      {label ?? held.title}
    </Link>
  ) : null
}

const RecordLink = defineComponent({
  ...recordLinkSpec,
  component: ({ props }) => (
    <RecordLinkView record={recordData.safeParse(props.record).data} label={props.label} />
  ),
})

const Timeline = defineComponent({
  ...timelineSpec,
  component: ({ props }) => {
    const items = activityList.parse(props.activities)
    return (
      <ActivityList items={props.limit ? items.slice(0, props.limit) : items} empty={props.empty} />
    )
  },
})

/** The small "+" beside a list a record's own things are added to. */
function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button size="sm" variant="ghost" onClick={onClick}>
      <Plus className="size-3.5" /> {label}
    </Button>
  )
}

function TasksView({
  tasks,
  record,
}: {
  tasks: readonly unknown[]
  record: RecordData | undefined
}) {
  const held = useHeld(record)
  const reach = useWriteReach()
  const [adding, setAdding] = useState(false)
  const items = taskList.parse(tasks)
  const open = items.filter((task) => !task.completedAt)
  const done = items.filter((task) => task.completedAt)
  const canAdd = held !== null && reach.record(held.objectKey, held.record)

  return (
    <div data-layout="tasks">
      {items.length === 0 ? (
        <p className="text-c-fg3 px-1 py-3 text-center">Nothing to do.</p>
      ) : (
        [...open, ...done].map((task) => <TaskRow key={task.id} task={task} showRecord={!held} />)
      )}
      {canAdd && (
        <>
          <AddButton label="Add task" onClick={() => setAdding(true)} />
          <TaskDialog
            open={adding}
            onClose={() => setAdding(false)}
            link={{ objectKey: held.objectKey, recordId: held.id, title: held.title }}
          />
        </>
      )}
    </div>
  )
}

const Tasks = defineComponent({
  ...tasksSpec,
  component: ({ props }) => (
    <TasksView tasks={props.tasks} record={recordData.safeParse(props.record).data} />
  ),
})

function NotesView({
  notes,
  record,
}: {
  notes: readonly unknown[]
  record: RecordData | undefined
}) {
  const held = useHeld(record)
  const reach = useWriteReach()
  const [adding, setAdding] = useState(false)
  const [opened, setOpened] = useState<NoteItem>()
  const items = noteList.parse(notes)
  const canAdd = held !== null && reach.record(held.objectKey, held.record)

  return (
    <div data-layout="notes">
      {items.length === 0 ? (
        <p className="text-c-fg3 px-1 py-3 text-center">No notes yet.</p>
      ) : (
        // As many to a row as the column they are in has room for, which is not what the screen has.
        <div className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-2">
          {items.map((note) => (
            <NoteCard key={note.id} note={note} onOpen={() => setOpened(note)} showRecord={!held} />
          ))}
        </div>
      )}
      {canAdd && <AddButton label="Add note" onClick={() => setAdding(true)} />}
      <NoteDialog
        open={adding || opened !== undefined}
        onClose={() => {
          setAdding(false)
          setOpened(undefined)
        }}
        note={opened}
        link={
          held ? { objectKey: held.objectKey, recordId: held.id, title: held.title } : undefined
        }
      />
    </div>
  )
}

const Notes = defineComponent({
  ...notesSpec,
  component: ({ props }) => (
    <NotesView notes={props.notes} record={recordData.safeParse(props.record).data} />
  ),
})

/** The record's folder in the drive, made the first time it is asked for. */
function FolderView({ held }: { held: Held }) {
  const router = useRouter()

  const [files, setFiles] = useState<{ folderId?: string; at: string | null; note?: string }>({
    at: null,
  })

  const { objectKey, id } = held

  useEffect(() => {
    let stale = false
    setFiles({ at: null })

    recordFolderFn({ data: { objectKey, recordId: id } })
      .then((result) => {
        if (stale) {
          return
        }

        if (!result.ok) {
          setFiles({ at: null, note: result.error })
        } else if (result.value) {
          setFiles({ at: null, folderId: result.value.folderId })
        } else {
          setFiles({ at: null, note: "Files aren't set up for this CRM yet." })
        }
      })
      .catch(() => {
        if (!stale) {
          setFiles({ at: null, note: "This record's folder could not be opened. Reload the page." })
        }
      })

    return () => {
      stale = true
    }
  }, [objectKey, id])

  return files.folderId ? (
    <div className="h-96 min-h-0" data-layout="files">
      <FileBrowser
        rootId={files.folderId}
        rootLabel="Files"
        folderId={files.at}
        onNavigate={(at) => setFiles((before) => ({ ...before, at }))}
        record={{ objectKey, recordId: id }}
        onChange={() => void router.invalidate()}
      />
    </div>
  ) : (
    <p className="text-c-fg3 px-1 py-4 text-center">
      {files.note ?? "Opening this record's folder…"}
    </p>
  )
}

function FilesView({ record }: { record: RecordData | undefined }) {
  const held = useHeld(record)

  // Only for objects whose records take files (`files` in crm.config.json).
  return held?.obj.files ? <FolderView held={held} /> : null
}

const Files = defineComponent({
  ...filesSpec,
  component: ({ props }) => <FilesView record={recordData.safeParse(props.record).data} />,
})

function PanelsView({ record }: { record: RecordData | undefined }) {
  const held = useHeld(record)
  const kept = storedRecord.safeParse(record).data

  return held && kept ? (
    <div data-layout="panels" className="-mx-2">
      <RecordPanels objectKey={held.objectKey} record={kept} config={held.config} />
    </div>
  ) : null
}

const Panels = defineComponent({
  ...panelsSpec,
  component: ({ props }) => <PanelsView record={recordData.safeParse(props.record).data} />,
})

// ── Controls ──────────────────────────────────────────────────────────────────

const buttonVariants = { default: 'secondary', primary: 'primary', danger: 'danger' } as const

type ActionProp = z.output<typeof buttonSpec.props>['action']

function ActionButton({
  label,
  action,
  variant,
  confirm,
}: {
  label: string
  action: ActionProp
  variant: keyof typeof buttonVariants
  confirm: string | undefined
}) {
  const trigger = useTriggerAction()
  const [busy, setBusy] = useState(false)

  const run = async () => {
    if (confirm && !window.confirm(confirm)) {
      return
    }

    setBusy(true)

    try {
      await trigger(label, undefined, action)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Button variant={buttonVariants[variant]} disabled={busy || action === undefined} onClick={run}>
      {label}
    </Button>
  )
}

const ButtonView = defineComponent({
  ...buttonSpec,
  component: ({ props }) => (
    <ActionButton
      label={props.label}
      action={props.action}
      variant={props.variant ?? 'default'}
      confirm={props.confirm}
    />
  ),
})

/** A path inside the CRM: "/deals". Never "//host", which a browser reads as another site. */
export const isCrmPath = (to: string): boolean => /^\/(?!\/)/.test(to)

/** A web address a layout may link to. Nothing a browser would run. */
export const isWebAddress = (to: string): boolean => /^(https?:\/\/|mailto:|tel:)/i.test(to)

const LinkView = defineComponent({
  ...linkSpec,
  component: ({ props }) => {
    if (isCrmPath(props.to)) {
      return (
        <Link to={props.to} className="text-c-accent hover:underline">
          {props.label}
        </Link>
      )
    }

    return isWebAddress(props.to) ? (
      <a href={props.to} target="_blank" rel="noreferrer" className="text-c-accent hover:underline">
        {props.label}
      </a>
    ) : (
      <span>{props.label}</span>
    )
  },
})

function NewRecordView({
  object,
  label,
  preset,
}: {
  object: string
  label: string | undefined
  preset: unknown
}) {
  const config = useCrmConfig()
  const reach = useWriteReach()
  const [open, setOpen] = useState(false)
  const obj = Object.hasOwn(config.objects, object) ? config.objects[object] : undefined

  if (!obj || !reach.any || !reach.record(object, undefined)) {
    return null
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus className="size-3.5" /> {label ?? `New ${obj.label.toLowerCase()}`}
      </Button>
      <NewRecordDialog
        open={open}
        onClose={() => setOpen(false)}
        objectKey={object}
        obj={obj}
        preset={recordData.safeParse(preset).data}
      />
    </>
  )
}

const NewRecord = defineComponent({
  ...newRecordSpec,
  component: ({ props }) => (
    <NewRecordView object={props.object} label={props.label} preset={props.preset} />
  ),
})

/** How long typing rests before a `$variable` follows it, so a Query isn't asked on every key. */
const TYPING_REST_MS = 250

function InputView({
  name,
  bound,
  placeholder,
  type,
}: {
  name: string
  bound: unknown
  placeholder: string | undefined
  type: 'text' | 'number' | 'date' | 'search'
}) {
  const field = useStateField(name, bound)
  const held = textOf(z.union([z.string(), z.number()]).safeParse(field.value).data)
  const [typed, setTyped] = useState(held)
  const latest = useRef(field)
  latest.current = field

  // The variable changed somewhere else (a Button's @Set): show what it holds now.
  useEffect(() => setTyped(held), [held])

  useEffect(() => {
    if (typed === held) {
      return undefined
    }

    const timer = setTimeout(() => latest.current.setValue(typed), TYPING_REST_MS)
    return () => clearTimeout(timer)
  }, [typed, held])

  return (
    <input
      type={type}
      name={name}
      aria-label={placeholder ?? name}
      placeholder={placeholder}
      value={typed}
      onChange={(event) => setTyped(event.target.value)}
      className={cx(inputClass, 'max-w-xs')}
    />
  )
}

const Input = defineComponent({
  ...inputSpec,
  component: ({ props }) => (
    <InputView
      name={props.name}
      bound={props.value}
      placeholder={props.placeholder}
      type={props.type ?? 'text'}
    />
  ),
})

/** An option as written, a value or `{value, label}`, as what the dropdown lists. */
const choiceList = listOf(
  z.union([
    z.string().transform((value) => ({ value, label: value })),
    z.object({ value: z.string(), label: z.string() }),
  ]),
)

function ChoiceView({
  name,
  bound,
  options,
}: {
  name: string
  bound: unknown
  options: readonly (string | { value: string; label: string })[]
}) {
  const field = useStateField(name, bound)
  const held = textOf(z.string().safeParse(field.value).data)

  return (
    <select
      name={name}
      aria-label={name}
      value={held}
      onChange={(event) => field.setValue(event.target.value)}
      className={cx(inputClass, 'max-w-xs')}
    >
      {choiceList.parse(options).map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

const Choice = defineComponent({
  ...choiceSpec,
  component: ({ props }) => (
    <ChoiceView name={props.name} bound={props.value} options={props.options} />
  ),
})

/** One renderer for every component of the kit: a spec without one fails to compile. */
export const kit = {
  Page,
  Stack,
  Row,
  Columns,
  Card,
  Section,
  Tabs,
  Tab,
  Divider,
  Heading,
  Text,
  Badge: BadgeView,
  Stat,
  Stats,
  Funnel,
  Empty,
  RecordHeader,
  RecordActions,
  Field,
  Fields,
  Value,
  Stages,
  Steps,
  Records,
  RecordLink,
  Timeline,
  Tasks,
  Notes,
  Files,
  Panels,
  Button: ButtonView,
  Link: LinkView,
  NewRecord,
  Input,
  Choice,
} satisfies Record<KitName, { readonly name: string }>

export const kitComponents = Object.values(kit)
