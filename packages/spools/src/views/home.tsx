import { getRouteApi, Link, useNavigate, useRouteContext } from '@tanstack/react-router'
import { ArrowUp, Home as HomeIcon, Plus } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import { type Condition, ME } from '../crm/filters'
import { OPEN_PIPELINE_LIMIT, ownerFields, winRate } from '../crm/home'
import { fieldLabel } from '../crm/naming'
import { hiddenObjects, roleHome } from '../crm/roles'
import { iconNamed, ObjectIcon } from '../crm/ui/icons'
import { Button, Count, cx, dotColor, IconButton, RelativeTime } from '../crm/ui/kit'
import { NewRecordDialog } from '../crm/ui/new-record-dialog'
import { objectIndex, TopBar } from '../crm/ui/shell'
import { HomePanels } from '../crm/ui/slots'
import { useCrmConfig } from '../crm/ui/use-crm'
import { TaskDialog, TaskRow } from '../crm/ui/workspace'
import { useWriteReach } from '../crm/ui/write-reach'
import type { dashboardFn } from '../server/crm.functions'

const route = getRouteApi('/_crm/')

type PipelineSummary = NonNullable<Awaited<ReturnType<typeof dashboardFn>>['pipeline']>

/** One figure with what it counts above it and, when there is more to say, a line below. */
function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="border-c-line rounded-xl border p-3">
      <div className="text-c-fg2 truncate">{label}</div>
      <div className="mt-2 text-lg font-semibold tabular-nums">{value}</div>
      {note && <div className="text-c-fg3 mt-0.5 text-xs">{note}</div>}
    </div>
  )
}

/** The signed-in person's open records by stage, and how often they win (`home.pipeline`). */
function Pipeline({ summary }: { summary: PipelineSummary }) {
  const config = useCrmConfig()
  const pipeline = config.home?.pipeline
  const obj = pipeline ? config.objects[pipeline.object] : undefined

  if (!pipeline || !obj) {
    return null
  }

  const plural = obj.labelPlural.toLowerCase()
  const valueDef = pipeline.value ? obj.fields[pipeline.value] : undefined

  const money = (n: number) =>
    new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: valueDef?.type === 'currency' ? valueDef.currency : 'USD',
      maximumFractionDigits: 0,
    }).format(n)

  // A filtered list reads best as a table: a board would show one column of it.
  const table = obj.views.find((v) => v.type === 'table')?.id

  // The fields that make a record this person's: their roles' share of the pipeline's owner fields.
  const owners = summary.owners

  // The person's own records: named by any of the owner fields. One group of conditions for each.
  const listOf = (stage: Condition) => ({
    view: table,
    f:
      summary.whose === 'mine'
        ? owners.map((field): Condition[] => [stage, { field, op: 'in', value: [ME] }])
        : [[stage]],
  })

  const rate = winRate(summary.won, summary.lost)
  const period = summary.days === null ? '' : ` in the last ${summary.days} days`

  return (
    <section className="mt-8" data-guide="home-pipeline">
      <header className="mb-1 flex h-7 items-center gap-1.5">
        <h2 className="text-c-fg2 font-medium">
          {summary.whose === 'mine' ? 'Your pipeline' : 'Team pipeline'}
        </h2>
        <Link
          to="/$object"
          params={{ object: pipeline.object }}
          search={listOf({
            field: pipeline.stage,
            op: 'notIn',
            value: [...pipeline.won, ...pipeline.lost],
          })}
          className="text-c-fg2 hover:text-c-fg ml-auto text-xs"
        >
          View all
        </Link>
      </header>
      {summary.whose === 'everyone' && (
        <p className="text-c-fg3 mb-2 text-xs">
          No {plural} name you as{' '}
          {owners.map((field) => fieldLabel(field, obj.fields[field]).toLowerCase()).join(' or ')},
          so this is the whole team.
        </p>
      )}
      <div
        className={cx(
          'grid grid-cols-1 gap-2',
          pipeline.value ? 'sm:grid-cols-3' : 'sm:grid-cols-2',
        )}
      >
        <Figure label={`Open ${plural}`} value={summary.count.toLocaleString()} />
        {pipeline.value && (
          <Figure
            label="Open value"
            value={money(summary.total)}
            note={summary.weighted === null ? undefined : `${money(summary.weighted)} weighted`}
          />
        )}
        <Figure
          label="Win rate"
          value={rate === null ? '\u2013' : `${rate}%`}
          note={
            rate === null
              ? `None closed${period}`
              : `${summary.won.toLocaleString()} won, ${summary.lost.toLocaleString()} lost${period}`
          }
        />
      </div>
      <div className="border-c-line mt-2 overflow-hidden rounded-xl border">
        {summary.stages.length === 0 && (
          <p className="text-c-fg3 px-3 py-5 text-center">No open {plural}.</p>
        )}
        {summary.stages.map((s) => (
          <Link
            key={s.value}
            to="/$object"
            params={{ object: pipeline.object }}
            search={listOf(
              s.value === ''
                ? { field: pipeline.stage, op: 'empty' }
                : { field: pipeline.stage, op: 'in', value: [s.value] },
            )}
            className="hover:bg-c-hov flex h-9 items-center gap-2 px-3"
          >
            <span className={cx('size-2.5 shrink-0 rounded-full', dotColor(s.color))} />
            <span className="min-w-0 flex-1 truncate">{s.label}</span>
            {pipeline.value && <span className="text-c-fg2 tabular-nums">{money(s.total)}</span>}
            <span className="w-8 text-right font-medium tabular-nums">
              {s.count.toLocaleString()}
            </span>
          </Link>
        ))}
      </div>
      {summary.truncated && (
        <p className="text-c-fg3 mt-1.5 text-xs">
          These figures cover the first {OPEN_PIPELINE_LIMIT.toLocaleString()} open {plural}.
        </p>
      )}
    </section>
  )
}

export function Home(): ReactNode {
  const { counts, activities, tasks, pipeline } = route.useLoaderData()
  const config = useCrmConfig()
  const navigate = useNavigate()
  const { user, roles, access } = useRouteContext({ from: '/_crm' })
  const [prompt, setPrompt] = useState('')
  const [addingTask, setAddingTask] = useState(false)
  const [creating, setCreating] = useState(false)
  const canAdd = useWriteReach().any
  // `home.create`: the record people most often come here to add.
  const createKey = config.home?.create
  const createObj = createKey ? config.objects[createKey] : undefined
  // What this person's roles make of Home: whether the New button is theirs, and which owner field they fill.
  const mine = roleHome(config, roles?.held ?? [])
  // The tiles follow the sidebar: what this person's roles leave out of one is left out of the other.
  const hidden = [...hiddenObjects(config, roles?.held ?? []), ...(access?.hidden ?? [])]
  const shown = Object.entries(config.objects).filter(([key]) => !hidden.includes(key))
  const selling = config.home?.pipeline

  // Someone adding to the pipeline from their own Home is adding their own record.
  const preset =
    user && selling && selling.object === createKey
      ? { [mine.pipeline?.owners[0] ?? ownerFields(selling.owner)[0] ?? '']: user.id }
      : undefined

  const links = config.home?.links ?? []
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'

  const ask = () => {
    if (prompt.trim()) {
      void navigate({ to: '/assistant', search: { ask: prompt.trim() } })
    }
  }

  return (
    <>
      <TopBar icon={<HomeIcon className="text-c-fg2 size-3.5" />} title="Home" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[580px] px-4 py-10">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <h1 className="text-lg font-semibold">
              {greeting}
              {user ? `, ${user.name.split(' ')[0]}` : ''}.
            </h1>
            {createObj && canAdd && mine.create && (
              <Button variant="primary" data-guide="home-new" onClick={() => setCreating(true)}>
                <Plus className="size-3.5" /> New {createObj.label}
              </Button>
            )}
          </div>

          {links.length > 0 && (
            <nav aria-label="Go to" data-guide="home-links" className="mt-4 flex flex-wrap gap-1.5">
              {links.map((link) => {
                const Icon = iconNamed(link.icon)

                return (
                  <Link
                    key={link.to}
                    to={link.to}
                    className="border-c-line2 bg-c-raised text-c-fg hover:bg-c-hov inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium whitespace-nowrap"
                  >
                    <Icon className="text-c-fg2 size-3.5" strokeWidth={2} />
                    {link.label}
                  </Link>
                )
              })}
            </nav>
          )}

          <form
            data-guide="home-ask"
            className="border-c-line2 bg-c-raised focus-within:border-c-accent mt-5 rounded-xl border"
            onSubmit={(e) => {
              e.preventDefault()
              ask()
            }}
          >
            <label htmlFor="ask" className="sr-only">
              Ask the assistant
            </label>
            <textarea
              id="ask"
              value={prompt}
              onChange={(e) => setPrompt(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  ask()
                }
              }}
              rows={2}
              placeholder="Ask about your pipeline, or tell the assistant what to update…"
              className="placeholder:text-c-fg3 block w-full resize-none bg-transparent px-3 pt-3 outline-none"
            />
            <div className="flex justify-end p-2">
              <button
                type="submit"
                aria-label="Ask"
                disabled={!prompt.trim()}
                className="bg-c-accent flex size-7 items-center justify-center rounded-lg text-white disabled:opacity-40"
              >
                <ArrowUp className="size-3.5" strokeWidth={2.5} />
              </button>
            </div>
          </form>

          {pipeline && <Pipeline summary={pipeline} />}

          {config.home?.counts !== false && (
            <div data-guide="home-counts" className="mt-8 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {shown.map(([key, obj]) => (
                <Link
                  key={key}
                  to="/$object"
                  params={{ object: key }}
                  className="border-c-line hover:bg-c-hov rounded-xl border p-3"
                >
                  <div className="text-c-fg2 flex items-center gap-2">
                    <ObjectIcon icon={obj.icon} index={objectIndex(config, key)} size="sm" />
                    <span className="truncate">{obj.labelPlural}</span>
                  </div>
                  <div className="mt-2 text-lg font-semibold tabular-nums">
                    {(counts[key] ?? 0).toLocaleString()}
                  </div>
                </Link>
              ))}
            </div>
          )}

          <HomePanels config={config} hidden={hidden} />

          <section className="mt-8" data-guide="home-tasks">
            <header className="mb-1 flex h-7 items-center gap-1.5">
              <h2 className="text-c-fg2 font-medium">Tasks</h2>
              <Count>{tasks.length}</Count>
              <Link to="/tasks" className="text-c-fg2 hover:text-c-fg ml-auto text-xs">
                View all
              </Link>
              {canAdd && (
                <IconButton label="New task" className="size-6" onClick={() => setAddingTask(true)}>
                  <Plus className="size-3.5" />
                </IconButton>
              )}
            </header>
            {tasks.length === 0 ? (
              <p className="border-c-line text-c-fg3 rounded-xl border px-3 py-5 text-center">
                Nothing assigned to you.
              </p>
            ) : (
              <div className="border-c-line overflow-hidden rounded-xl border [&>*:last-child]:border-b-0">
                {tasks.map((t) => (
                  <TaskRow key={t.id} task={t} />
                ))}
              </div>
            )}
          </section>

          <section className="mt-8" data-guide="home-activity">
            <h2 className="text-c-fg2 mb-1 flex h-7 items-center font-medium">Recent activity</h2>
            <div className="border-c-line overflow-hidden rounded-xl border">
              {activities.length === 0 && (
                <p className="text-c-fg3 px-3 py-5 text-center">Nothing yet.</p>
              )}
              {activities.map((a) => (
                <Link
                  key={a.id}
                  to="/$object/$id"
                  params={{ object: a.objectKey, id: a.recordId }}
                  className="hover:bg-c-hov flex h-9 items-center gap-2 px-3"
                >
                  <ObjectIcon
                    icon={config.objects[a.objectKey]?.icon}
                    index={objectIndex(config, a.objectKey)}
                    size="sm"
                  />
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium">{a.actor ?? 'System'}</span>{' '}
                    <span className="text-c-fg2">{a.summary}</span>
                  </span>
                  <RelativeTime className="text-c-fg3 shrink-0 text-xs" value={a.createdAt} />
                </Link>
              ))}
            </div>
          </section>
        </div>
      </div>
      <TaskDialog open={addingTask} onClose={() => setAddingTask(false)} />
      {createKey && createObj && (
        <NewRecordDialog
          open={creating && canAdd}
          onClose={() => setCreating(false)}
          objectKey={createKey}
          obj={createObj}
          preset={preset}
          onCreated={(id) => navigate({ to: '/$object/$id', params: { object: createKey, id } })}
        />
      )}
    </>
  )
}
