import type { ComponentRenderProps } from '@openuidev/react-lang'
import { Link } from '@tanstack/react-router'
import { Component, type ComponentType, createContext, type ReactNode, useContext } from 'react'
import type { z } from 'zod'

import type { CrmRecord } from '../../server/store/objects'
import type { PublicCrmConfig } from '../config'
import { duplicateKeys, panelsFor, type RecordScope, type SlotEntry, shownEntries } from '../slots'

/**
 * Slots: places in the CRM's pages that modules and the app fill from the
 * browser half of the Spool (src/spool.ui.ts), the way auth's browser half is
 * given there. The server half of a module (`defineModule`) never reaches the
 * browser, and this never reaches the server's code.
 *
 *   // a module's ui.tsx
 *   export const approvalsUi = defineModuleUi({ name: 'approvals', sidebar: [...], home: [...], record: [...] })
 *
 *   // src/spool.ui.ts
 *   export const ui = defineSpoolUi({ modules: [approvalsUi] })
 *
 *   // src/routes/__root.tsx, around the document
 *   <SpoolUiProvider ui={ui}>...</SpoolUiProvider>
 *
 * Which entries a person is shown is src/crm/slots.ts. See docs/modules.md.
 */

/** What a panel on a record's page is handed. */
export type RecordPanelProps = {
  readonly objectKey: string
  readonly record: CrmRecord
  readonly config: PublicCrmConfig
}

/** A panel on the record pages of some objects, under the record's details. */
export type RecordPanel = SlotEntry &
  RecordScope<PublicCrmConfig> & {
    /** Its heading. */
    readonly title: string
    readonly Panel: ComponentType<RecordPanelProps>
  }

/** A panel on Home, after the counts. */
export type HomePanel = SlotEntry & {
  readonly title: string
  readonly Panel: ComponentType<{ readonly config: PublicCrmConfig }>
}

/** A link in the sidebar, after the built-in pages: usually to a page of the module's own. */
export type SidebarEntry = SlotEntry & {
  readonly label: string
  /** Where it goes: a path in the CRM, "/approvals". */
  readonly to: string
  readonly icon?: ComponentType<{ className?: string; strokeWidth?: number }>
}

/** What a layout component is handed: its arguments, and how to draw a child it was given. */
export type LayoutComponentProps<Props> = {
  readonly props: Props
  readonly renderNode: ComponentRenderProps['renderNode']
}

/**
 * A component of the app's own for layouts (`ui` in crm.config.json), beside
 * the Spools kit: `CrewThread(job.record)`. `props` are its arguments in the
 * order they are written. See docs/layouts.md#your-own-components.
 */
export type LayoutComponent = {
  readonly name: string
  /** What it is for: a coding agent reads this to decide when to use it. */
  readonly description: string
  readonly props: z.ZodObject
  readonly Component: ComponentType<LayoutComponentProps<z.output<z.ZodObject>>>
}

/** A layout component, with its arguments typed by `props`. */
export function defineLayoutComponent<Schema extends z.ZodObject>(component: {
  readonly name: string
  readonly description: string
  readonly props: Schema
  readonly Component: ComponentType<LayoutComponentProps<z.output<Schema>>>
}): LayoutComponent {
  const { Component: Typed, props: schema } = component

  return {
    name: component.name,
    description: component.description,
    props: schema,
    // The layout's arguments are whatever its author wrote: read through the schema, they are what was asked for.
    Component: ({ props, renderNode }) => {
      const read = schema.safeParse(props)
      return read.success ? <Typed props={read.data} renderNode={renderNode} /> : null
    },
  }
}

/** What one module, or the app, puts in the slots. */
export type SlotFill = {
  readonly record?: readonly RecordPanel[]
  readonly home?: readonly HomePanel[]
  readonly sidebar?: readonly SidebarEntry[]
  /** Components for layouts, beside the kit. */
  readonly components?: readonly LayoutComponent[]
}

/** A module's browser half. `name` is the module's name, as its server half has it. */
export type ModuleUi = SlotFill & { readonly name: string }

/** The browser half of a Spool's modules and the app's own entries. */
export type SpoolUi = {
  readonly record: readonly RecordPanel[]
  readonly home: readonly HomePanel[]
  readonly sidebar: readonly SidebarEntry[]
  readonly components: readonly LayoutComponent[]
}

/** A module's browser half. */
export const defineModuleUi = (ui: ModuleUi): ModuleUi => ui

/**
 * The Spool's browser half: its modules' entries in the order given (as in
 * src/spool.server.ts), then the app's own. Throws when one owner uses a key
 * twice in a slot.
 */
export function defineSpoolUi(ui: SlotFill & { readonly modules?: readonly ModuleUi[] }): SpoolUi {
  const owners = [...(ui.modules ?? []), { ...ui, name: 'app' }]

  const slot = <E extends SlotEntry>(pick: (fill: SlotFill) => readonly E[] | undefined) => {
    const entries = owners.flatMap((owner) =>
      (pick(owner) ?? []).map((entry) => ({ owner: owner.name, entry })),
    )

    const twice = duplicateKeys(entries.map(({ owner, entry }) => ({ owner, key: entry.key })))

    if (twice.length > 0) {
      throw new Error(`src/spool.ui.ts: a slot has the same key twice: ${twice.join(', ')}`)
    }

    return entries.map(({ entry }) => entry)
  }

  const components = owners.flatMap((owner) =>
    (owner.components ?? []).map((component) => ({ owner: owner.name, component })),
  )

  const named = duplicateKeys(
    components.map(({ component }) => ({ owner: 'layouts', key: component.name })),
  )

  if (named.length > 0) {
    throw new Error(
      `src/spool.ui.ts: two layout components have the same name: ${named.join(', ')}`,
    )
  }

  return {
    components: components.map(({ component }) => component),
    record: slot((fill) => fill.record),
    home: slot((fill) => fill.home),
    sidebar: slot((fill) => fill.sidebar),
  }
}

const EMPTY: SpoolUi = { record: [], home: [], sidebar: [], components: [] }

const SpoolUiContext = createContext<SpoolUi>(EMPTY)

/** Gives every page the Spool's slots. Without it, the slots are empty. */
export function SpoolUiProvider({ ui, children }: { ui: SpoolUi; children: ReactNode }) {
  return <SpoolUiContext value={ui}>{children}</SpoolUiContext>
}

/** The Spool's slots. */
export const useSpoolUi = (): SpoolUi => useContext(SpoolUiContext)

/** A panel that fails shows a line, not a broken page. */
class Contained extends Component<{ title: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override render() {
    return this.state.failed ? (
      <p className="text-c-fg3 px-3 py-2 text-xs">{this.props.title} could not be shown.</p>
    ) : (
      this.props.children
    )
  }
}

/** The panels on a record's page, for its object. */
export function RecordPanels({ objectKey, record, config }: RecordPanelProps) {
  const panels = panelsFor(useSpoolUi().record, objectKey, config)

  return panels.map(({ key, title, Panel }) => (
    <section key={key} data-slot={`record:${key}`} className="border-c-line border-t px-3 py-2">
      <h2 className="text-c-fg2 flex h-7 items-center text-xs font-medium">{title}</h2>
      <Contained title={title}>
        <Panel objectKey={objectKey} record={record} config={config} />
      </Contained>
    </section>
  ))
}

/** The panels on Home, without those of objects this person's roles hide, or the Spool hasn't. */
export function HomePanels({
  config,
  hidden,
}: {
  config: PublicCrmConfig
  hidden: readonly string[]
}) {
  const objects = Object.keys(config.objects)

  return shownEntries(useSpoolUi().home, objects, hidden).map(({ key, title, Panel }) => (
    <section key={key} className="mt-8" data-slot={`home:${key}`}>
      <h2 className="text-c-fg2 mb-1 flex h-7 items-center font-medium">{title}</h2>
      <Contained title={title}>
        <Panel config={config} />
      </Contained>
    </section>
  ))
}

/** The sidebar's links to modules' pages, without those of objects this person's roles hide, or the Spool hasn't. */
export function SidebarEntries({
  objects,
  hidden,
  className,
  activeClassName,
}: {
  objects: readonly string[]
  hidden: readonly string[]
  className: string
  activeClassName: string
}) {
  return shownEntries(useSpoolUi().sidebar, objects, hidden).map(
    ({ key, label, to, icon: Icon }) => (
      <Link
        key={key}
        to={to}
        data-guide={`nav:${to.slice(1)}`}
        data-slot={`sidebar:${key}`}
        className={className}
        activeProps={{ className: activeClassName }}
      >
        {Icon ? (
          <Icon className="text-c-fg2 size-3.5 shrink-0" strokeWidth={2} />
        ) : (
          <span className="size-3.5 shrink-0" />
        )}
        <span className="flex-1 truncate">{label}</span>
      </Link>
    ),
  )
}
