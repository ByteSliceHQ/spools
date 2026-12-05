import { z } from 'zod'

import { type SpoolField, ident } from './field-types'
import type { RuleRow, RuleValue } from './rules'

/**
 * Conversions (`conversions` in spool.config.json): turning a record of one
 * object into a record of another, a lead into a deal or a deal into a job,
 * without typing it again. This file is what the config's own check and the
 * server share: what is wrong with one, and the values of the record it makes.
 * The server half is src/server/conversions.ts.
 */

/** A value the config writes out. */
export const conversionValue = z.union([z.string(), z.number(), z.boolean()])

type Scalar = z.output<typeof conversionValue>

const fixed = z.strictObject({
  /**
   * A fixed value. `"@today"` is today's date, `"@me"` whoever ran it, and
   * `"@record"` the record it is made from (for a relation back to it).
   */
  value: conversionValue,
})

const mapped = z.strictObject({
  /** A field of the record it is made from, */
  from: ident,
  /** and what each of its values becomes. A value not listed gives nothing. */
  map: z.record(z.string().min(1), conversionValue),
})

/**
 * Where one value of a converted record comes from, as the config writes it:
 * a field of the record it is made from, a fixed value, or a field's value
 * looked up in `map`.
 */
export const conversionSource = z.union([ident, fixed, mapped])

/** A source in one shape, whichever way it was written. */
export type ConversionSource =
  | { readonly kind: 'field'; readonly field: string }
  | { readonly kind: 'value'; readonly value: Scalar }
  | {
      readonly kind: 'map'
      readonly field: string
      readonly map: Readonly<Record<string, Scalar>>
    }

const oneSource = z.union([
  ident.transform((field): ConversionSource => ({ kind: 'field', field })),
  fixed.transform(({ value }): ConversionSource => ({ kind: 'value', value })),
  mapped.transform(({ from, map }): ConversionSource => ({ kind: 'map', field: from, map })),
])

/** A field's sources as a list, one source or several. */
const sources = z.union([oneSource.transform((source) => [source]), z.array(oneSource)])

type Written = z.input<typeof sources>

export type Conversion = {
  readonly from: string
  readonly to: string
  readonly fields: Readonly<Record<string, Written>>
  readonly link?: string | undefined
  readonly set?: Readonly<Record<string, Scalar>> | undefined
}

type Fields = Readonly<Record<string, SpoolField>>
type Objects = Readonly<Record<string, { readonly fields: Fields }>>

export type ConversionIssue = { readonly path: (string | number)[]; readonly message: string }

/** The values `{ "value": ... }` may name instead of a value of its own. */
export const TODAY = '@today'
export const ME = '@me'
export const RECORD = '@record'

const own = <Value>(held: Readonly<Record<string, Value>>, key: string): Value | undefined =>
  Object.hasOwn(held, key) ? held[key] : undefined

/** A field's values as a record holds them: a relation by `<field>Id`. */
export const columnOf = (fields: Fields, key: string): string =>
  own(fields, key)?.type === 'relation' ? `${key}Id` : key

/** What is wrong with a conversion, for the config's check. Empty when nothing is. */
export function conversionIssues(objects: Objects, conversion: Conversion): ConversionIssue[] {
  const from = own(objects, conversion.from)
  const to = own(objects, conversion.to)

  if (!from || !to) {
    return [
      ...(from ? [] : [{ path: ['from'], message: `unknown object "${conversion.from}"` }]),
      ...(to ? [] : [{ path: ['to'], message: `unknown object "${conversion.to}"` }]),
    ]
  }

  const issues: ConversionIssue[] = []

  for (const [key, given] of Object.entries(conversion.fields)) {
    const target = own(to.fields, key)
    const path = ['fields', key]

    if (!target) {
      issues.push({ path, message: `${conversion.to} has no field "${key}"` })
      continue
    }

    if (target.type === 'relations') {
      issues.push({ path, message: `"${key}" holds many records: a conversion can't fill it` })
      continue
    }

    for (const source of sources.parse(given)) {
      const name = source.kind === 'value' ? null : source.field
      const field = name === null ? undefined : own(from.fields, name)

      if (name !== null && !field) {
        issues.push({ path, message: `${conversion.from} has no field "${name}"` })
      } else if (field?.type === 'relations') {
        issues.push({ path, message: `"${name}" holds many records: a conversion can't copy it` })
      } else if (
        source.kind === 'field' &&
        (field?.type === 'relation' || target.type === 'relation') &&
        !(field?.type === 'relation' && target.type === 'relation' && field.to === target.to)
      ) {
        issues.push({
          path,
          message: `"${name}" and "${key}" must both be relations to the same object`,
        })
      } else if (
        source.kind === 'value' &&
        source.value === RECORD &&
        !(target.type === 'relation' && target.to === conversion.from)
      ) {
        issues.push({
          path,
          message: `"${RECORD}" needs "${key}" to be a relation to ${conversion.from}`,
        })
      }
    }
  }

  if (conversion.link !== undefined) {
    const link = own(from.fields, conversion.link)

    if (link?.type !== 'relation' || link.to !== conversion.to) {
      issues.push({
        path: ['link'],
        message: `"${conversion.link}" must be a relation on ${conversion.from} to ${conversion.to}`,
      })
    }
  }

  for (const key of Object.keys(conversion.set ?? {})) {
    const field = own(from.fields, key)

    if (!field || field.type === 'relation' || field.type === 'relations') {
      issues.push({
        path: ['set', key],
        message: `"${key}" must be a field of ${conversion.from} that is not a relation`,
      })
    }
  }

  return issues
}

/** A value a `map` can look up, as the map's keys are written. */
const mapKey = z.union([z.string().min(1), z.number(), z.boolean()]).transform(String)

const empty = (value: RuleValue) => value === null || value === undefined || value === ''

/** What stands in for the names a fixed value may use. */
export type ConversionNames = {
  /** Today's date, as `YYYY-MM-DD`. */
  readonly today: string
  /** Whoever ran it; null when nobody did (an automation after a script's change). */
  readonly me: string | null
}

/**
 * The values of the record a conversion makes from `source`, keyed as a record
 * holds them. A field none of whose sources gives a value is left out, so the
 * new record takes its default.
 */
export function convertedValues(
  objects: Objects,
  conversion: Conversion,
  source: RuleRow,
  names: ConversionNames,
): Record<string, RuleValue> {
  const from = own(objects, conversion.from)?.fields ?? {}
  const to = own(objects, conversion.to)?.fields ?? {}

  const read = (one: ConversionSource): RuleValue => {
    if (one.kind === 'value') {
      return one.value === TODAY
        ? names.today
        : one.value === ME
          ? names.me
          : one.value === RECORD
            ? source['id']
            : one.value
    }

    const held = source[columnOf(from, one.field)]

    if (one.kind === 'field') {
      return held
    }

    const key = mapKey.safeParse(held)
    return key.success ? own(one.map, key.data) : undefined
  }

  return Object.fromEntries(
    Object.entries(conversion.fields).flatMap(([key, given]) => {
      const value = sources
        .parse(given)
        .map(read)
        .find((found) => !empty(found))

      return empty(value) ? [] : [[columnOf(to, key), value]]
    }),
  )
}
