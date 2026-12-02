import { describe, expect, test } from 'bun:test'

import { crmConfigSchema } from '../../src/crm/config-schema'
import { objectSections, requiredFirst, sectionsFor } from '../../src/crm/sections'
import example from '../fixtures/example.config.json' with { type: 'json' }

// Sections of a record page (`objects.<key>.sections`) and how each role sees them
// (`roles.<role>.record.<objectKey>`): the pure resolution, and the config's checks.

type Json = Record<string, any>

/** The example config with deals in sections and three roles. */
const withSections = (change: (config: Json) => void = () => undefined) => {
  const copy: Json = structuredClone(example)

  copy.objects.deals.sections = [
    { key: 'money', label: 'Money', fields: ['value', 'stage'] },
    { key: 'people', label: 'People', fields: ['company', 'contact'], collapsed: true },
  ]

  copy.roles = {
    sales: { label: 'Sales', record: { deals: { open: ['money'], hide: ['more'] } } },
    office: { label: 'Office', record: { deals: { open: ['people'], hide: ['more', 'money'] } } },
    viewer: { label: 'Viewer' },
  }

  change(copy)
  return copy
}

const problems = (config: Json) => {
  const result = crmConfigSchema.safeParse(config)
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
}

const parsed = (config: Json) => crmConfigSchema.parse(config)

const shown = (held: string[], config = parsed(withSections())) =>
  sectionsFor(config, 'deals', held)?.map((s) => `${s.key}${s.open ? '+' : '-'}`)

describe('the sections of a record page', () => {
  test('are the config’s, then "More details" with every field no section names but the title', () => {
    const obj = parsed(withSections()).objects['deals']

    expect(obj && objectSections(obj)).toEqual([
      { key: 'money', label: 'Money', fields: ['value', 'stage'], collapsed: false },
      { key: 'people', label: 'People', fields: ['company', 'contact'], collapsed: true },
      { key: 'more', label: 'More details', fields: ['closeDate', 'owner'], collapsed: true },
    ])
  })

  test('an object without sections has none: its fields stay one list', () => {
    expect(sectionsFor(parsed(example), 'deals', [])).toBeNull()
  })

  test('with no role, each section starts as the config says', () => {
    expect(shown([])).toEqual(['money+', 'people-', 'more-'])
    // A role that says nothing of the object changes nothing either.
    expect(shown(['viewer'])).toEqual(['money+', 'people-', 'more-'])
  })

  test('a role opens its sections and collapses the rest, and leaves off what it hides', () => {
    expect(shown(['sales'])).toEqual(['money+', 'people-'])
    expect(shown(['office'])).toEqual(['people+'])
  })

  test('several roles: open is the union, and a section is hidden only if every role hides it', () => {
    expect(shown(['sales', 'office'])).toEqual(['money+', 'people+'])
    // The viewer hides nothing, so nothing is hidden for someone who also holds it.
    expect(shown(['office', 'viewer'])).toEqual(['money-', 'people+', 'more-'])
  })
})

describe('the config refuses', () => {
  test('nothing in a sound config', () => {
    expect(problems(withSections())).toEqual([])
  })

  test('an unknown field, the title field, a field in two sections, two sections with one key, and "more"', () => {
    expect(
      problems(
        withSections((c) => {
          c.objects.deals.sections = [
            { key: 'a', label: 'A', fields: ['value', 'nothing', 'title'] },
            { key: 'a', label: 'Again', fields: ['value'] },
            { key: 'more', label: 'Mine', fields: ['owner'] },
          ]

          c.roles = {}
        }),
      ),
    ).toEqual([
      'objects.deals.sections.0.fields.1: unknown field "nothing" on deals',
      'objects.deals.sections.0.fields.2: "title" is deals\'s title field: it heads the record page, above every section',
      'objects.deals.sections.1.key: two sections are called "a"',
      'objects.deals.sections.1.fields.0: "value" is in the section "a" already: a field is in one section',
      'objects.deals.sections.2.key: "more" is the built-in "More details" section: give this one another key',
    ])
  })

  test('a role naming an object or a section that isn’t there', () => {
    expect(
      problems(
        withSections((c) => {
          c.roles.sales.record = { deals: { open: ['nope'] }, contacts: { hide: ['x'] }, gone: {} }
        }),
      ),
    ).toEqual([
      'roles.sales.record.deals.open.0: deals has no section "nope"',
      'roles.sales.record.contacts.hide.0: contacts has no sections: add "sections" to it first',
      'roles.sales.record.gone: unknown object "gone"',
    ])
  })
})

describe('a new-record form', () => {
  test('puts the title field and every required field first, whatever the sections say', () => {
    const obj = parsed(
      withSections((c) => {
        c.objects.deals.fields.stage.required = true
      }),
    ).objects['deals']

    expect(obj && requiredFirst(obj)).toEqual(['title', 'stage'])
  })
})
