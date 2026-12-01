import { describe, expect, test } from 'bun:test'

import { toPublicConfig } from '../../src/crm/config'
import { crmConfigSchema } from '../../src/crm/config-schema'
import { portalColumns, portalOriginsVariable } from '../../src/crm/portals'
import {
  PORTALS_ADDRESS_OPT_OUT,
  PORTALS_ADDRESS_OPT_OUT_VALUE,
  portalAddressCheck,
  trustedHops,
} from '../../src/server/portals'
import { Auth, type AuthAdapter } from '../../src/server/runtime/auth'
import { defineSpool, spool } from '../../src/server/spool'
import { PORTAL_DECISIONS } from '../../src/server/store/portal'
import { SCOPE_DECISIONS } from '../../src/server/store/scope'
import fixture from '../fixtures/portal.config.json' with { type: 'json' }

// What crm.config.json may say about portals, and what start-up refuses.

type Json = Record<string, any>

const changed = (change: (config: Json) => void) => {
  const copy: Json = structuredClone(fixture)
  change(copy)
  const result = crmConfigSchema.safeParse(copy)
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
}

describe('the config', () => {
  test('accepts the fixture', () => {
    expect(changed(() => undefined)).toEqual([])
  })

  test('refuses an unknown object or field', () => {
    expect(
      changed((c) => {
        c.portals.crew.objects.invoices = { read: ['total'] }
        c.portals.crew.objects.jobs.read.push('budget')
        c.portals.crew.objects.jobs.update.push('createdBy')
      }),
    ).toEqual([
      'portals.crew.objects.jobs.read.5: unknown field "budget" on jobs',
      'portals.crew.objects.jobs.update.1: unknown field "createdBy" on jobs',
      'portals.crew.objects.invoices: unknown object "invoices"',
    ])
  })

  test('refuses an encrypted field in `read` unless it is acknowledged', () => {
    expect(
      changed((c) => {
        c.portals.crew.objects.clients.read.push('taxNumber')
      }),
    ).toEqual([
      'portals.crew.objects.clients.read.2: "taxNumber" is encrypted: name it in "allowEncrypted" too if members are really to read it',
    ])

    expect(
      changed((c) => {
        c.portals.crew.objects.clients.read.push('taxNumber')
        c.portals.crew.objects.clients.allowEncrypted = ['taxNumber']
      }),
    ).toEqual([])

    expect(
      changed((c) => {
        c.portals.crew.objects.clients.allowEncrypted = ['name']
      }),
    ).toEqual([
      'portals.crew.objects.clients.allowEncrypted.0: "name" must be an encrypted field named in "read"',
    ])
  })

  test('refuses a login that is not plain text, and any portal writing who may sign in', () => {
    expect(
      changed((c) => {
        c.portals.crew.members.login = 'active'
      }),
    ).toEqual([
      'portals.crew.members.login: "active" must be a text field of crews, not encrypted: it holds the sign-in provider\'s user id, and members are found by it',
    ])

    expect(
      changed((c) => {
        c.portals.crew.objects.crews.update = ['login', 'active']
      }),
    ).toEqual([
      'portals.crew.objects.crews.update: "login" says who may sign in to the portal "crew": no portal may write it',
      'portals.crew.objects.crews.update: "active" says who may sign in to the portal "crew": no portal may write it',
    ])
  })

  test('refuses a roster that is not an object, an `active` that is not a boolean, and a `relations` field', () => {
    expect(
      changed((c) => {
        c.portals.crew.members.active = 'name'
        c.portals.crew.objects.jobs.read.push('tags')
      }),
    ).toEqual([
      'portals.crew.members.active: "name" must be a boolean field of crews',
      'portals.crew.objects.jobs.read.5: "tags" holds many records, which a portal can\'t reach yet',
    ])

    expect(
      changed((c) => {
        c.portals.crew.members.object = 'teams'
      }),
    ).toEqual(['portals.crew.members.object: unknown object "teams"'])
  })

  test('refuses a folder that is not one of the record’s', () => {
    expect(
      changed((c) => {
        c.portals.crew.objects.jobs.files.folders = ['Invoices']
      }),
    ).toEqual([
      'portals.crew.objects.jobs.files.folders.0: "Invoices" is not one of jobs\'s record folders (its "files.folders")',
    ])
  })

  test('makes every object say which records members reach, and ties them to the member soundly', () => {
    expect(
      changed((c) => {
        delete c.portals.crew.objects.clients.rows
      }),
    ).toEqual([
      'portals.crew.objects.clients.rows: say which clients records members reach: "rows": "all" for every one, or { "member": "<relation to crews>" } for their own',
    ])

    expect(
      changed((c) => {
        c.portals.crew.objects.jobs.rows = { member: 'client' }
        c.portals.crew.objects.notices.rows = { through: 'missing', member: 'crew' }

        c.portals.crew.objects.logs.rows = {
          member: 'crew',
          unless: { field: 'nothing', equals: 1 },
        }

        c.portals.crew.objects.checkins.update.push('crew')
      }),
    ).toEqual([
      'portals.crew.objects.jobs.rows.member: "client" must be a relation field to crews (the portal\'s roster) on jobs',
      'portals.crew.objects.logs.rows.unless.0: "nothing" is not a field of logs a condition can be about',
      'portals.crew.objects.notices.rows.through: "missing" must be a relation field of notices',
      'portals.crew.objects.checkins.update.5: "crew" says whose a checkins record is (the portal "crew"\'s "rows"): members can\'t change it',
    ])

    expect(
      changed((c) => {
        c.portals.crew.objects.clients.rows = {}
      }),
    ).toEqual([
      'portals.crew.objects.clients.rows: say which records: "member", "through", "where" or "unless", or "all" for every record',
    ])
  })

  test('reaches through a relation to whatever the member reads there, one hop only', () => {
    // A log line of any job in the member's reach, whatever the job's own rule is.
    expect(
      changed((c) => {
        c.portals.crew.objects.logs.rows = { through: 'job' }
        c.portals.crew.objects.logs.create = ['note', 'job']
      }),
    ).toEqual([])

    // To an object the portal doesn't read, or through two relations, it reaches nothing: refused.
    expect(
      changed((c) => {
        c.portals.crew.objects.logs.rows = { through: 'job' }
        c.portals.crew.objects.logs.create = ['note', 'job']
        c.portals.crew.objects.payments = { rows: { through: 'job' }, read: ['reference'] }
        c.portals.crew.objects.jobs.rows = { through: 'client' }
        c.portals.crew.objects.jobs.update = []
      }),
    ).toEqual([
      'portals.crew.objects.logs.rows.through: "job" leads to jobs, whose own "rows" go "through" again: a reach goes through one relation at most',
      'portals.crew.objects.payments.rows.through: "job" leads to jobs, whose own "rows" go "through" again: a reach goes through one relation at most',
    ])

    expect(
      changed((c) => {
        c.portals.crew.objects.logs.rows = { through: 'job' }
        c.portals.crew.objects.logs.create = ['note', 'job']
        delete c.portals.crew.objects.jobs
      }),
    ).toEqual([
      'portals.crew.objects.logs.rows.through: "job" leads to jobs, which members of this portal don\'t read: name jobs in the portal with its own "rows" and "read"',
    ])
  })

  test('says a rule to read and one to write, each checked, and the write rule pinned too', () => {
    expect(
      changed((c) => {
        c.portals.crew.objects.logs.rows = {
          read: { through: 'job' },
          write: { member: 'crew', where: { field: 'nothing', empty: true } },
        }
      }),
    ).toEqual([
      'portals.crew.objects.logs.rows.write.where.0: "nothing" is not a field of logs a condition can be about',
    ])

    // What the write rule ties a record by is no member's to change either.
    expect(
      changed((c) => {
        c.portals.crew.objects.logs.rows = { read: 'all', write: { member: 'crew' } }
        c.portals.crew.objects.logs.update = ['crew']
      }),
    ).toEqual([
      'portals.crew.objects.logs.update.0: "crew" says whose a logs record is (the portal "crew"\'s "rows"): members can\'t change it',
    ])
  })

  test('takes one of several values, none of them, and groups any of which hold', () => {
    expect(
      changed((c) => {
        c.portals.crew.objects.jobs.rows = {
          member: 'crew',
          where: [
            { field: 'stage', notIn: ['done', 'onSite'] },
            { anyOf: [{ field: 'title', empty: false }, [{ field: 'amount', in: [1, 2] }]] },
          ],
        }
      }),
    ).toEqual([])

    expect(
      changed((c) => {
        c.portals.crew.objects.jobs.rows = {
          member: 'crew',
          where: { anyOf: [{ field: 'stage', in: [] }] },
        }
      }),
    ).toHaveLength(2)
  })

  test('lets no portal write a field any portal’s row rule hangs on', () => {
    // Re-pointing a job's crew would hand its notices (reached through the job) to another crew.
    expect(
      changed((c) => {
        c.portals.crew.objects.jobs = { rows: 'all', read: ['title', 'crew'], update: ['crew'] }
      }),
    ).toEqual([
      'portals.crew.objects.jobs.update.0: "crew" says whose the notices records of a jobs record are (the portal "crew"\'s "rows"): members can\'t change it',
    ])

    // Another portal can neither set nor change what ties a record to a member, or what a rule reads.
    expect(
      changed((c) => {
        c.portals.crew.objects.jobs.rows = {
          member: 'crew',
          unless: { field: 'stage', equals: 'done' },
        }

        c.portals.office = {
          label: 'Office',
          members: { object: 'crews', login: 'login' },
          objects: {
            jobs: {
              rows: 'all',
              read: ['title'],
              create: ['title', 'crew', 'stage'],
              update: ['stage'],
            },
          },
        }
      }),
    ).toEqual([
      'portals.office.objects.jobs.create.1: "crew" says whose a jobs record is (the portal "crew"\'s "rows"): members can\'t set it',
      'portals.office.objects.jobs.create.2: "stage" decides which jobs records the portal "crew" reaches: members can\'t set it',
      'portals.office.objects.jobs.update.0: "stage" decides which jobs records the portal "crew" reaches: members can\'t change it',
      'portals.office.objects.jobs.create.1: "crew" says whose the notices records of a jobs record are (the portal "crew"\'s "rows"): members can\'t set it',
    ])

    // A portal sets its own rule's field on a new record (to the member): that stays allowed.
    expect(changed(() => undefined)).toEqual([])
  })

  test('a shared pool (conditions, no member tie) can’t be emptied by one member: its portal writes no condition field', () => {
    expect(
      changed((c) => {
        c.portals.crew.objects.jobs = {
          rows: { unless: { field: 'stage', equals: 'done' } },
          read: ['title', 'stage'],
          update: ['stage'],
        }
      }),
    ).toEqual([
      `portals.crew.objects.jobs.update.0: "stage" decides which jobs records every member of the portal "crew" reaches, and its "rows" ties no record to a member, so one member writing it would take records out of every other member's reach: members can't change it`,
    ])

    // With a tie, a member closes only their own records: allowed.
    expect(
      changed((c) => {
        c.portals.crew.objects.jobs = {
          rows: { member: 'crew', unless: { field: 'stage', equals: 'done' } },
          read: ['title', 'stage', 'crew'],
          update: ['stage'],
        }
      }),
    ).toEqual([])
  })

  test('never reaches the browser', () => {
    expect(Object.keys(toPublicConfig(crmConfigSchema.parse(fixture)))).not.toContain('portals')
  })
})

describe('columns', () => {
  const config = crmConfigSchema.parse(fixture)

  test('a relation is its id column, and every readable object gives id and its times', () => {
    const jobs = portalColumns(config, 'crew', 'jobs')

    expect([...(jobs?.read ?? [])].toSorted()).toEqual(
      [
        'clientId',
        'createdAt',
        'crewId',
        'id',
        'siteNotes',
        'stage',
        'title',
        'updatedAt',
      ].toSorted(),
    )

    expect([...(jobs?.update ?? [])]).toEqual(['stage'])
    expect(jobs?.create).toBeNull()

    expect([...(portalColumns(config, 'crew', 'logs')?.create ?? [])]).toEqual([
      'note',
      'jobId',
      'crewId',
    ])
  })

  test('an object the portal leaves out, or reads nothing of, reads nothing', () => {
    expect(portalColumns(config, 'crew', 'payments')).toBeNull()
    const copy: Json = structuredClone(fixture)
    copy.portals.crew.objects.payments = { rows: 'all', read: [], create: ['reference'] }
    const parsed = crmConfigSchema.parse(copy)
    expect(portalColumns(parsed, 'crew', 'payments')?.read.size).toBe(0)
  })

  test('the origins variable is named after the portal', () => {
    expect(portalOriginsVariable('crew')).toBe('PORTAL_CREW_ORIGINS')
    expect(portalOriginsVariable('fieldCrew')).toBe('PORTAL_FIELD_CREW_ORIGINS')
  })
})

describe('start-up without a caller address', () => {
  const production = { NODE_ENV: 'production' }

  test('TRUST_PROXY is digits, 1 to 10, and anything else is no address', () => {
    expect([' 2 ', '1', '10'].map(trustedHops)).toEqual([2, 1, 10])

    for (const value of [undefined, '', '0', '11', '1abc', '-1', '1e1', '1.5', 'yes', '0x1']) {
      expect(trustedHops(value)).toBe(0)
    }

    // A mistyped value is no address, so the server refuses to start rather than trust it.
    expect(portalAddressCheck(true, { ...production, TRUST_PROXY: '1abc' })).toHaveProperty(
      'refuse',
    )
  })

  test('a production server with portals and no TRUST_PROXY refuses to start, saying what to set', () => {
    const check = portalAddressCheck(true, production)
    expect(check && 'refuse' in check ? check.refuse : '').toContain('Set TRUST_PROXY')

    expect(check && 'refuse' in check ? check.refuse : '').toContain(
      `${PORTALS_ADDRESS_OPT_OUT}=${PORTALS_ADDRESS_OPT_OUT_VALUE}`,
    )

    // So does one with no NODE_ENV at all, or a TRUST_PROXY that isn't a whole number above 0.
    expect(portalAddressCheck(true, {})).toHaveProperty('refuse')
    expect(portalAddressCheck(true, { ...production, TRUST_PROXY: 'yes' })).toHaveProperty('refuse')
    expect(portalAddressCheck(true, { ...production, TRUST_PROXY: '0' })).toHaveProperty('refuse')
  })

  test('starts with TRUST_PROXY, with no portals, in development, or when the app says the platform limits callers', () => {
    expect(portalAddressCheck(true, { ...production, TRUST_PROXY: '1' })).toBeNull()
    expect(portalAddressCheck(false, production)).toBeNull()
    expect(portalAddressCheck(true, { NODE_ENV: 'test' })).toBeNull()

    const opted = portalAddressCheck(true, {
      ...production,
      [PORTALS_ADDRESS_OPT_OUT]: PORTALS_ADDRESS_OPT_OUT_VALUE,
    })

    // Said at start, not silently.
    expect(opted && 'note' in opted ? opted.note : '').toContain('platform in front')
  })
})

describe('start-up', () => {
  test('refuses portals with an auth adapter that can’t check a token', () => {
    const current = spool()

    const noTokens: AuthAdapter = {
      id: 'none',
      label: 'A sign-in without tokens',
      session: async () => null,
      layer: Auth.layerTest([]),
    }

    try {
      expect(() =>
        defineSpool({ crm: fixture, auth: noTokens, database: current.database }),
      ).toThrow("can't check one")
    } finally {
      defineSpool({ ...current, crm: current.config })
    }
  })
})

test('the portal guard says what it does with every store method, as the scope guard does', () => {
  expect(Object.keys(PORTAL_DECISIONS).toSorted()).toEqual(Object.keys(SCOPE_DECISIONS).toSorted())
})

describe('a roster’s login and active fields', () => {
  test('must be marked readonly: who a sign-in is is the server’s own code’s to write', () => {
    expect(
      changed((c) => {
        delete c.objects.crews.fields.login.readonly
        delete c.objects.crews.fields.active.readonly
      }),
    ).toEqual([
      'portals.crew.members.login: "login" of crews says who may sign in to the portal "crew": mark it "readonly", so only the server\'s own code writes it (no teammate, role, import or the assistant\'s tools)',
      'portals.crew.members.active: "active" of crews says who may sign in to the portal "crew": mark it "readonly", so only the server\'s own code writes it (no teammate, role, import or the assistant\'s tools)',
    ])
  })
})
