import { useRouteContext } from '@tanstack/react-router'
import { ChevronDown } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { z } from 'zod'

import type { PublicCrmConfig } from '../config'
import { type Section, sectionsFor } from '../sections'

/**
 * Record page sections in the browser (src/crm/sections.ts): what this
 * person's roles open and leave off, and their own toggles, remembered per
 * object and section in this browser (they survive navigation and a reload,
 * and never bring back a section a role leaves off).
 */

/** The sections this person sees of an object, or null for an object without `sections`. */
export function useSections(objectKey: string): Section[] | null {
  // Read loosely: a form drawn outside the CRM's pages has no sections, and is one list.
  const context = crmContext.safeParse(useRouteContext({ strict: false })).data
  return context?.config ? sectionsFor(context.config, objectKey, context.roles?.held ?? []) : null
}

/** What the sections need of the CRM's route context: its config, and the roles this person holds. */
const crmContext = z.object({
  config: z.custom<PublicCrmConfig>((value) => value !== null && value !== undefined).optional(),
  roles: z.object({ held: z.array(z.string()) }).optional(),
})

const storeKey = (objectKey: string) => `spools:sections:${objectKey}`

/** What this browser remembers of an object's sections: open or not, by key. */
function remembered(objectKey: string): Record<string, boolean> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(storeKey(objectKey)) ?? '{}')
    return rememberedShape.parse(raw)
  } catch {
    return {}
  }
}

/** What is kept: open or not, by section key. Anything else is nothing remembered. */
const rememberedShape = z.record(z.string(), z.boolean()).catch({})

function remember(objectKey: string, sectionKey: string, open: boolean) {
  try {
    window.localStorage.setItem(
      storeKey(objectKey),
      JSON.stringify({ ...remembered(objectKey), [sectionKey]: open }),
    )
  } catch {
    // Storage refused (a private window): the toggle holds until the page is left.
  }
}

/**
 * Which of an object's sections are open: the roles' defaults first (so the
 * server's render and the first one match), then what this browser remembers,
 * once mounted. A toggle is remembered.
 */
export function useOpenSections(objectKey: string, sections: readonly Section[] | null) {
  const defaults: Record<string, boolean> = Object.fromEntries(
    (sections ?? []).map((s) => [s.key, s.open]),
  )

  const [open, setOpen] = useState<Record<string, boolean>>(defaults)
  // The defaults as text, so the effect runs again only when they change (another object, other roles).
  const said = JSON.stringify(defaults)

  useEffect(() => {
    setOpen({ ...rememberedShape.parse(JSON.parse(said)), ...remembered(objectKey) })
  }, [objectKey, said])

  const toggle = (key: string) =>
    setOpen((now) => {
      const next = !(now[key] ?? defaults[key] ?? false)
      remember(objectKey, key, next)
      return { ...now, [key]: next }
    })

  return { isOpen: (key: string) => open[key] ?? defaults[key] ?? false, toggle }
}

/**
 * One section: a header button (`aria-expanded`) and its body. A collapsed
 * body is kept in the page, hidden, when `keepClosed` (a form's inputs must
 * still be sent), and left out otherwise.
 */
export function SectionBlock({
  objectKey,
  section,
  open,
  onToggle,
  keepClosed = false,
  children,
}: {
  objectKey: string
  section: Pick<Section, 'key' | 'label'>
  open: boolean
  onToggle: () => void
  keepClosed?: boolean
  children: ReactNode
}) {
  const id = `section-${objectKey}-${section.key}`

  return (
    <div data-section={section.key}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className="text-c-fg2 hover:text-c-fg focus-visible:ring-c-accent flex h-7 w-full items-center gap-1 rounded px-1.5 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none"
      >
        {section.label}
        <ChevronDown className={`size-3 transition-transform ${open ? '' : '-rotate-90'}`} />
      </button>
      {(open || keepClosed) && (
        <div id={id} hidden={!open}>
          {children}
        </div>
      )}
    </div>
  )
}
