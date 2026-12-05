import { expect, test } from 'bun:test'

import { spoolConfigSchema } from '../../src/core/config-schema'
import { convertedValues } from '../../src/core/conversions'
import example from '../fixtures/example.config.json' with { type: 'json' }

// Conversions (`conversions` in spool.config.json): what the config's check
// refuses, and the values of the record one makes.

type Json = Record<string, any>

const dealFromContact = {
  from: 'contacts',
  to: 'deals',
  fields: {
    title: 'name',
    company: 'company',
    contact: { value: '@record' },
    owner: ['owner', { value: '@me' }],
    closeDate: { value: '@today' },
    stage: { from: 'status', map: { customer: 'won' } },
  },
  set: { status: 'qualified' },
}

const withConversion = (change: (config: Json) => void = () => undefined) => {
  const config: Json = structuredClone(example)
  config['conversions'] = { dealFromContact: structuredClone(dealFromContact) }
  change(config)
  return config
}

const problems = (config: Json) =>
  (spoolConfigSchema.safeParse(config).error?.issues ?? []).map(
    (issue) => `${issue.path.join('.')}: ${issue.message}`,
  )

const names = { today: '2026-12-03', me: 'user_1' }

test('a conversion that fits its two objects passes, and an action or automation may run it', () => {
  const config = withConversion((c) => {
    c['objects'].contacts.actions.push({
      id: 'makeDeal',
      label: 'Make a deal',
      run: 'convert:dealFromContact',
    })

    c['automations'].push({
      on: 'contacts.updated',
      when: { status: ['customer'] },
      run: 'convert:dealFromContact',
    })
  })

  expect(problems(config)).toEqual([])
})

test('the check names what does not fit', () => {
  const config = withConversion((c) => {
    const conversion = c['conversions'].dealFromContact
    conversion.fields.nope = 'name'
    conversion.fields.value = 'missing'
    conversion.fields.company = 'name'
    conversion.fields.title = { value: '@record' }
    conversion.link = 'company'
    conversion.set = { company: 'x' }
    c['objects'].deals.actions = [{ id: 'again', label: 'Again', run: 'convert:dealFromContact' }]
    c['objects'].contacts.actions.push({ id: 'other', label: 'Other', run: 'convert:missing' })
  })

  expect(problems(config).toSorted()).toEqual(
    [
      'conversions.dealFromContact.fields.nope: deals has no field "nope"',
      'conversions.dealFromContact.fields.value: contacts has no field "missing"',
      'conversions.dealFromContact.fields.company: "name" and "company" must both be relations to the same object',
      'conversions.dealFromContact.fields.title: "@record" needs "title" to be a relation to contacts',
      'conversions.dealFromContact.link: "company" must be a relation on contacts to deals',
      'conversions.dealFromContact.set.company: "company" must be a field of contacts that is not a relation',
      'objects.deals.actions.0.run: conversion "dealFromContact" is of contacts, not deals',
      `objects.contacts.actions.${example.objects.contacts.actions.length}.run: unknown conversion "missing"`,
    ].toSorted(),
  )
})

test('an unknown object is said once, not once per field', () => {
  const config = withConversion((c) => {
    c['conversions'].dealFromContact.to = 'jobs'
  })

  expect(problems(config)).toEqual(['conversions.dealFromContact.to: unknown object "jobs"'])
})

test('values are copied, named, looked up and fall back, keyed as a record holds them', () => {
  const config = spoolConfigSchema.parse(withConversion())
  const conversion = config.conversions['dealFromContact']!

  const contact = { id: 'c1', name: 'Ada', companyId: 'co1', owner: null, status: 'customer' }

  expect(convertedValues(config.objects, conversion, contact, names)).toEqual({
    title: 'Ada',
    companyId: 'co1',
    contactId: 'c1',
    owner: 'user_1',
    closeDate: '2026-12-03',
    stage: 'won',
  })

  // A field with nothing to give is left out, so the new record takes its default.
  const bare = { id: 'c2', name: 'Bo', companyId: null, owner: 'user_2', status: 'lead' }

  expect(convertedValues(config.objects, conversion, bare, { ...names, me: null })).toEqual({
    title: 'Bo',
    contactId: 'c2',
    owner: 'user_2',
    closeDate: '2026-12-03',
  })
})
