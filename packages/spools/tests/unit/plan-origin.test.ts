import { expect, test } from 'bun:test'

import { lastMigrations, planOrigin } from '../../src/core/plan-origin'

// Where a migration plan starts: the `db` ref has to be where the migrations on disk end.

const baseline = { name: '01_baseline', from: null, to: 'a' }
const second = { name: '02_add_tier', from: 'a', to: 'b' }
const third = { name: '03_add_lines', from: 'b', to: 'c' }

test('nothing on disk, or a ref at the last migration, plans as it is', () => {
  expect(planOrigin([], null)).toEqual({ ok: true })
  expect(planOrigin([], 'a')).toEqual({ ok: true })
  expect(planOrigin([baseline, second, third], 'c')).toEqual({ ok: true })
})

test('a ref behind the last migration is refused, with the migration to plan from', () => {
  // Whatever order the folders are read in.
  const origin = planOrigin([third, baseline, second], 'a')

  expect(origin).toMatchObject({ ok: false, from: '03_add_lines' })
  expect(origin.ok ? '' : origin.why).toContain('behind the last migration (03_add_lines)')
})

test('a ref no migration leads to, or none at all, is refused the same way', () => {
  expect(planOrigin([baseline, second], 'pushed')).toMatchObject({
    ok: false,
    from: '02_add_tier',
  })

  expect(planOrigin([baseline, second], null)).toMatchObject({ ok: false, from: '02_add_tier' })
})

test('migrations that have branched name no one place to go on from', () => {
  const fork = { name: '03_fork', from: 'a', to: 'x' }
  const origin = planOrigin([baseline, second, fork], 'b')

  expect(lastMigrations([baseline, second, fork]).map((each) => each.name)).toEqual([
    '02_add_tier',
    '03_fork',
  ])

  expect(origin.ok).toBe(false)
  expect(origin.ok ? undefined : origin.from).toBeUndefined()
})

test('a plan with nothing in it is not where the migrations end', () => {
  const empty = { name: '03_nothing', from: 'b', to: 'b' }
  expect(planOrigin([baseline, second, empty], 'b')).toEqual({ ok: true })
})
