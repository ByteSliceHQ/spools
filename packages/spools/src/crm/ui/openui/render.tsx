import {
  type ActionEvent,
  createLibrary,
  defineAction,
  defineComponent,
  defineFunction,
  type OpenUIError,
  Renderer,
} from '@openuidev/react-lang'
import { useRouteContext, useRouter } from '@tanstack/react-router'
import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react'
import { z } from 'zod'

import {
  alertAction,
  dayFunction,
  kitGroups,
  moneyFunction,
  navigateAction,
  refreshAction,
  ROOT,
} from '../../openui/specs'
import { useAlerts } from '../alerts'
import type { LayoutComponent } from '../slots'
import { useSpoolUi } from '../slots'
import { useCrmConfig } from '../use-crm'
import { isCrmPath, isWebAddress, kit, kitComponents, LayoutPageContext } from './components'
import { layoutToolProvider, type RecordPayload, tagged } from './tools'

/**
 * Draws a layout (`ui` in crm.config.json): the OpenUI Lang source, the Spools
 * kit, the app's own components, and the tools that read and change the CRM.
 * Loaded only by pages that have a layout, so a Spool without one never
 * downloads the renderer.
 */

const actions = [
  defineAction(navigateAction),
  defineAction(refreshAction),
  defineAction(alertAction),
]

const functions = [defineFunction(moneyFunction), defineFunction(dayFunction)]

/** The kit with the app's own components after it. One of the app's that takes a kit name is left out. */
function libraryOf(own: readonly LayoutComponent[]) {
  const added = own
    .filter((component) => !Object.hasOwn(kit, component.name))
    .map((component) =>
      defineComponent({
        name: component.name,
        description: component.description,
        props: component.props,
        component: ({ props, renderNode }) => (
          <component.Component props={props} renderNode={renderNode} />
        ),
      }),
    )

  return createLibrary({
    components: [...kitComponents, ...added],
    componentGroups: [
      ...kitGroups,
      ...(added.length > 0
        ? [{ name: "This app's own", components: added.map((one) => one.name) }]
        : []),
    ],
    actions,
    functions,
    root: ROOT,
  })
}

const today = () => new Date().toISOString().slice(0, 10)

/** Where `@Navigate` and `@OpenUrl` go. */
const actionParams = z.object({ to: z.string().optional(), url: z.string().optional() })

/** What `@Alert` says. */
const alertParams = alertAction.params

export type LayoutViewProps = {
  /** The layout's source, in OpenUI Lang. */
  readonly source: string
  /** The record the page is for, with `recordId`: the layout's `$object` and `$id`. */
  readonly objectKey?: string
  readonly recordId?: string
  /**
   * Changes whenever the page's data was read again. Every Query of the layout
   * then runs again, so it never shows what was true before a change.
   */
  readonly refreshKey: unknown
  /** The record page's own data, which the layout's first read of that record is given. */
  readonly held?: RecordPayload
}

/** How long data the page holds stands in for a read of the server. */
const HELD_FOR_MS = 5000

export function LayoutView({
  source,
  objectKey,
  recordId,
  refreshKey,
  held,
}: LayoutViewProps): ReactNode {
  const config = useCrmConfig()
  const router = useRouter()
  const { user, roles } = useRouteContext({ from: '/_crm' })
  const own = useSpoolUi().components
  const alerts = useAlerts()
  const library = useMemo(() => libraryOf(own), [own])
  const [queries, setQueries] = useState<readonly string[]>([])
  const [errors, setErrors] = useState<readonly OpenUIError[]>([])

  // What the page holds is given to the layout once, while it is fresh: the next read asks the server.
  const page = useRef<{ data: RecordPayload | undefined; at: number; given: boolean }>({
    data: undefined,
    at: 0,
    given: true,
  })

  if (page.current.data !== held) {
    page.current = { data: held, at: Date.now(), given: false }
  }

  const tools = useMemo(
    () =>
      layoutToolProvider({
        config,
        me: {
          id: user?.id ?? '',
          name: user?.name ?? '',
          email: user?.email ?? '',
          roles: roles?.held ?? [],
        },
        held: (askedObject, askedId) => {
          const { data, at, given } = page.current
          const fresh = Date.now() - at <= HELD_FOR_MS

          if (given || !data || !fresh || askedObject !== objectKey || askedId !== recordId) {
            return null
          }

          page.current.given = true
          return data
        },
        changed: () => router.invalidate(),
      }),
    [config, user, roles, objectKey, recordId, router],
  )

  const state = useMemo(() => {
    const everywhere = { $me: user?.id ?? '', $today: today() }

    return objectKey !== undefined && recordId !== undefined
      ? { ...everywhere, $object: objectKey, $id: recordId }
      : everywhere
  }, [user?.id, objectKey, recordId])

  const onAction = useCallback(
    (event: ActionEvent) => {
      const { to = '', url = '' } = actionParams.safeParse(event.params).data ?? {}
      // A built-in step's name or one of the kit's own actions: text either way.
      const type = String(event.type)

      const said = type === alertAction.name ? alertParams.safeParse(event.params).data : undefined

      if (said) {
        alerts.show(said.tone ? { text: said.text, tone: said.tone } : { text: said.text })
      } else if (type === navigateAction.name && isCrmPath(to)) {
        void router.navigate({ to })
      } else if (type === refreshAction.name) {
        void router.invalidate()
      } else if (type === 'open_url' && isCrmPath(url)) {
        void router.navigate({ to: url })
      } else if (type === 'open_url' && isWebAddress(url)) {
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    },
    [router, alerts],
  )

  // The page's record in the shape the `record` tool gives it, for the components that draw it.
  const record = useMemo(
    () =>
      held?.record && objectKey !== undefined ? tagged(config, objectKey, held.record) : undefined,
    [config, objectKey, held],
  )

  const pageState = useMemo(() => ({ refreshKey, queries, record }), [refreshKey, queries, record])

  return (
    <LayoutPageContext value={pageState}>
      {errors.length > 0 && <LayoutErrors errors={errors} />}
      <Renderer
        response={source}
        library={library}
        initialState={state}
        toolProvider={tools}
        onAction={onAction}
        onError={setErrors}
        onParseResult={(result) =>
          setQueries((before) => {
            const names = (result?.queryStatements ?? []).map((query) => query.statementId)
            return names.join(' ') === before.join(' ') ? before : names
          })
        }
        queryLoader={<span className="sr-only">Loading</span>}
      />
    </LayoutPageContext>
  )
}

/** What is wrong with a layout, or with a read or change it made, above the page: it still draws what it can. */
function LayoutErrors({ errors }: { errors: readonly OpenUIError[] }) {
  return (
    <div
      role="alert"
      data-layout="errors"
      className="border-c-line text-c-danger border-b bg-red-500/10 px-4 py-2 text-xs"
    >
      {errors.slice(0, 5).map((error, index) => (
        // The same message can come twice; a list of them never reorders.
        // oxlint-disable-next-line react/no-array-index-key
        <p key={index}>
          {error.statementId ? <code className="mr-1">{error.statementId}</code> : null}
          {error.message}
        </p>
      ))}
    </div>
  )
}
