import { describe, expect, test } from 'bun:test'

import { heldRoles, isAdmin, roleHome } from '../../src/core/roles'

const config = {
  home: { pipeline: { owner: ['owner', 'designer'] } },
  roles: {
    sales: { label: 'Sales', home: { pipeline: { owner: 'owner', team: false } } },
    designer: { label: 'Designer', home: { pipeline: { owner: 'designer', team: false } } },
    office: { label: 'Office', home: { pipeline: false as const } },
    manager: { label: 'Manager', home: { pipeline: { team: true } } },
    helper: { label: 'Helper' },
  },
}

describe('the roles someone holds', () => {
  test('are the ones the config has, in its order', () => {
    expect(heldRoles(config, ['designer', 'gone', 'sales'])).toEqual(['sales', 'designer'])
    expect(heldRoles({}, ['sales'])).toEqual([])
  })

  test('an admin is named by email, whatever its case', () => {
    expect(isAdmin(['Boss@Example.com'], ' boss@example.com')).toBe(true)
    expect(isAdmin(['boss@example.com'], 'other@example.com')).toBe(false)
    expect(isAdmin([], 'boss@example.com')).toBe(false)
  })
})

describe('Home by role', () => {
  test('with no role, Home is as the config has it', () => {
    expect(roleHome(config, [])).toEqual({
      pipeline: { owners: ['owner', 'designer'], team: false },
    })
  })

  test("a role's records are the ones its owner field names", () => {
    expect(roleHome(config, ['sales']).pipeline).toEqual({ owners: ['owner'], team: false })
    expect(roleHome(config, ['designer']).pipeline).toEqual({ owners: ['designer'], team: false })
  })

  test("someone with two roles has the records of both, in the pipeline's order", () => {
    expect(roleHome(config, ['designer', 'sales']).pipeline).toEqual({
      owners: ['owner', 'designer'],
      team: false,
    })
  })

  test('a role that names no field counts every one, and one can be shown the team', () => {
    expect(roleHome(config, ['helper']).pipeline).toEqual({
      owners: ['owner', 'designer'],
      team: false,
    })

    expect(roleHome(config, ['manager']).pipeline?.team).toBe(true)
    expect(roleHome(config, ['manager', 'sales']).pipeline?.team).toBe(true)
  })

  test('a part of Home is left out only when every role held leaves it out', () => {
    expect(roleHome(config, ['office'])).toEqual({ pipeline: null })

    expect(roleHome(config, ['office', 'sales'])).toEqual({
      pipeline: { owners: ['owner'], team: false },
    })
  })

  test('there is nothing to show without a pipeline in the config', () => {
    expect(roleHome({ roles: config.roles }, ['sales'])).toEqual({ pipeline: null })
    expect(roleHome({}, [])).toEqual({ pipeline: null })
  })
})
