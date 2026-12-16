import { test, expect } from 'bun:test'

import type { SpoolObjects } from '../../../../apps/starter/src/spool.types'
import { createClient } from '../../src/client'

test('generated strict filters correlate fields and operators', () => {
  const companies = createClient<SpoolObjects>({ baseUrl: '/api' }).records('companies')
  type Query = Parameters<typeof companies.list>[0]
  const accepts = (query: Query) => query

  expect(
    accepts({ strict: true, filters: [[{ field: 'name', op: 'is', value: 'Ada' }]] })?.strict,
  ).toBe(true)

  type Options = Parameters<typeof companies.update>[2]
  const change = (options: Options) => options
  change({ expected: { industry: null, updatedAt: '2026-01-01T00:00:00Z' } })
  // @ts-expect-error misspelled snapshot field
  change({ expected: { updateAt: '2026-01-01T00:00:00Z' } })
  // @ts-expect-error id is a lookup
  accepts({ strict: true, filters: [[{ field: 'id', op: 'is', value: 'Ada' }]] })
  // @ts-expect-error a text field cannot use a number comparison
  accepts({ strict: true, filters: [[{ field: 'name', op: 'gt', value: 4 }]] })
})

test('a missing expected value cannot disappear during serialization', async () => {
  const companies = createClient<SpoolObjects>({ baseUrl: '/api' }).records('companies')

  await expect(
    companies.update('one', { name: 'Changed' }, { expected: { employees: NaN, name: 'Before' } }),
  ).rejects.toMatchObject({ status: 400, code: 'invalid_input' })
})
