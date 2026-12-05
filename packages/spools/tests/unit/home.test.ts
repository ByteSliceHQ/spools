import { describe, expect, test } from 'bun:test'

import { summariseByOwner, summariseOpen, winRate } from '../../src/core/home'

const stages = [
  { value: 'new', label: 'New lead', color: 'amber', probability: 10 },
  { value: 'proposal', label: 'Proposal sent', probability: 50 },
  { value: 'bid' },
]

describe('the pipeline on Home', () => {
  test('groups open records by stage, in the order the config lists the stages', () => {
    const open = summariseOpen(stages, [
      { stage: 'proposal', value: 200.5 },
      { stage: 'new', value: 1000 },
      { stage: 'proposal', value: 99.5 },
    ])

    expect(open.stages).toEqual([
      { value: 'new', label: 'New lead', color: 'amber', count: 1, total: 1000 },
      { value: 'proposal', label: 'Proposal sent', color: undefined, count: 2, total: 300 },
    ])

    expect(open.count).toBe(3)
    expect(open.total).toBe(1300)
  })

  test('weights each stage by its win probability, and a stage without one in full', () => {
    const open = summariseOpen(stages, [
      { stage: 'new', value: 1000 },
      { stage: 'proposal', value: 300 },
      { stage: 'bid', value: 40 },
    ])

    expect(open.weighted).toBe(100 + 150 + 40)
  })

  test('has no weighted total when no stage has a probability', () => {
    expect(summariseOpen([{ value: 'a' }], [{ stage: 'a', value: 5 }]).weighted).toBeNull()
  })

  test('keeps records with no stage, or one that is no longer an option, in the totals', () => {
    const open = summariseOpen(stages, [
      { stage: '', value: 10 },
      { stage: 'retired', value: 5 },
      { stage: 'bid', value: 0 },
    ])

    expect(open.stages).toEqual([
      { value: 'bid', label: 'bid', color: undefined, count: 1, total: 0 },
      { value: '', label: 'No stage', count: 2, total: 15 },
    ])

    expect(open.count).toBe(3)
  })

  test('nothing open is an empty pipeline', () => {
    expect(summariseOpen(stages, [])).toEqual({ stages: [], count: 0, total: 0, weighted: 0 })
  })

  test('the win rate is the share of closed records that were won', () => {
    expect(winRate(1, 3)).toBe(25)
    expect(winRate(2, 1)).toBe(67)
    expect(winRate(4, 0)).toBe(100)
    expect(winRate(0, 0)).toBeNull()
  })
})

describe('the pipeline per person on Reports', () => {
  const users = [
    { id: 'u1', name: 'Ada' },
    { id: 'u2', name: 'Grace' },
    { id: 'u3', name: 'Idle' },
  ]

  const pipeline = { won: ['won'], lost: ['lost'] }

  const deal = (owner: string, stage: string, value = 0, closedOn = '') => ({
    owner,
    stage,
    value,
    closedOn,
  })

  test('each owner has their open records and totals, and what they won and lost', () => {
    const rows = summariseByOwner(
      [
        deal('u1', 'open', 100),
        deal('u1', 'proposal', 50),
        deal('u1', 'won', 900),
        deal('u2', 'open', 500),
        deal('u2', 'lost'),
        deal('u2', 'lost'),
      ],
      pipeline,
      users,
    )

    // The largest open pipeline first; someone with nothing to count is left out.
    expect(rows).toEqual([
      { id: 'u2', name: 'Grace', open: 1, total: 500, won: 0, lost: 2 },
      { id: 'u1', name: 'Ada', open: 2, total: 150, won: 1, lost: 0 },
    ])
  })

  test('with a first day, only what closed on or after it counts as won or lost', () => {
    const rows = summariseByOwner(
      [
        deal('u1', 'won', 0, '2026-11-01'),
        deal('u1', 'won', 0, '2026-08-31'),
        deal('u1', 'lost', 0, ''),
        deal('u1', 'open', 10, ''),
        deal('u2', 'lost', 0, '2026-01-01'),
      ],
      pipeline,
      users,
      '2026-09-01',
    )

    expect(rows).toEqual([{ id: 'u1', name: 'Ada', open: 1, total: 10, won: 1, lost: 0 }])
  })

  test('records that name nobody, or someone who has left, are still counted', () => {
    const rows = summariseByOwner([deal('', 'open', 5), deal('gone', 'won')], pipeline, users)

    expect(rows.map((r) => [r.id, r.name])).toEqual([
      ['', 'Nobody'],
      ['gone', 'Former teammate'],
    ])
  })
})
