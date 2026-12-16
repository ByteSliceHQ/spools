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

  // @ts-expect-error id is a lookup
  accepts({ strict: true, filters: [[{ field: 'id', op: 'is', value: 'Ada' }]] })
  // @ts-expect-error a text field cannot use a number comparison
  accepts({ strict: true, filters: [[{ field: 'name', op: 'gt', value: 4 }]] })
})
