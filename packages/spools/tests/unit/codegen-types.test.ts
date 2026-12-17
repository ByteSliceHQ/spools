import { expect, test } from 'bun:test'

import { generateTypes, typeNames } from '../../src/core/codegen-types'
import { spoolConfigSchema } from '../../src/core/config-schema'
import example from '../fixtures/example.config.json' with { type: 'json' }
import { relationsConfig } from '../support/relations-spool'

// The record types `spools gen` writes for a front end of the app's own
// (src/core/codegen-types.ts): what each field type becomes, read and written.

const config = spoolConfigSchema.parse(example)

/** The body of one exported type. */
const typeOf = (text: string, name: string) =>
  new RegExp(`export type ${name} = (?:RecordBase & )?\\{\\n([\\s\\S]*?)\\n\\}`).exec(text)?.[1] ??
  ''

test('every object has a record type and a values type, listed by key in Crm', () => {
  const text = generateTypes(config)
  const names = typeNames(config)

  for (const [key, name] of names) {
    expect(text).toContain(`export type ${name} = RecordBase & {`)
    expect(text).toContain(`export type ${name}Values = {`)

    expect(typeOf(text, 'SpoolObjects')).toContain(
      `${key}: { record: ${name}; values: ${name}Values; condition:`,
    )
  }

  expect([...names.keys()]).toEqual(Object.keys(config.objects))
})

test('fields are typed as JSON carries them', () => {
  const text = generateTypes(config)
  const deal = typeOf(text, 'Deal')

  // Money is a decimal in text when read, and may be written as a number.
  expect(deal).toContain('value: string | null')
  expect(typeOf(text, 'DealValues')).toContain('value?: number | string | null')
  // A select is one of its options.
  expect(deal).toMatch(/stage: 'discovery' \| .*'won' \| 'lost' \| null/)
  // A relation is the related record's id, with the record beside it.
  expect(deal).toContain('companyId: string | null')
  expect(deal).toContain('company?: Related<Company> | null')
  expect(typeOf(text, 'DealValues')).not.toContain('company?:')
  // A required field is never null, and is needed to make a record.
  expect(deal).toContain('title: string\n')
  expect(typeOf(text, 'DealValues')).toContain('  title: string\n')
})

test('a many-to-many field is read as records, ids and a count, and written as ids or a change', () => {
  const relations = spoolConfigSchema.parse(relationsConfig)
  const text = generateTypes(relations)

  expect(text).toMatch(/\w+\?: Related<\w+>\[\]/)
  expect(text).toMatch(/\w+Ids\?: string\[\]\n/)
  expect(text).toMatch(/\w+Ids\?: string\[\] \| LinksChange/)
})

test('a field only the server writes is not among the values, and names never clash', () => {
  const copy = structuredClone(example)
  const [firstKey] = Object.keys(copy.objects)
  const object = Object.values(copy.objects)[0]
  const [fieldKey] = Object.keys(object?.fields ?? {}).slice(-1)

  Object.assign(Object.values(object?.fields ?? {}).at(-1) ?? {}, { readonly: true })
  // Two objects whose labels would be one type name.
  Object.assign(Object.values(copy.objects)[1] ?? {}, { label: object?.label })

  const changed = spoolConfigSchema.parse(copy)
  const names = typeNames(changed)
  const text = generateTypes(changed)

  expect(new Set(names.values()).size).toBe(names.size)
  expect(typeOf(text, names.get(firstKey ?? '') ?? '')).toContain(`${fieldKey}`)
  expect(typeOf(text, `${names.get(firstKey ?? '')}Values`)).not.toContain(`  ${fieldKey}`)
})
