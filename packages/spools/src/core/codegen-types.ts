import type { SpoolConfig } from './config-schema'
import { backRelations, operatorsFor, SYSTEM_COLUMNS } from './filters'
import { idsKey } from './links'

/**
 * The types of a Spool's records, written from its config for a front end of
 * the app's own (`spools gen` puts them in src/spool.types.ts). For each object:
 * the record as the HTTP API gives it, and the values creating or changing one
 * takes. `SpoolObjects` lists them by object key, which is what the client is typed
 * with: `createClient<SpoolObjects>(...)` (src/client.ts).
 *
 * The types say how values travel as JSON: a date is text, money is a decimal
 * in text ("1500.00"), and a relation is the related record's id under
 * `<field>Id` with the record itself beside it under `<field>`.
 *
 * Pure: the config in, text out.
 */

type Field = SpoolConfig['objects'][string]['fields'][string]

const TEXT = new Set(['text', 'longtext', 'email', 'phone', 'url', 'user'])

/** A string as a TypeScript literal. */
const literal = (value: string) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

/** A name as a type's: "Work order" is `WorkOrder`. */
const pascal = (name: string) =>
  name
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('')

/** A type name for each object: its label, or its key where a label gives none or one already taken. */
export function typeNames(config: SpoolConfig) {
  const names = new Map<string, string>()
  const taken = new Set(['SpoolObjects', 'RecordBase', 'Related', 'LinksChange'])

  for (const [key, object] of Object.entries(config.objects)) {
    const fromLabel = pascal(object.label)
    const wanted = /^[A-Z]/.test(fromLabel) ? fromLabel : pascal(key)
    const name = taken.has(wanted) || taken.has(`${wanted}Values`) ? `${pascal(key)}Record` : wanted

    taken.add(name)
    taken.add(`${name}Values`)
    names.set(key, name)
  }

  return names
}

/** What a field holds when it is read: its type, without the `null` an empty one is. */
function held(field: Field): string {
  if (TEXT.has(field.type) || field.type === 'date' || field.type === 'datetime') {
    return 'string'
  }

  switch (field.type) {
    case 'number':
      return 'number'
    case 'currency':
      return 'string'
    case 'boolean':
      return 'boolean'
    case 'select':
      return field.options.map((option) => literal(option.value)).join(' | ')
    default:
      return 'string'
  }
}

/** What a field takes when it is written. Money may be sent as a number. */
const taken = (field: Field) => (field.type === 'currency' ? 'number | string' : held(field))

const doc = (field: Field, indent = '  ') =>
  field.description ? `${indent}/** ${field.description.replace(/\*\//g, '* /')} */\n` : ''

function conditions(config: SpoolConfig, key: string) {
  const groups = new Map<string, string[]>()

  const include = (path: string, ops: string[]) => {
    if (!ops.length) {
      return
    }

    const union = ops.map(literal).join(' | ')
    groups.set(union, [...(groups.get(union) ?? []), literal(path)])
  }

  const fields = (object: string) =>
    Object.entries({ ...SYSTEM_COLUMNS, ...config.objects[object]?.fields })

  for (const [name, field] of fields(key)) {
    include(name, operatorsFor(field))

    if (field.type === 'relation') {
      for (const [other, target] of fields(field.to)) {
        include(name + '.' + other, operatorsFor(target))
      }
    }
  }

  for (const back of backRelations(config.objects, key)) {
    include(back, ['has', 'hasNone'])
  }

  return (
    Array.from(
      groups,
      ([op, paths]) => '    | { field: ' + paths.join(' | ') + '; op: ' + op + ' }',
    ).join('\n') || '    never'
  )
}

function recordLines(config: SpoolConfig, names: Map<string, string>, objectKey: string) {
  const object = config.objects[objectKey]
  const lines: string[] = []

  for (const [key, field] of Object.entries(object?.fields ?? {})) {
    const to = 'to' in field ? names.get(field.to) : undefined

    if (field.type === 'relation') {
      lines.push(`${doc(field)}  ${key}Id: string${field.required ? '' : ' | null'}`)

      lines.push(
        `  /** The related record: whole on a record's own page, its title only in a list. */`,
      )

      lines.push(`  ${key}?: Related<${to ?? 'RecordBase'}> | null`)
    } else if (field.type === 'relations') {
      lines.push(`${doc(field)}  ${key}?: Related<${to ?? 'RecordBase'}>[]`)
      lines.push(`  ${idsKey(key)}?: string[]`)
      lines.push(`  /** How many there are, when a list brought back only the first few. */`)
      lines.push(`  ${key}Count?: number`)
    } else {
      lines.push(`${doc(field)}  ${key}: ${held(field)}${field.required ? '' : ' | null'}`)
    }
  }

  return lines
}

function valueLines(config: SpoolConfig, objectKey: string) {
  const object = config.objects[objectKey]
  const lines: string[] = []

  for (const [key, field] of Object.entries(object?.fields ?? {})) {
    // Only the server's own code writes a read-only field.
    if (field.readonly) {
      continue
    }

    if (field.type === 'relations') {
      lines.push(`  ${idsKey(key)}?: string[] | LinksChange`)
    } else {
      const name = field.type === 'relation' ? `${key}Id` : key
      // Required to make one, unless the config fills it in.
      const must = field.required && !('default' in field && field.default !== undefined)
      lines.push(`  ${name}${must ? '' : '?'}: ${taken(field)}${field.required ? '' : ' | null'}`)
    }
  }

  return lines
}

/** The text of src/spool.types.ts for a config. */
export function generateTypes(config: SpoolConfig): string {
  const names = typeNames(config)
  const keys = Object.keys(config.objects)

  const blocks = keys.flatMap((key) => {
    const name = names.get(key) ?? pascal(key)
    const object = config.objects[key]

    return [
      `/** ${object?.label ?? key}: a record of \`${key}\`, as the API gives one. */`,
      `export type ${name} = RecordBase & {`,
      ...recordLines(config, names, key),
      '}',
      '',
      `/** What making a record of \`${key}\` takes. Changing one takes any part of it. */`,
      `export type ${name}Values = {`,
      ...valueLines(config, key),
      '}',
      '',
    ]
  })

  return [
    '// Generated by `spools gen` from spool.config.json. Do not edit: change the config and run it again.',
    "import type { LinksChange, RecordBase, Related } from '@swirls/spools/client'",
    '',
    ...blocks,
    '/** Every object of this Spool, by its key: what `createClient<SpoolObjects>()` is typed with. */',
    'export type SpoolObjects = {',
    ...keys.map(
      (key) =>
        `  ${/^[A-Za-z_$][\w$]*$/.test(key) ? key : literal(key)}: { record: ${names.get(key)}; values: ${names.get(key)}Values; condition:\n${conditions(config, key)}\n  }`,
    ),
    '}',
    '',
  ].join('\n')
}
