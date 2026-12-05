import { describe, expect, test } from 'bun:test'

import { generatePrisma } from '../../src/core/codegen'
import { spoolConfigSchema } from '../../src/core/config-schema'
import { cleanFilters, operatorsFor } from '../../src/core/filters'
import { pageReach } from '../../src/core/reach'
import { objectAccess, roleReach, usesObjectAccess } from '../../src/core/roles'
import {
  appendAudit,
  auditLine,
  conditionsHold,
  conflictMessage,
  describeConditions,
  fieldEditable,
  rulesFor,
  sameValue,
} from '../../src/core/rules'
import { objectTables } from '../../src/server/store/objects'
import { schemaSql } from '../../src/server/store/schema-sql'
import rulesConfig from '../fixtures/rules.config.json' with { type: 'json' }

const cfg = spoolConfigSchema.parse(rulesConfig)
const obj = (key: string) => cfg.objects[key]!

describe('the condition language', () => {
  test('equals, empty and not empty, all of a list', () => {
    const closeouts = obj('closeouts')

    expect(
      conditionsHold(closeouts, { field: 'status', equals: 'submitted' }, { status: 'submitted' }),
    ).toBe(true)

    expect(
      conditionsHold(closeouts, { field: 'status', equals: 'submitted' }, { status: 'draft' }),
    ).toBe(false)

    expect(conditionsHold(closeouts, { field: 'job', empty: true }, { jobId: null })).toBe(true)
    expect(conditionsHold(closeouts, { field: 'job', empty: false }, { jobId: 'a' })).toBe(true)

    expect(
      conditionsHold(
        closeouts,
        [
          { field: 'status', equals: 'submitted' },
          { field: 'job', empty: false },
        ],
        {
          status: 'submitted',
          jobId: null,
        },
      ),
    ).toBe(false)
  })

  test('one of several, none of them (empty is none), and groups any of which hold', () => {
    const closeouts = obj('closeouts')
    const oneOf = { field: 'status', in: ['draft', 'submitted'] } as const
    const noneOf = { field: 'status', notIn: ['submitted'] } as const

    expect(conditionsHold(closeouts, oneOf, { status: 'draft' })).toBe(true)
    expect(conditionsHold(closeouts, oneOf, { status: null })).toBe(false)
    expect(conditionsHold(closeouts, noneOf, { status: 'draft' })).toBe(true)
    expect(conditionsHold(closeouts, noneOf, { status: null })).toBe(true)
    expect(conditionsHold(closeouts, noneOf, { status: 'submitted' })).toBe(false)

    // Reviewed, or submitted with a job.
    const either = {
      anyOf: [
        { field: 'reviewed', equals: true },
        [
          { field: 'status', equals: 'submitted' },
          { field: 'job', empty: false },
        ],
      ],
    } as const

    expect(conditionsHold(closeouts, either, { reviewed: true })).toBe(true)
    expect(conditionsHold(closeouts, either, { status: 'submitted', jobId: 'j' })).toBe(true)
    expect(conditionsHold(closeouts, either, { status: 'submitted', jobId: null })).toBe(false)

    expect(conditionsHold(closeouts, [noneOf, either], { status: 'draft', reviewed: true })).toBe(
      true,
    )

    expect(describeConditions(closeouts, [noneOf, either])).toBe(
      'Status is none of submitted and either Reviewed is true or (Status is submitted and Job is filled in)',
    )
  })

  test('the database says the same: one of, none of, and any of in a partial index', () => {
    const changed = spoolConfigSchema.parse({
      ...rulesConfig,
      objects: {
        ...rulesConfig.objects,
        closeouts: {
          ...rulesConfig.objects.closeouts,
          unique: [
            {
              name: 'oneOpen',
              fields: ['job'],
              where: [
                { field: 'status', notIn: ['submitted'] },
                {
                  anyOf: [
                    { field: 'reviewed', equals: false },
                    { field: 'title', in: ['a', 'b'] },
                  ],
                },
              ],
            },
          ],
        },
      },
    })

    const sql = schemaSql([objectTables(changed)['closeouts']!]).join('\n')

    expect(sql).toContain(
      `("job_id") WHERE ("status" IS NULL OR "status" NOT IN ('submitted')) AND ("reviewed" = false OR "title" IN ('a', 'b'))`,
    )

    expect(generatePrisma(changed).schema).toContain(
      `where: sql\`("status" IS NULL OR "status" NOT IN ('submitted')) AND ("reviewed" = false OR "title" IN ('a', 'b'))\``,
    )
  })

  test('the config checks every value one of several names', () => {
    const issues = spoolConfigSchema
      .safeParse({
        ...rulesConfig,
        objects: {
          ...rulesConfig.objects,
          closeouts: {
            ...rulesConfig.objects.closeouts,
            lock: { when: { field: 'status', in: ['submitted', 'filed'] } },
          },
        },
      })
      .error?.issues.map((issue) => issue.message)

    expect(issues).toEqual(['"filed" is not an option of status'])
  })

  test('values compare as a record holds them', () => {
    expect(sameValue('5', 5)).toBe(true)
    expect(sameValue('12.00', 12)).toBe(true)
    expect(sameValue('', null)).toBe(true)
    expect(sameValue(new Date('2026-12-01T10:00:00Z'), '2026-12-01T10:00:00.000Z')).toBe(true)
    expect(sameValue('a', 'b')).toBe(false)
  })
})

describe('uniqueness rules', () => {
  test('apply only to records their condition picks out, with every field filled in', () => {
    const visits = obj('visits')
    expect(rulesFor(visits, { member: 'Sam', jobId: 'j', checkedOutAt: null })).toHaveLength(1)

    expect(rulesFor(visits, { member: 'Sam', jobId: 'j', checkedOutAt: new Date() })).toHaveLength(
      0,
    )

    expect(rulesFor(visits, { member: 'Sam', jobId: null, checkedOutAt: null })).toHaveLength(0)
  })

  test("say the config's message, or one made from the rule", () => {
    expect(conflictMessage(obj('jobs'), obj('jobs').unique![0]!)).toBe(
      'That job number is already in use.',
    )

    expect(conflictMessage(obj('visits'), obj('visits').unique![0]!)).toBe(
      'Another visit (of those where Checked Out At is empty) already has these Member and Job.',
    )
  })

  test('PGlite makes a partial unique index; its name changes when the rule does', () => {
    const tables = objectTables(cfg)
    const sql = schemaSql([tables['visits']!, tables['closeouts']!, tables['jobs']!]).join('\n')

    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "visits_oneOpenVisit_\w+" ON "public"."visits" \("member", "job_id"\) WHERE "checked_out_at" IS NULL/,
    )

    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "closeouts_oneSubmittedCloseout_\w+" ON "public"."closeouts" \("job_id"\) WHERE "status" = 'submitted'/,
    )

    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "jobs_oneJobPerNumber_\w+" ON "public"."jobs" \("job_number"\);/,
    )

    const changed = spoolConfigSchema.parse({
      ...rulesConfig,
      objects: {
        ...rulesConfig.objects,
        visits: {
          ...rulesConfig.objects.visits,
          unique: [
            {
              name: 'oneOpenVisit',
              fields: ['member'],
              where: { field: 'checkedOutAt', empty: true },
            },
          ],
        },
      },
    })

    const before = /"(visits_oneOpenVisit_\w+)"/.exec(sql)?.[1]

    const after = /"(visits_oneOpenVisit_\w+)"/.exec(
      schemaSql([objectTables(changed)['visits']!]).join('\n'),
    )?.[1]

    expect(before).toBeDefined()
    expect(after).not.toBe(before)
  })

  test('Prisma gets the same index, with the same WHERE (what `db:push` and `db:plan` apply to Postgres)', () => {
    const { schema } = generatePrisma(cfg)

    expect(schema).toContain(
      '@@index([member, jobId], unique: true, where: sql`"checked_out_at" IS NULL`, name: "visits_oneOpenVisit")',
    )

    expect(schema).toContain(
      '@@index([jobId], unique: true, where: sql`"status" = \'submitted\'`, name: "closeouts_oneSubmittedCloseout")',
    )

    expect(schema).toContain('@@index([jobNumber], unique: true, name: "jobs_oneJobPerNumber")')
  })

  test('`spools gen` warns of an object with untrusted fields and a title that isn’t marked', () => {
    const { warnings } = generatePrisma(cfg)
    const untitled = warnings.filter((warning) => warning.includes('untrusted fields'))

    // Jobs are titled by `name`, not marked; messages are titled by their untrusted `body`.
    expect(untitled).toHaveLength(1)
    expect(untitled[0]).toStartWith('jobs has untrusted fields (notes) but its title "name"')
  })

  test('a config that uses no rule makes the schema it always did', () => {
    const plain = spoolConfigSchema.parse({
      ...rulesConfig,
      objects: { crews: rulesConfig.objects.crews },
      roles: undefined,
      assistant: undefined,
    })

    expect(generatePrisma(plain).schema).not.toContain('unique: true')
  })
})

describe('what a person may edit', () => {
  test('readonly never; immutable when the record is made; a lock but its exceptions; append-only on create only', () => {
    expect(fieldEditable(obj('jobs'), 'messageCount', undefined)).toBe(false)
    expect(fieldEditable(obj('jobs'), 'jobNumber', undefined)).toBe(true)
    expect(fieldEditable(obj('jobs'), 'jobNumber', { jobNumber: 'J-1' })).toBe(false)
    expect(fieldEditable(obj('closeouts'), 'title', { status: 'draft' })).toBe(true)
    expect(fieldEditable(obj('closeouts'), 'title', { status: 'submitted' })).toBe(false)
    expect(fieldEditable(obj('closeouts'), 'reviewed', { status: 'submitted' })).toBe(true)
    expect(fieldEditable(obj('messages'), 'body', undefined)).toBe(true)
    expect(fieldEditable(obj('messages'), 'body', { body: 'x' })).toBe(false)
  })
})

describe('audit trails', () => {
  test('a line says who, when, before and after; the oldest lines go first when it grows long', () => {
    const line = auditLine({
      label: 'Hours',
      who: 'Pat',
      at: new Date('2026-12-01T09:30:00Z'),
      before: '4',
      after: '',
    })

    expect(line).toBe('2026-12-01 09:30 Pat changed Hours: 4 → (empty)')
    expect(appendAudit('a\nb', ['c'])).toBe('a\nb\nc')
    expect(appendAudit('aaaa\nbbbb', ['cccc'], 10)).toBe('bbbb\ncccc')
  })
})

describe('the config refuses rules it cannot keep', () => {
  const refused = (patch: (raw: typeof rulesConfig) => unknown) => {
    const result = spoolConfigSchema.safeParse(patch(structuredClone(rulesConfig)))
    return result.success ? [] : result.error.issues.map((i) => i.message)
  }

  test('unknown fields, encrypted fields, a value that is not an option, a note that is not text', () => {
    expect(
      refused((raw) => ({
        ...raw,
        objects: { ...raw.objects, jobs: { ...raw.objects.jobs, unique: [{ fields: ['nope'] }] } },
      })),
    ).toContain('"nope" is not a field of jobs with a value of its own')

    expect(
      refused((raw) => ({
        ...raw,
        objects: {
          ...raw.objects,
          closeouts: {
            ...raw.objects.closeouts,
            lock: { when: { field: 'status', equals: 'nope' } },
          },
        },
      })),
    ).toContain('"nope" is not an option of status')

    expect(
      refused((raw) => ({
        ...raw,
        objects: {
          ...raw.objects,
          visits: {
            ...raw.objects.visits,
            fields: {
              ...raw.objects.visits.fields,
              hours: { type: 'number', audit: { note: 'member' } },
            },
          },
        },
      })),
    ).toContain('"member" must be a readonly field: a trail anyone could write is no trail')

    expect(
      refused((raw) => ({
        ...raw,
        objects: {
          ...raw.objects,
          visits: {
            ...raw.objects.visits,
            fields: {
              ...raw.objects.visits.fields,
              hours: { type: 'number', audit: { note: 'timeNote' } },
            },
          },
        },
      })).length,
    ).toBe(0)

    expect(
      refused((raw) => ({
        ...raw,
        objects: {
          ...raw.objects,
          visits: {
            ...raw.objects.visits,
            fields: {
              ...raw.objects.visits.fields,
              hours: { type: 'number', audit: { note: 'checkedOutAt' } },
            },
          },
        },
      })),
    ).toContain('"checkedOutAt" must be another text or long text field on visits')

    expect(refused((raw) => ({ ...raw, assistant: { deny: ['nope'] } }))).toContain(
      'unknown object "nope"',
    )

    expect(
      refused((raw) => ({ ...raw, roles: { x: { label: 'X', access: { deny: ['nope'] } } } })),
    ).toContain('unknown object "nope"')
  })
})

describe('role access', () => {
  test('is off without any `access` key, and a front end’s team page reads each role', () => {
    expect(usesObjectAccess(cfg)).toBe(true)
    expect(usesObjectAccess({ roles: { a: { label: 'A' } } })).toBe(false)
    expect(roleReach(cfg.roles!['designer']!, 'ledger')).toBe('hidden')
    expect(roleReach(cfg.roles!['designer']!, 'jobs')).toBe('reads')
    expect(roleReach(cfg.roles!['office']!, 'jobs')).toBe('edits')
  })

  test('access.default is for someone who holds no role', () => {
    const keys = Object.keys(cfg.objects)

    const withDefault = {
      ...cfg,
      access: { ...cfg.access, default: { deny: ['ledger'], readOnly: [] } },
    }

    expect(objectAccess(withDefault, [], keys)).toEqual({ hidden: ['ledger'], readOnly: [] })
    expect(objectAccess(withDefault, ['office'], keys)).toBeNull()
  })
})

describe('date-time filters to the minute', () => {
  test('are offered on date-and-time fields only, and clean to a whole number of minutes', () => {
    const visits = obj('visits')
    expect(operatorsFor(visits.fields['checkedOutAt']!)).toContain('newerThanMinutes')

    expect(operatorsFor({ type: 'date', required: false, searchable: false })).not.toContain(
      'olderThanMinutes',
    )

    expect(
      cleanFilters(cfg.objects, 'visits', [
        { field: 'checkedOutAt', op: 'olderThanMinutes', value: 90.5 },
      ]),
    ).toEqual([[{ field: 'checkedOutAt', op: 'olderThanMinutes', value: 90 }]])
  })
})

describe('what a page offers', () => {
  test('no input for a field a rule keeps from people, and no change to an object a role only reads', () => {
    const reach = pageReach(
      null,
      { objects: {} },
      { hidden: ['ledger'], readOnly: ['jobs'] },
      cfg.objects,
    )

    expect(reach.field('jobs', 'messageCount', undefined)).toBe(false)
    expect(reach.field('closeouts', 'title', { status: 'submitted' })).toBe(false)
    expect(reach.field('closeouts', 'reviewed', { status: 'submitted' })).toBe(true)
    expect(reach.record('jobs', { id: 'x' })).toBe(false)
    expect(reach.record('ledger', null)).toBe(false)
    expect(reach.record('crews', { id: 'x' })).toBe(true)
  })
})
