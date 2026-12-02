import { z } from 'zod'

import { ident } from './field-types'

/**
 * Sections of a record page (`objects.<key>.sections` in crm.config.json):
 * an object's fields put into named groups, most of them collapsed, with what
 * each role cares about open (`roles.<role>.record.<objectKey>`). Pure and
 * shared by server and browser: the config's checks (`sectionIssues`), and what
 * the record page and the new-record form draw (`sectionsFor`).
 *
 * Presentation only. A section a role hides is left off that role's pages;
 * the fields in it are still theirs to reach by every other way. What a role
 * may reach is role `access` (docs/roles.md#access).
 */

/** The built-in last section: every field no section names. Collapsed unless a role opens it. */
export const MORE_SECTION = 'more'

export const MORE_LABEL = 'More details'

/** One section of an object's record page. */
export const sectionSchema = z.strictObject({
  /** What a role's `record` entry and a person's toggles know it by. */
  key: ident,
  /** Its heading: "Site", "Installation". */
  label: z.string().trim().min(1).max(60),
  /** The fields in it, in order. */
  fields: z.array(ident).min(1).max(100),
  /** Starts collapsed for someone no role opens it for. Open unless it says. */
  collapsed: z.boolean().default(false),
})

/** How one role sees an object's record page: sections it starts open, and ones it leaves off. */
export const roleRecordSchema = z.strictObject({
  /** These sections start open for the role, and every other one collapsed. */
  open: z.array(ident).max(50).optional(),
  /** These sections are left off the role's record page and new-record form (presentation only). */
  hide: z.array(ident).max(50).optional(),
})

export type SectionConfig = z.output<typeof sectionSchema>
export type RoleRecord = z.output<typeof roleRecordSchema>

/** A section as a page draws it. */
export type Section = {
  readonly key: string
  readonly label: string
  readonly fields: readonly string[]
  /** Whether it starts open for this person. */
  readonly open: boolean
}

type ObjectLike = {
  readonly titleField: string
  readonly fields: Readonly<Record<string, { readonly required?: boolean | undefined }>>
  readonly sections?: readonly SectionConfig[] | undefined
}

type RoleLike = { readonly record?: Readonly<Record<string, RoleRecord>> | undefined }

type ConfigLike = {
  readonly objects: Readonly<Record<string, ObjectLike>>
  readonly roles?: Readonly<Record<string, RoleLike>> | undefined
}

/**
 * An object's sections as the config gives them, then "More details" with
 * every field no section names (not the title field, which is the page's
 * heading and is drawn above the sections). Null for an object without
 * `sections`: its fields are one list, as before.
 */
export function objectSections(obj: ObjectLike): SectionConfig[] | null {
  if (!obj.sections) {
    return null
  }

  const named = new Set(obj.sections.flatMap((section) => section.fields))

  const rest = Object.keys(obj.fields).filter((key) => key !== obj.titleField && !named.has(key))

  return rest.length === 0
    ? [...obj.sections]
    : [...obj.sections, { key: MORE_SECTION, label: MORE_LABEL, fields: rest, collapsed: true }]
}

/**
 * The sections someone holding `held` sees of an object, in order, and
 * whether each starts open, or null for an object without `sections`.
 *
 * - With no role, or none whose `record` names the object: each section as
 *   the config says (`collapsed`; "More details" collapsed).
 * - `open`: the sections any of their roles opens start open, every other
 *   one collapsed. A role that names the object without `open` opens nothing.
 * - `hide`: a section is left off only when every role they hold hides it.
 */
export function sectionsFor(
  config: ConfigLike,
  objectKey: string,
  held: readonly string[],
): Section[] | null {
  const obj = Object.hasOwn(config.objects, objectKey) ? config.objects[objectKey] : undefined
  const sections = obj ? objectSections(obj) : null

  if (!sections) {
    return null
  }

  const roles = Object.keys(config.roles ?? {})
    .filter((key) => held.includes(key))
    .map((key) => config.roles?.[key]?.record?.[objectKey])

  const opening = roles.flatMap((said) => (said?.open ? [said.open] : []))
  const opened = new Set(opening.flat())

  const hidden = (key: string) =>
    roles.length > 0 && roles.every((said) => said?.hide?.includes(key) === true)

  return sections
    .filter((section) => !hidden(section.key))
    .map((section) => ({
      key: section.key,
      label: section.label,
      fields: section.fields,
      open: opening.length > 0 ? opened.has(section.key) : !section.collapsed,
    }))
}

type Issue = { path: (string | number)[]; message: string }

/**
 * What is wrong with the config's sections and roles' `record` entries: a
 * section naming a field the object doesn't have, the title field (the
 * heading), or a field another section names; two sections with one key, or
 * one named "more" (the built-in "More details"); a role naming an object or a
 * section that isn't there.
 */
export function sectionIssues(config: ConfigLike): Issue[] {
  const issues: Issue[] = []

  for (const [objectKey, obj] of Object.entries(config.objects)) {
    const placed = new Map<string, string>()
    const keys = new Set<string>()

    for (const [i, section] of (obj.sections ?? []).entries()) {
      const at = (...path: (string | number)[]) => ['objects', objectKey, 'sections', i, ...path]

      if (section.key === MORE_SECTION) {
        issues.push({
          path: at('key'),
          message: `"${MORE_SECTION}" is the built-in "${MORE_LABEL}" section: give this one another key`,
        })
      } else if (keys.has(section.key)) {
        issues.push({ path: at('key'), message: `two sections are called "${section.key}"` })
      }

      keys.add(section.key)

      for (const [j, field] of section.fields.entries()) {
        if (!Object.hasOwn(obj.fields, field)) {
          issues.push({
            path: at('fields', j),
            message: `unknown field "${field}" on ${objectKey}`,
          })
        } else if (field === obj.titleField) {
          issues.push({
            path: at('fields', j),
            message: `"${field}" is ${objectKey}'s title field: it heads the record page, above every section`,
          })
        } else if (placed.has(field)) {
          issues.push({
            path: at('fields', j),
            message: `"${field}" is in the section "${placed.get(field)}" already: a field is in one section`,
          })
        } else {
          placed.set(field, section.key)
        }
      }
    }
  }

  for (const [roleKey, role] of Object.entries(config.roles ?? {})) {
    for (const [objectKey, said] of Object.entries(role.record ?? {})) {
      const at = (...path: (string | number)[]) => ['roles', roleKey, 'record', objectKey, ...path]
      const obj = Object.hasOwn(config.objects, objectKey) ? config.objects[objectKey] : undefined

      if (!obj) {
        issues.push({ path: at(), message: `unknown object "${objectKey}"` })
        continue
      }

      const known = new Set((objectSections(obj) ?? []).map((section) => section.key))

      for (const which of ['open', 'hide'] as const) {
        for (const [i, key] of (said[which] ?? []).entries()) {
          if (!known.has(key)) {
            issues.push({
              path: at(which, i),
              message: obj.sections
                ? `${objectKey} has no section "${key}"`
                : `${objectKey} has no sections: add "sections" to it first`,
            })
          }
        }
      }
    }
  }

  return issues
}

/**
 * What a new-record form puts first, open, before any section: the title
 * field and every required field, in the object's order. A required field is
 * never collapsed or left off by a role in a form, so a record can always be
 * made; on the record page it stays in its section.
 */
export function requiredFirst(obj: {
  readonly titleField: string
  readonly fields: Readonly<Record<string, { readonly required?: boolean | undefined }>>
}): string[] {
  return Object.entries(obj.fields)
    .filter(([key, field]) => key === obj.titleField || field.required === true)
    .map(([key]) => key)
}
