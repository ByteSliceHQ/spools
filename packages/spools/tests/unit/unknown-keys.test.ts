import { expect, test } from 'bun:test'

import { z } from 'zod'

import { spoolConfigSchema } from '../../src/core/config-schema'
import { keyPath, unknownKeys, withoutKeys } from '../../src/core/unknown-keys'
import example from '../fixtures/example.config.json' with { type: 'json' }

// The schema leaves out what it doesn't know. These find what went in and did not come out.

const json = (value: Parameters<typeof JSON.stringify>[0]) =>
  z.json().parse(JSON.parse(JSON.stringify(value)))

const read = (config: Parameters<typeof spoolConfigSchema.parse>[0]) =>
  json(spoolConfigSchema.parse(config))

test('a config the schema reads whole has no unknown keys', () => {
  expect(unknownKeys(json(example), read(example))).toEqual([])
})

test('a key an update removed is found, with what became of it', () => {
  const [first] = Object.keys(example.objects)
  const config = structuredClone<Record<string, unknown>>(example)
  const objects = structuredClone<Record<string, Record<string, unknown>>>(example.objects)
  const object = objects[first ?? '']

  if (!object || !Array.isArray(object['views'])) {
    throw new Error('the example config has an object with views')
  }

  object['icon'] = 'building'
  object['views'][0] = { ...object['views'][0], columns: ['name'], colums: ['name'] }
  config['objects'] = objects
  config['ui'] = { pages: {} }

  const found = unknownKeys(json(config), read(config))

  expect(found.map((key) => keyPath(key.path))).toEqual([
    `objects.${first}.views[0].columns`,
    `objects.${first}.views[0].colums`,
    `objects.${first}.icon`,
    'ui',
  ])

  // A removed key says what to do instead; a misspelling has nothing to say.
  expect(found.map((key) => key.hint !== undefined)).toEqual([true, false, true, true])

  // Taken out, the config reads the same and has nothing left over.
  const pruned = withoutKeys(json(config), found)
  expect(pruned).toEqual(json(example))
  // The config given is left as it was.
  expect(config['ui']).toEqual({ pages: {} })
})

test('a key under an unknown key is not listed again', () => {
  expect(unknownKeys({ a: { b: { c: 1 } } }, {}).map((key) => keyPath(key.path))).toEqual(['a'])
})
