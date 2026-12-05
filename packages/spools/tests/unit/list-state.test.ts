import { describe, expect, test } from 'bun:test'

import { spoolConfigSchema } from '../../src/core/config-schema'
import type { Condition } from '../../src/core/filters'
import {
  addCondition,
  asSaved,
  changesView,
  filterBy,
  type ListAddress,
  listInput,
  readListState,
  removeCondition,
  searchFor,
  showView,
  toggleSort,
  toPage,
  writeListState,
} from '../../src/core/list-state'
import example from '../fixtures/example.config.json' with { type: 'json' }

// What a list shows, as its address carries it (src/core/list-state.ts): the
// CRM's rules for a filtered list, with no page to draw it.

const { objects } = spoolConfigSchema.parse(example)
const known = { objects, objectKey: 'deals' }

describe('a list address', () => {
  test('an empty address is the view as saved, on its first page', () => {
    expect(readListState({})).toEqual({
      view: undefined,
      q: undefined,
      page: 1,
      filters: undefined,
      sort: undefined,
    })

    expect(writeListState(readListState({}))).toEqual({})
  })

  test('what an address says is read, and written back as it was', () => {
    const address: ListAddress = {
      view: 'open',
      q: 'acme',
      page: 3,
      f: [[{ field: 'stage', op: 'in', value: ['won'] }]],
      s: [{ field: 'value', dir: 'desc' }],
    }

    const state = readListState(address, known)

    expect(state.page).toBe(3)
    expect(state.filters).toEqual([[{ field: 'stage', op: 'in', value: ['won'] }]])
    expect(writeListState(state)).toEqual(address)
  })

  test('an address that does not parse shows the view as saved', () => {
    expect(
      readListState({ page: -4, f: 'everything', s: [{ field: 'value', dir: 'up' }] }),
    ).toEqual(readListState({}))

    expect(readListState('nonsense')).toEqual(readListState({}))
  })

  test('with the config, a filter or sort the object does not have is dropped', () => {
    const state = readListState(
      {
        f: [
          [
            { field: 'stage', op: 'in', value: ['won'] },
            { field: 'nothing', op: 'eq', value: 'x' },
          ],
        ],
        s: [
          { field: 'nothing', dir: 'asc' },
          { field: 'value', dir: 'desc' },
        ],
      },
      known,
    )

    expect(state.filters).toEqual([[{ field: 'stage', op: 'in', value: ['won'] }]])
    expect(state.sort).toEqual([{ field: 'value', dir: 'desc' }])
  })

  test('without the config, only an operator there is not is dropped', () => {
    const state = readListState({
      f: [
        [
          { field: 'anything', op: 'eq', value: 'x' },
          { field: 'stage', op: 'resembles', value: 'won' },
        ],
      ],
    })

    expect(state.filters).toEqual([[{ field: 'anything', op: 'eq', value: 'x' }]])
  })

  test('the input for records.list says what the state does', () => {
    expect(listInput('deals', readListState({ view: 'open', q: 'acme', page: 2 }))).toEqual({
      objectKey: 'deals',
      viewId: 'open',
      q: 'acme',
      page: 2,
      filters: undefined,
      sort: undefined,
    })
  })
})

describe('changes to a list', () => {
  const onThree = readListState({ page: 3, q: 'acme' })

  test('everything but turning the page goes back to the first page', () => {
    expect(toPage(onThree, 4).page).toBe(4)
    expect(toPage(onThree, 0).page).toBe(1)
    expect(searchFor(onThree, 'globex')).toMatchObject({ q: 'globex', page: 1 })
    expect(searchFor(onThree, '  ').q).toBeUndefined()
    expect(toggleSort(onThree, 'value').page).toBe(1)
    expect(filterBy(onThree, []).page).toBe(1)
  })

  test('another view is shown as it was saved', () => {
    const filtered = filterBy(onThree, [[{ field: 'stage', op: 'in', value: ['won'] }]])

    expect(showView(filtered, 'mine')).toEqual({
      view: 'mine',
      q: 'acme',
      page: 1,
      filters: undefined,
      sort: undefined,
    })
  })

  test('a condition is added to the first group, to a group that is named, or as a new one', () => {
    const won = { field: 'stage', op: 'in', value: ['won'] } satisfies Condition
    const big = { field: 'value', op: 'gt', value: 1000 } satisfies Condition
    const lost = { field: 'stage', op: 'in', value: ['lost'] } satisfies Condition

    const one = addCondition(readListState({}), won)
    const two = addCondition(one, big)
    const either = addCondition(two, lost, { group: 1 })

    expect(one.filters).toEqual([[won]])
    expect(two.filters).toEqual([[won, big]])
    expect(either.filters).toEqual([[won, big], [lost]])
  })

  test('a condition is added to the filters of the view when the address carries none', () => {
    const won = { field: 'stage', op: 'in', value: ['won'] } satisfies Condition
    const big = { field: 'value', op: 'gt', value: 1000 } satisfies Condition

    expect(addCondition(readListState({}), big, { from: [[won]] }).filters).toEqual([[won, big]])
  })

  test('a condition is taken out, and a group left empty goes with it', () => {
    const won = { field: 'stage', op: 'in', value: ['won'] } satisfies Condition
    const lost = { field: 'stage', op: 'in', value: ['lost'] } satisfies Condition
    const state = filterBy(readListState({}), [[won], [lost]])

    expect(removeCondition(state, { group: 0, index: 0 }).filters).toEqual([[lost]])

    // Taking the last one out shows everything, which is not the view as saved.
    expect(
      removeCondition(readListState({}), { group: 0, index: 0 }, { from: [[won]] }).filters,
    ).toEqual([])
  })

  test('a heading sorts ascending, then descending, then not at all', () => {
    const up = toggleSort(readListState({}), 'value')
    const down = toggleSort(up, 'value')
    const none = toggleSort(down, 'value')

    expect(up.sort).toEqual([{ field: 'value', dir: 'asc' }])
    expect(down.sort).toEqual([{ field: 'value', dir: 'desc' }])
    expect(none.sort).toEqual([])

    // From the sort of the view, when the address carries none.
    expect(
      toggleSort(readListState({}), 'value', { from: [{ field: 'value', dir: 'asc' }] }).sort,
    ).toEqual([{ field: 'value', dir: 'desc' }])
  })

  test('going back to the view as saved keeps the search', () => {
    const changed = toggleSort(searchFor(readListState({}), 'acme'), 'value')

    expect(changesView(changed)).toBe(true)
    expect(asSaved(changed)).toMatchObject({ q: 'acme', filters: undefined, sort: undefined })
    expect(changesView(asSaved(changed))).toBe(false)
  })
})
