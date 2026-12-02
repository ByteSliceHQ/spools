import { useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'

import { changedSinceFn } from '../../server/crm.functions'
import { useCrmConfig } from './use-crm'

/**
 * Live updates (`live` in crm.config.json): a list, board or record page asks
 * every so often whether what it shows has changed (`changedSince`,
 * src/server/signals.ts), and reloads itself only when it has. One small
 * request per interval, whatever the page shows.
 *
 * - It asks only while the page is visible, and at once when it is shown again.
 * - It asks less often while nothing changes (up to four times the interval),
 *   and again at the interval once something does.
 * - It never reloads under someone's hands: while a field has the focus, a
 *   dialog is open or anything on the page says `data-live-hold`, a change
 *   waits for the next ask.
 *
 * Without `live` in the config it does nothing.
 */

/** Whether someone is in the middle of something a reload would undo. */
function busy(): boolean {
  const active = document.activeElement

  if (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement ||
    (active instanceof HTMLElement && active.isContentEditable)
  ) {
    return true
  }

  return document.querySelector('[role="dialog"], [data-live-hold]') !== null
}

/** Asks whether these keys (an object's, a record's: "deals", "deals:<id>") changed, and reloads the page when they did. */
export function useLiveRefresh(keys: readonly string[]): void {
  const seconds = useCrmConfig().live?.seconds
  const router = useRouter()
  const joined = keys.join(' ')

  useEffect(() => {
    if (!seconds || joined === '') {
      return undefined
    }

    const asked = joined.split(' ')
    const every = seconds * 1000
    let token: string | undefined
    let wait = every
    let waiting = false
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const later = () => {
      clearTimeout(timer)

      if (!stopped && document.visibilityState === 'visible') {
        timer = setTimeout(() => void ask(), wait)
      }
    }

    const ask = async () => {
      try {
        const answer = await changedSinceFn({ data: { keys: asked, token } })
        const first = token === undefined
        token = answer.token

        if (answer.changed.length > 0 || waiting) {
          wait = every

          if (busy()) {
            waiting = true
          } else {
            waiting = false
            await router.invalidate()
          }
        } else if (!first) {
          wait = Math.min(Math.round(wait * 1.5), every * 4)
        }
      } catch {
        // Offline, or signed out: ask again later, and less often.
        wait = Math.min(wait * 2, every * 8)
      }

      later()
    }

    const shown = () => {
      if (document.visibilityState === 'visible') {
        wait = every
        void ask()
      } else {
        clearTimeout(timer)
      }
    }

    document.addEventListener('visibilitychange', shown)
    // The first ask says where the page stands; the next say whether it moved.
    void ask()

    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [seconds, joined, router])
}
