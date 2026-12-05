import { describe, expect, test } from 'bun:test'

import { toPublicConfig } from '../../src/core/config'
import { spoolConfigSchema } from '../../src/core/config-schema'
import {
  changedFields,
  fieldsOffered,
  optionsFor,
  problems,
  setValue,
  startValues,
  valuesToSend,
} from '../../src/core/record-state'
import example from '../fixtures/example.config.json' with { type: 'json' }
import relations from '../fixtures/relations.config.json' with { type: 'json' }

// What a form for a record holds and sends (src/core/record-state.ts), with no
// page to draw it: the rules the Spool applies to a form, as plain functions.

/** The example's deals, with a pipeline its stage depends on and two fields a person may not change. */
const withPipeline = () => {
  const copy = structuredClone(example)

  Object.assign(copy.objects.deals.fields, {
    pipeline: {
      type: 'select',
      default: 'sales',
      options: [
        { value: 'sales', label: 'Sales' },
        { value: 'bids', label: 'Bids' },
      ],
    },
    stage: {
      type: 'select',
      dependsOn: 'pipeline',
      default: 'discovery',
      options: [
        { value: 'discovery', label: 'Discovery', when: ['sales'] },
        { value: 'bidOut', label: 'Bid out', when: ['bids'] },
        { value: 'won', label: 'Won' },
      ],
    },
    score: { type: 'number', readonly: true },
    reference: { type: 'text', immutable: true },
  })

  return toPublicConfig(spoolConfigSchema.parse(copy)).objects
}

const deals = withPipeline()['deals']
const people = toPublicConfig(spoolConfigSchema.parse(relations)).objects['people']

if (!deals || !people) {
  throw new Error('the fixtures have no deals or no people')
}

const saved = {
  id: 'd1',
  title: 'Roof',
  value: '1200.00',
  pipeline: 'sales',
  stage: 'discovery',
  companyId: 'c1',
  contactId: null,
  closeDate: null,
  owner: null,
  score: 4,
  reference: 'R-1',
}

describe('where a form starts', () => {
  test('a new record starts with each default, and a preset over them', () => {
    const start = startValues(deals, undefined, { company: 'c9' })

    expect(start).toMatchObject({
      title: null,
      pipeline: 'sales',
      stage: 'discovery',
      company: 'c9',
    })
  })

  test('a record starts with what it holds, a relation by its id', () => {
    expect(startValues(deals, saved)).toMatchObject({
      title: 'Roof',
      value: '1200.00',
      company: 'c1',
      contact: null,
    })
  })

  test('a relations field starts with the ids the record brought back', () => {
    expect(startValues(people, { id: 'p1', name: 'Pat', tagsIds: ['t1', 't2'] })['tags']).toEqual([
      't1',
      't2',
    ])

    expect(
      startValues(people, { id: 'p1', name: 'Pat', tags: [{ id: 't3', title: 'Warm' }] })['tags'],
    ).toEqual(['t3'])
  })
})

describe('what a form offers', () => {
  test('a field only the server writes is never offered, and one kept as made only for a new record', () => {
    expect(fieldsOffered(deals)).toContain('reference')
    expect(fieldsOffered(deals)).not.toContain('score')
    expect(fieldsOffered(deals, saved)).not.toContain('reference')
    expect(fieldsOffered(deals, saved)).toContain('title')
  })

  test('a select offers the options its controlling field allows', () => {
    const start = startValues(deals)

    const values = (key: string, held: typeof start) =>
      optionsFor(deals, held, key).map((o) => o.value)

    expect(values('stage', start)).toEqual(['discovery', 'won'])
    expect(values('stage', { ...start, pipeline: 'bids' })).toEqual(['bidOut', 'won'])
    expect(values('title', start)).toEqual([])
  })

  test('setting a controlling field moves what depends on it to an option that fits', () => {
    const start = startValues(deals)
    const moved = setValue(deals, start, 'pipeline', 'bids')

    expect(moved).toMatchObject({ pipeline: 'bids', stage: 'bidOut' })
    // One that still fits stays.
    expect(setValue(deals, { ...start, stage: 'won' }, 'pipeline', 'bids')['stage']).toBe('won')

    expect(setValue(deals, start, 'title', 'Roof')).toMatchObject({
      title: 'Roof',
      stage: 'discovery',
    })
  })
})

describe('what stops a save', () => {
  test('a required field that is empty', () => {
    const start = startValues(deals)

    expect(problems(deals, start)).toEqual({ title: 'Title is required' })
    expect(problems(deals, { ...start, title: 'Roof' })).toEqual({})
  })

  test('an option its controlling field does not allow', () => {
    const start = { ...startValues(deals), title: 'Roof', pipeline: 'bids', stage: 'discovery' }

    expect(Object.keys(problems(deals, start))).toEqual(['stage'])
  })
})

describe('what a save sends', () => {
  test('a new record sends every field that holds something, a relation as its id', () => {
    const start = startValues(deals)
    const values = { ...start, title: 'Roof', company: 'c1', value: 1200 }

    expect(valuesToSend(deals, start, values)).toEqual({
      title: 'Roof',
      value: 1200,
      pipeline: 'sales',
      stage: 'discovery',
      companyId: 'c1',
    })
  })

  test('a record that exists sends only what changed and may be changed', () => {
    const start = startValues(deals, saved)
    const values = { ...start, title: 'New roof', company: null, reference: 'R-2', score: 9 }

    expect(changedFields(deals, start, values).toSorted()).toEqual([
      'company',
      'reference',
      'score',
      'title',
    ])

    expect(valuesToSend(deals, start, values, saved)).toEqual({
      title: 'New roof',
      companyId: null,
    })
  })

  test('nothing changed sends nothing, and clearing text sends null', () => {
    const start = startValues(deals, saved)

    expect(valuesToSend(deals, start, start, saved)).toEqual({})

    expect(valuesToSend(deals, start, { ...start, title: 'Roof', value: '' }, saved)).toEqual({
      value: null,
    })
  })

  test('a relations field sends the records to add and to let go, never the set', () => {
    const record = { id: 'p1', name: 'Pat', tagsIds: ['t1', 't2'] }
    const start = startValues(people, record)

    expect(valuesToSend(people, start, { ...start, tags: ['t2', 't3'] }, record)).toEqual({
      tagsIds: { add: ['t3'], remove: ['t1'] },
    })

    // The same records in another order is no change.
    expect(valuesToSend(people, start, { ...start, tags: ['t2', 't1'] }, record)).toEqual({})

    const fresh = startValues(people)

    expect(valuesToSend(people, fresh, { ...fresh, name: 'Sam', tags: ['t1'] })).toEqual({
      name: 'Sam',
      status: 'new',
      tagsIds: { add: ['t1'], remove: [] },
    })
  })
})
