import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { devAuth } from '../../src/adapters/auth/dev/server'
import { defineModule, moduleTable, type ObjectInput } from '../../src/crm/modules'
import { objectAccess } from '../../src/crm/roles'
import { asPerson } from '../../src/server/object-access'
import { uniqueViolations } from '../../src/server/record-rules'
import * as records from '../../src/server/records'
import { disposeRuntime } from '../../src/server/runtime/app'
import { Conflict, Invalid } from '../../src/server/runtime/errors'
import * as service from '../../src/server/service'
import { changedSince } from '../../src/server/signals'
import { crmConfig, defineSpool, ModuleConflict, type Spool, spool } from '../../src/server/spool'
import { createdAt, id, text } from '../../src/server/store/table'
import { ChangeSignal, TeamRole } from '../../src/server/store/tables'
import { db, failure, installStandIns, run } from '../../src/testing/run'
import { type FixtureStore, OPENING, openFixtureStore } from '../support/fixture-store'

// Modules meet record rules, role access and change signals: a module's part of the config
// carries every new key, composed and clash-checked like the rest; a rule on a field a module
// adds to the app's object holds; `spools rules` reads the composed config; and a module's
// private tables are its own, out of reach of rules, access and signals. On the store
// TEST_STORE names (`_module_rules` on Postgres, its indexes made by Prisma).

const object = (label: string, fields: ObjectInput['fields'], title = 'name'): ObjectInput => ({
  label,
  labelPlural: `${label}s`,
  titleField: title,
  fields,
  views: [{ id: 'all', label: 'All', type: 'table', columns: [title] }],
})

const app = {
  version: 1,
  app: { name: 'Module rules' },
  access: { allowedDomains: ['example.com'] },
  objects: { jobs: object('Job', { name: { type: 'text', required: true } }) },
  assistant: { deny: ['jobs'] },
} as const

/** The module's own bookkeeping: never a CRM record. */
const Ledger = moduleTable('fieldOps', {
  model: 'Entry',
  name: 'entries',
  columns: { id: id(), createdAt: createdAt(), code: text() },
})

const fieldOps = defineModule({
  name: 'fieldOps',
  label: 'Field operations',
  tables: [Ledger],
  config: {
    objects: {
      visits: {
        ...object(
          'Visit',
          {
            member: { type: 'text', required: true, immutable: true },
            job: { type: 'relation', to: 'jobs' },
            out: { type: 'datetime' },
            hours: { type: 'number', audit: { note: 'trail' } },
            trail: { type: 'longtext', readonly: true },
            note: { type: 'text', untrusted: true },
            closed: { type: 'boolean' },
          },
          'member',
        ),
        unique: [
          { name: 'oneOpenVisit', fields: ['member', 'job'], where: { field: 'out', empty: true } },
        ],
        lock: { when: { field: 'closed', equals: true }, except: [] },
        signals: { also: ['job'] },
      },
      messages: {
        ...object('Message', { body: { type: 'text', required: true } }, 'body'),
        appendOnly: true,
      },
    },
    // A field on the app's object, with a flag and a uniqueness rule over it.
    extend: {
      jobs: {
        fields: { jobNumber: { type: 'text', immutable: true } },
        unique: [{ name: 'oneJobPerNumber', fields: ['jobNumber'], message: 'Job number taken.' }],
      },
    },
    roles: { crewLead: { label: 'Crew lead', access: { deny: ['messages'], readOnly: ['jobs'] } } },
    assistant: { deny: ['messages'] },
  },
})

const person = { id: 'user_pat', email: 'pat@example.com', name: 'Pat' }
let before: Spool
let opened: FixtureStore

beforeAll(async () => {
  before = spool()

  opened = await openFixtureStore('module_rules', {
    crm: app,
    auth: devAuth(),
    modules: [fieldOps],
  })

  await installStandIns({})
}, OPENING)

afterAll(async () => {
  defineSpool({ ...before, crm: before.config })
  await disposeRuntime()
  await opened.close()
})

describe('a module carries every new key', () => {
  test('composed: rules, signals, flags, role access and assistant.deny', () => {
    const cfg = crmConfig()
    expect(cfg.objects['visits']?.unique?.[0]?.name).toBe('oneOpenVisit')
    expect(cfg.objects['visits']?.lock?.when).toEqual({ field: 'closed', equals: true })
    expect(cfg.objects['visits']?.signals).toEqual({ also: ['job'] })
    expect(cfg.objects['messages']?.appendOnly).toBe(true)
    expect(cfg.objects['jobs']?.fields['jobNumber']?.immutable).toBe(true)
    expect(cfg.objects['jobs']?.unique?.map((r) => r.name)).toEqual(['oneJobPerNumber'])
    expect(cfg.roles?.['crewLead']?.access).toEqual({ deny: ['messages'], readOnly: ['jobs'] })
    expect(cfg.assistant?.deny?.toSorted()).toEqual(['jobs', 'messages'])

    expect(objectAccess(cfg, ['crewLead'], Object.keys(cfg.objects))).toEqual({
      hidden: ['messages'],
      readOnly: ['jobs'],
    })
  })

  test('a rule another contributor already named on the object is refused, naming both', () => {
    const again = defineModule({
      name: 'again',
      label: 'Again',
      config: { extend: { jobs: { unique: [{ name: 'oneJobPerNumber', fields: ['name'] }] } } },
    })

    let problems: readonly string[] = []

    try {
      defineSpool({
        crm: app,
        auth: devAuth(),
        database: opened.adapter,
        modules: [fieldOps, again],
      })
    } catch (error) {
      problems = error instanceof ModuleConflict ? error.problems : [String(error)]
    }

    expect(problems).toEqual([
      'objects.jobs.unique.oneJobPerNumber is defined by module "fieldOps" and by module "again". Only one of them can be used',
    ])

    // The Spool the tests run on is still the one with one module.
    defineSpool({ crm: app, auth: devAuth(), database: opened.adapter, modules: [fieldOps] })
  })
})

describe('the rules hold', () => {
  test("on a field a module adds to the app's object, and on the module's own objects", async () => {
    const job = await run(service.createRecord('jobs', { name: 'A', jobNumber: 'N-1' }, person))

    const taken = await failure(
      service.createRecord('jobs', { name: 'B', jobNumber: 'N-1' }, person),
    )

    expect(taken).toBeInstanceOf(Conflict)
    expect(taken.message).toBe('Job number taken.')

    expect(
      await failure(service.updateRecord('jobs', job.id, { jobNumber: 'N-2' }, person)),
    ).toBeInstanceOf(Invalid)

    const visit = await run(
      service.createRecord('visits', { member: 'Ann', jobId: job.id, hours: 1 }, person),
    )

    expect(
      await failure(service.createRecord('visits', { member: 'Ann', jobId: job.id }, person)),
    ).toBeInstanceOf(Conflict)

    const changed = await run(service.updateRecord('visits', visit.id, { hours: 2 }, person))
    expect(String(changed?.['trail'])).toMatch(/Pat changed Hours: 1 → 2$/)

    const message = await run(service.createRecord('messages', { body: 'hi' }, person))

    expect(
      await failure(service.updateRecord('messages', message.id, { body: 'x' }, person)),
    ).toBeInstanceOf(Invalid)
  })

  test("a module's role access holds for the people who hold it", async () => {
    await db.insert(TeamRole, { email: 'lead@example.com', role: 'crewLead' })
    const lead = { id: 'user_lead', email: 'lead@example.com', name: 'Lead' }
    const denied = await failure(asPerson(lead)(records.listRecords({ objectKey: 'messages' })))
    expect(denied._tag).toBe('NotFound')
  })

  test('`spools rules` reads the composed config', async () => {
    expect(await run(uniqueViolations())).toEqual([])
  })
})

describe("a module's private tables", () => {
  test('are untouched by rules, role access and signals', async () => {
    const marks = async () => (await db.find(ChangeSignal, {})).length
    const before = await marks()

    // The same value twice is no clash: no rule is the table's, and no mark is made for it.
    await db.insert(Ledger, { code: 'same' })
    await db.insert(Ledger, { code: 'same' })

    expect(await marks()).toBe(before)
    expect((await db.find(Ledger, {})).length).toBe(2)

    // And a change to a module's own object signals like any other.
    const { token } = await run(changedSince(['visits']))
    await run(service.createRecord('visits', { member: 'Signal' }, person))
    expect((await run(changedSince(['visits'], token))).changed).toEqual(['visits'])
  })
})
