import { z } from 'zod'

import { ident } from './field-types'

/**
 * Layouts (`ui` in crm.config.json): pages and record pages a Spool lays out
 * itself, written in OpenUI Lang and drawn with the Spools kit
 * (src/crm/openui/specs.ts). The CRM's own pages stay as they are; a layout is
 * an addition, and a record page that has one still offers the classic page.
 *
 *   "ui": {
 *     "pages":   { "today": { "label": "Today", "layout": ["root = Page([...])", "..."] } },
 *     "records": { "deals": { "layout": ["root = Page([...])", "..."] } }
 *   }
 *
 * Pure, and shared by server and browser: the config's checks
 * (`layoutIssues`), which pages someone's sidebar lists (`pagesFor`) and which
 * layout a record page draws (`recordLayoutFor`).
 *
 * Presentation only. A layout reads and changes records through the same
 * server functions the CRM's own pages use, so role access, record scopes and
 * record rules apply to it as they do everywhere (docs/layouts.md#security).
 */

/** The longest layout a config may hold: a page, not a program. */
export const MAX_LAYOUT_CHARS = 40_000

/**
 * A layout's source: OpenUI Lang, as one string or as its lines. Lines keep a
 * JSON config readable (one statement a line).
 */
const sourceSchema = z.union([
  z.string().min(1).max(MAX_LAYOUT_CHARS),
  z.array(z.string().max(4000)).min(1).max(1000),
])

/** A page of the Spool's own, at `/pages/<key>`. */
export const layoutPageSchema = z.strictObject({
  /** What the sidebar and the page's heading call it. */
  label: z.string().trim().min(1).max(40),
  /** An icon name, as an object's `icon` (src/crm/ui/icons.tsx). */
  icon: z.string().trim().min(1).max(40).optional(),
  /** `false` leaves it out of the sidebar: reached by link only. */
  nav: z.boolean().default(true),
  /**
   * The roles whose sidebar lists it. Without it, everyone's. Presentation
   * only: the page opens for anyone with the link, and shows what they may read.
   */
  roles: z.array(ident).max(20).optional(),
  layout: sourceSchema,
})

/** An object's record page, laid out by the Spool. */
export const recordLayoutSchema = z.strictObject({
  /**
   * The roles who get this layout. Without it, everyone. Someone it is not for
   * gets the classic record page.
   */
  roles: z.array(ident).max(20).optional(),
  layout: sourceSchema,
})

export const layoutsSchema = z.strictObject({
  /** Pages of the Spool's own, by key: `/pages/<key>`. */
  pages: z.record(ident, layoutPageSchema).optional(),
  /** Record pages by object key. */
  records: z.record(ident, recordLayoutSchema).optional(),
})

export type LayoutsConfig = z.output<typeof layoutsSchema>
export type LayoutPage = z.output<typeof layoutPageSchema>
export type RecordLayout = z.output<typeof recordLayoutSchema>

/** A layout's source as one text. */
export const layoutText = (source: string | readonly string[]): string => [source].flat().join('\n')

/** As much of a config as layouts are checked against: its objects and roles by key, and `ui`. */
type ConfigLike = {
  readonly objects: object
  readonly roles?: object | undefined
  readonly ui?: LayoutsConfig | undefined
}

export type LayoutIssue = { path: (string | number)[]; message: string }

/** Every statement starts a line with `name = `; a layout must define `root`. */
const definesRoot = (text: string) => /^\s*root\s*=/m.test(text)

/**
 * What is wrong with `ui` that the schema can't say: a record layout for an
 * object the Spool hasn't, a role nobody defined, a layout with no `root`, one
 * that is too long as lines. Whether a layout's components exist and are given
 * what they need is `checkLayout` (src/crm/openui/check.ts), which `spools gen`
 * and `spools ui check` run: it needs the kit, and this file must not.
 */
export function layoutIssues(cfg: ConfigLike): LayoutIssue[] {
  const issues: LayoutIssue[] = []
  const roles = new Set(Object.keys(cfg.roles ?? {}))

  const checkRoles = (path: (string | number)[], named: readonly string[] | undefined) => {
    for (const [index, role] of (named ?? []).entries()) {
      if (!roles.has(role)) {
        issues.push({
          path: [...path, 'roles', index],
          message: `"${role}" is not a role in this config`,
        })
      }
    }
  }

  const checkSource = (path: (string | number)[], source: string | readonly string[]) => {
    const text = layoutText(source)

    if (text.length > MAX_LAYOUT_CHARS) {
      issues.push({
        path: [...path, 'layout'],
        message: `a layout is at most ${MAX_LAYOUT_CHARS.toLocaleString('en')} characters`,
      })
    }

    if (!definesRoot(text)) {
      issues.push({
        path: [...path, 'layout'],
        message: 'a layout defines `root`: start with `root = Page([...])`',
      })
    }
  }

  for (const [key, page] of Object.entries(cfg.ui?.pages ?? {})) {
    checkRoles(['ui', 'pages', key], page.roles)
    checkSource(['ui', 'pages', key], page.layout)
  }

  for (const [key, record] of Object.entries(cfg.ui?.records ?? {})) {
    if (!Object.hasOwn(cfg.objects, key)) {
      issues.push({
        path: ['ui', 'records', key],
        message: `"${key}" is not an object in this config`,
      })
    }

    checkRoles(['ui', 'records', key], record.roles)
    checkSource(['ui', 'records', key], record.layout)
  }

  return issues
}

/** Whether something for `roles` is for someone who holds `held`. No `roles` means everyone. */
const forRoles = (roles: readonly string[] | undefined, held: readonly string[]): boolean =>
  roles === undefined || roles.some((role) => held.includes(role))

/** The pages someone's sidebar lists, in the config's order. */
export function pagesFor(
  cfg: Pick<ConfigLike, 'ui'>,
  held: readonly string[],
): { key: string; label: string; icon: string | undefined }[] {
  return Object.entries(cfg.ui?.pages ?? {})
    .filter(([, page]) => page.nav && forRoles(page.roles, held))
    .map(([key, page]) => ({ key, label: page.label, icon: page.icon }))
}

/** The layout this person's record pages of `objectKey` draw, or null for the classic page. */
export function recordLayoutFor(
  cfg: Pick<ConfigLike, 'ui'>,
  objectKey: string,
  held: readonly string[],
): string | null {
  const record = cfg.ui?.records?.[objectKey]
  return record && forRoles(record.roles, held) ? layoutText(record.layout) : null
}

/** A page's layout, or null when the Spool has no such page. */
export function pageLayout(cfg: Pick<ConfigLike, 'ui'>, key: string): string | null {
  const page = cfg.ui?.pages?.[key]
  return page ? layoutText(page.layout) : null
}
