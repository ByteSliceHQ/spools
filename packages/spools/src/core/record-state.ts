import { z } from 'zod'

import type { PublicSpoolConfig } from './config'
import { idsKey } from './links'
import { linksChange } from './links-form'
import { fieldLabel } from './naming'
import { allowedOptions, reconcileDependents } from './options'
import { fieldEditable, type RuleRow } from './rules'

/**
 * What a form for a record holds, with no markup: its values, which fields a
 * person may change, the options a select offers while another field holds
 * what it holds, what is missing, and what a save sends. Pure, and made of the
 * rules the Spool's own form and the server use (src/core/rules.ts,
 * src/core/options.ts, src/core/links-form.ts), so a form of your own offers and
 * sends what theirs does. `useRecordForm` (src/react.ts) holds it as state.
 */

/** An object of the config, as `session.get` gives it. */
export type FormObject = PublicSpoolConfig['objects'][string]

/**
 * A field's value in a form, by the field's key: text, a number, a tick, the id
 * of a related record (a relation), the ids of several (relations), or null
 * for nothing.
 */
export type FormValue = string | number | boolean | null | readonly string[]

export type FormValues = Readonly<Record<string, FormValue>>

/** What a save sends, as `records.create` and `records.update` take it. */
export type SentValue = string | number | boolean | null | { add: string[]; remove: string[] }

export type SentValues = Record<string, SentValue>

const isIds = (value: FormValue | undefined): value is readonly string[] => Array.isArray(value)

const blank = (value: FormValue | undefined): boolean =>
  value === null || value === undefined || value === '' || (isIds(value) && value.length === 0)

const scalarValue = z.union([z.string(), z.number(), z.boolean()])
const idList = z.array(z.string())
const relatedList = z.array(z.object({ id: z.string() }))

const scalar = (held: RuleRow[string]): FormValue => {
  const read = scalarValue.safeParse(held)
  return read.success ? read.data : null
}

/** The ids of the related records a record brought back for a relations field. */
const idsHeld = (record: RuleRow | undefined, key: string): string[] => {
  const ids = idList.safeParse(record?.[idsKey(key)])

  if (ids.success) {
    return ids.data
  }

  const related = relatedList.safeParse(record?.[key])
  return related.success ? related.data.map((one) => one.id) : []
}

/**
 * The values a form starts with: the record's own, or for a new record each
 * field's default. `preset` is laid over them (the company a contact is being
 * added from).
 */
export function startValues(
  obj: FormObject,
  record?: RuleRow,
  preset: FormValues = {},
): Record<string, FormValue> {
  const values: Record<string, FormValue> = {}

  for (const [key, field] of Object.entries(obj.fields)) {
    if (field.type === 'relations') {
      values[key] = idsHeld(record, key)
    } else if (field.type === 'relation') {
      values[key] = scalar(record?.[`${key}Id`])
    } else if (record) {
      values[key] = field.type === 'boolean' ? record[key] === true : scalar(record[key])
    } else if (field.type === 'boolean') {
      values[key] = 'default' in field && field.default === true
    } else {
      values[key] = 'default' in field && field.default !== undefined ? field.default : null
    }
  }

  const settled = record ? values : reconcileDependents(obj.fields, values).values
  const start: Record<string, FormValue> = {}

  for (const key of Object.keys(obj.fields)) {
    start[key] = preset[key] ?? settled[key] ?? null
  }

  return start
}

/**
 * The fields a form offers for this record, in the config's order: not one
 * only the server writes, not one kept as it was made, none of a locked record
 * but the ones its lock excepts. `record` is undefined for a new record.
 */
export const fieldsOffered = (obj: FormObject, record?: RuleRow): string[] =>
  Object.keys(obj.fields).filter((key) => fieldEditable(obj, key, record))

/** The options a select offers while the form holds `values`. Empty for a field that is not a select. */
export function optionsFor(obj: FormObject, values: FormValues, key: string) {
  const field = obj.fields[key]

  if (field?.type !== 'select') {
    return []
  }

  return allowedOptions(field, field.dependsOn ? values[field.dependsOn] : undefined)
}

/**
 * The form's values after one field is set. Setting a field other selects
 * depend on (a pipeline) moves each of them that no longer fits to its first
 * option that does, as the server would on saving.
 */
export function setValue(
  obj: FormObject,
  values: FormValues,
  key: string,
  value: FormValue,
): Record<string, FormValue> {
  const next: Record<string, FormValue> = { ...values, [key]: value }
  const { values: settled } = reconcileDependents(obj.fields, { [key]: value }, values)

  for (const [moved, to] of Object.entries(settled)) {
    if (moved !== key && Object.hasOwn(obj.fields, moved)) {
      next[moved] = to ?? null
    }
  }

  return next
}

/** What stops a save, by field, in words for whoever is filling the form in. */
export function problems(
  obj: FormObject,
  values: FormValues,
  record?: RuleRow,
): Record<string, string> {
  const found: Record<string, string> = {}

  for (const key of fieldsOffered(obj, record)) {
    const field = obj.fields[key]

    if (field?.required && field.type !== 'boolean' && blank(values[key])) {
      found[key] = `${fieldLabel(key, field)} is required`
    }
  }

  // A select's value must be one its controlling field allows.
  for (const key of Object.keys(obj.fields)) {
    const value = values[key]

    if (!blank(value) && !found[key] && obj.fields[key]?.type === 'select') {
      const field = obj.fields[key]

      if (field.dependsOn && !optionsFor(obj, values, key).some((o) => o.value === value)) {
        found[key] =
          `${fieldLabel(key, field)} has no such option while ${fieldLabel(field.dependsOn, obj.fields[field.dependsOn])} is what it is`
      }
    }
  }

  return found
}

const same = (a: FormValue | undefined, b: FormValue | undefined): boolean =>
  isIds(a) && isIds(b)
    ? a.length === b.length && a.every((id) => b.includes(id))
    : (blank(a) && blank(b)) || a === b

/** The fields whose value is not what the form started with. */
export const changedFields = (obj: FormObject, start: FormValues, values: FormValues): string[] =>
  Object.keys(obj.fields).filter((key) => !same(start[key], values[key]))

/**
 * What a save sends. For a record that exists, only the fields that changed
 * and that a person may change. For a new record, every field offered that
 * holds something. A relation goes as `<field>Id`, and a relations field as
 * the records to add and to let go (`<field>Ids`), never the whole set: a
 * record can hold more than a page shows.
 */
export function valuesToSend(
  obj: FormObject,
  start: FormValues,
  values: FormValues,
  record?: RuleRow,
): SentValues {
  const sent: SentValues = {}
  const changed = new Set(changedFields(obj, start, values))

  for (const key of fieldsOffered(obj, record)) {
    const field = obj.fields[key]
    const value = values[key] ?? null

    if (!field || (record ? !changed.has(key) : blank(value) && field.type !== 'boolean')) {
      continue
    }

    if (field.type === 'relations') {
      const held = record ? start[key] : []
      sent[idsKey(key)] = linksChange(isIds(held) ? held : [], isIds(value) ? value : [])
    } else if (!isIds(value)) {
      sent[field.type === 'relation' ? `${key}Id` : key] = value === '' ? null : value
    }
  }

  return sent
}
