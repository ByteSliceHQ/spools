import { Link } from '@tanstack/react-router'
import { AlertTriangle, Check, Info, Loader2, X } from 'lucide-react'
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { cx } from './kit'
import { useSpoolUi } from './slots'

/**
 * Alerts: one place the CRM tells whoever is using it what is happening. A
 * save that was refused, an action that finished, something that is taking a
 * while. The shell draws them (src/crm/ui/shell.tsx); the CRM's own parts, a
 * layout's `@Alert` and an app's or a module's own components raise them:
 *
 *   const alerts = useAlerts()
 *   alerts.show({ tone: 'success', text: 'Sent to the crew' })
 *   await alerts.during(sendFn({ data }), { doing: 'Sending', done: () => 'Sent', failed: 'Not sent' })
 *
 * An app hears every one of them with `onAlert` in `defineSpoolUi`
 * (src/crm/ui/slots.tsx), to log them or send them somewhere of its own.
 * See docs/alerts.md.
 */

/** How an alert reads: `working` is something still going on, with a spinner. */
export type AlertTone = 'info' | 'success' | 'warning' | 'danger' | 'working'

export const ALERT_TONES = ['info', 'success', 'warning', 'danger', 'working'] as const

export type Alert = {
  /** What happened, in a few words. */
  readonly text: string
  /** `info` when left out. */
  readonly tone?: AlertTone
  /** A second line: why, or what to do about it. */
  readonly detail?: string
  /** Somewhere in the CRM to go from here: `{ label: "Open the job", to: "/projects/<id>" }`. */
  readonly link?: { readonly label: string; readonly to: string }
  /** Stays until it is dismissed. `danger` and `working` always do. */
  readonly stays?: boolean
}

/** What `during` says while work goes on and when it ends. */
export type During<Result> = {
  /** Shown if the work is still going after a moment: "Saving". */
  readonly doing: string
  /** What to say when it worked, from what the work gave: `() => 'Sent'`. Left out, or giving nothing, nothing is said: what changed on the page is the news. */
  readonly done?: (result: Result) => string | undefined
  /** Shown when it failed, above what the server said. "That did not work." when left out. */
  readonly failed?: string
}

export type Alerts = {
  /** Raises an alert, and gives its id. */
  readonly show: (alert: Alert) => string
  /** Replaces an alert that is up; raises it if it has gone. */
  readonly change: (id: string, alert: Alert) => void
  readonly dismiss: (id: string) => void
  /**
   * Says what is going on while `work` runs, and how it ended. The promise it
   * gives is `work`'s own: it fails when `work` does, after saying so.
   */
  readonly during: <Result>(work: Promise<Result>, says: During<Result>) => Promise<Result>
}

/** Without the shell around it (a test, a page outside the CRM) nothing is drawn, and work still runs. */
const SILENT: Alerts = {
  show: () => '',
  change: () => undefined,
  dismiss: () => undefined,
  during: (work) => work,
}

const AlertsContext = createContext<Alerts>(SILENT)

/** Raises and dismisses alerts. */
export const useAlerts = (): Alerts => useContext(AlertsContext)

/** How long an alert that does not stay is up. */
const SHOWN_FOR_MS = 5000
/** Work shorter than this is not announced: a spinner that flashes says nothing. */
const QUIET_FOR_MS = 400
/** The most alerts up at once: the oldest that would go on its own makes room. */
const MOST = 4

type Raised = { readonly id: string; readonly alert: Alert }

const staying = ({ tone, stays }: Alert) =>
  stays === true || tone === 'danger' || tone === 'working'

/** What a failure said, when it said something. */
const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : undefined)

/** The newest `MOST`, dropping first the ones that would have gone on their own. */
function trimmed(raised: readonly Raised[]): readonly Raised[] {
  if (raised.length <= MOST) {
    return raised
  }

  const passing = raised.find((one) => !staying(one.alert)) ?? raised[0]

  return trimmed(raised.filter((one) => one !== passing))
}

/** Holds the alerts that are up and draws them over a corner of the page. The shell has one. */
export function AlertsProvider({ children }: { children: ReactNode }) {
  const [raised, setRaised] = useState<readonly Raised[]>([])
  const { onAlert } = useSpoolUi()
  const count = useRef(0)
  // The app's listener as it is now, without making new functions for every page that raises alerts.
  const heard = useRef(onAlert)
  heard.current = onAlert

  const alerts = useMemo<Alerts>(() => {
    const dismiss = (id: string) => setRaised((now) => now.filter((one) => one.id !== id))

    const change = (id: string, alert: Alert) => {
      heard.current?.(alert)

      setRaised((now) =>
        trimmed(
          now.some((one) => one.id === id)
            ? now.map((one) => (one.id === id ? { id, alert } : one))
            : [...now, { id, alert }],
        ),
      )
    }

    const show = (alert: Alert) => {
      count.current += 1

      const id = `alert-${count.current}`
      change(id, alert)

      return id
    }

    const during = async <Result,>(work: Promise<Result>, says: During<Result>) => {
      count.current += 1

      const id = `alert-${count.current}`

      const announce = setTimeout(
        () => change(id, { tone: 'working', text: says.doing }),
        QUIET_FOR_MS,
      )

      try {
        const result = await work
        const done = says.done?.(result)

        clearTimeout(announce)

        if (done === undefined || done === '') {
          dismiss(id)
        } else {
          change(id, { tone: 'success', text: done })
        }

        return result
      } catch (cause) {
        clearTimeout(announce)

        const reason = reasonOf(cause)
        const text = says.failed ?? reason ?? 'That did not work.'

        change(
          id,
          reason === undefined || reason === text
            ? { tone: 'danger', text }
            : { tone: 'danger', text, detail: reason },
        )

        throw cause
      }
    }

    return { show, change, dismiss, during }
  }, [])

  return (
    <AlertsContext value={alerts}>
      {children}
      {/*
        In the top right corner, under the top bar: most of what people act on is at the foot of a
        page (a form's buttons, a pinned panel, the last rows of a list, the bar of a selection) and
        down its middle, and an alert that stays must not be over any of it.
      */}
      <section
        aria-label="Alerts"
        data-alerts=""
        className="pointer-events-none fixed top-13 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
      >
        {raised.map(({ id, alert }) => (
          <AlertCard key={id} alert={alert} onDismiss={() => alerts.dismiss(id)} />
        ))}
      </section>
    </AlertsContext>
  )
}

const icons = {
  info: Info,
  success: Check,
  warning: AlertTriangle,
  danger: AlertTriangle,
  working: Loader2,
}

const iconTone = {
  info: 'text-c-fg2',
  success: 'text-green-600 dark:text-green-400',
  warning: 'text-amber-600 dark:text-amber-400',
  danger: 'text-c-danger',
  working: 'text-c-fg2 animate-spin',
}

function AlertCard({ alert, onDismiss }: { alert: Alert; onDismiss: () => void }) {
  const tone = alert.tone ?? 'info'
  const Icon = icons[tone]
  const passes = !staying(alert)
  // The latest way to dismiss it, so a re-render of the page does not restart its time.
  const gone = useRef(onDismiss)
  gone.current = onDismiss

  // Up for a while, counted again when what it says changes (`during` turning "Saving" into "Saved").
  useEffect(() => {
    if (!passes) {
      return undefined
    }

    const timer = setTimeout(() => gone.current(), SHOWN_FOR_MS)

    return () => clearTimeout(timer)
  }, [passes, alert])

  return (
    <div
      // A failure interrupts a screen reader; anything else waits its turn.
      role={tone === 'danger' ? 'alert' : 'status'}
      data-alert={tone}
      className="border-c-line2 bg-c-raised text-c-fg pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-[13px] shadow-lg"
    >
      <Icon className={cx('mt-0.5 size-4 shrink-0', iconTone[tone])} strokeWidth={2} />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{alert.text}</p>
        {alert.detail && <p className="text-c-fg2 mt-0.5 break-words">{alert.detail}</p>}
        {alert.link && (
          <Link
            to={alert.link.to}
            onClick={onDismiss}
            className="text-c-accent mt-1 inline-block font-medium hover:underline"
          >
            {alert.link.label}
          </Link>
        )}
      </div>
      {tone !== 'working' && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="text-c-fg3 hover:bg-c-hov hover:text-c-fg -mr-1 flex size-6 shrink-0 items-center justify-center rounded-md"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  )
}
