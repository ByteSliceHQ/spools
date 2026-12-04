import { describe, expect, test } from 'bun:test'

import { crmConfigSchema } from '../../src/crm/config-schema'
import {
  layoutText,
  MAX_LAYOUT_CHARS,
  orderNav,
  pageLayout,
  pagesFor,
  recordLayoutFor,
} from '../../src/crm/layouts'
import { checkLayout, checkLayouts, kitLibrary, layoutPrompt } from '../../src/crm/openui/check'
import { formatDay, formatMoney, kitGroups, kitSpecs, ROOT } from '../../src/crm/openui/specs'
import { stepAt, stepSchema, summarise, summaryProblem } from '../../src/crm/openui/summary'
import { layoutToolNames } from '../../src/crm/openui/tools'
import { type Where, whereFilters, whereQuestions, whereSchema } from '../../src/crm/openui/where'
import example from '../fixtures/example.config.json' with { type: 'json' }

// Layouts (`ui` in crm.config.json, docs/layouts.md): the config's checks, who is
// shown which, the kit's contract, what `spools ui check` says of a layout, and
// how a `records` tool's `where` becomes the CRM's filters, what the `summary`
// tool makes of the records it read, and where records stand on a line of steps.

type Json = Record<string, any>

const STORY = [
  'root = Page([header, Stages(deal.record, "stage"), Card([Fields(deal.record, ["value", "closeDate"])], "Deal")])',
  'deal = Query("record", {object: "deals", id: $id}, {record: {}, activities: [], tasks: [], notes: [], related: {}})',
  'header = RecordHeader(deal.record, ["value"])',
]

const withUi = (change: (config: Json) => void = () => undefined) => {
  const copy: Json = structuredClone(example)
  copy.roles = { sales: { label: 'Sales' }, office: { label: 'Office' } }

  copy.ui = {
    pages: {
      today: { label: 'Today', icon: 'home', layout: 'root = Page([Heading("Today")])' },
      money: { label: 'Money', roles: ['office'], layout: ['root = Page([Heading("Money")])'] },
      hidden: { label: 'Hidden', nav: false, layout: 'root = Page([])' },
    },
    records: { deals: { roles: ['sales'], layout: STORY } },
  }

  change(copy)
  return copy
}

const problems = (config: Json) => {
  const result = crmConfigSchema.safeParse(config)
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
}

const parsed = (config: Json = withUi()) => crmConfigSchema.parse(config)

describe('the config', () => {
  test('takes layouts as text or as lines', () => {
    expect(problems(withUi())).toEqual([])
    expect(layoutText(parsed().ui?.records?.deals?.layout ?? '')).toBe(STORY.join('\n'))
  })

  test('a config without `ui` is as it was', () => {
    expect(problems(structuredClone(example))).toEqual([])
    expect(crmConfigSchema.parse(structuredClone(example)).ui).toBeUndefined()
  })

  test('refuses a record layout for an object the Spool has not', () => {
    const config = withUi((c) => {
      c.ui.records.invoices = { layout: 'root = Page([])' }
    })

    expect(problems(config)).toEqual([
      'ui.records.invoices: "invoices" is not an object in this config',
    ])
  })

  test('refuses a role nobody defined', () => {
    const config = withUi((c) => {
      c.ui.pages.money.roles = ['owner']
    })

    expect(problems(config)).toEqual([
      'ui.pages.money.roles.0: "owner" is not a role in this config',
    ])
  })

  test('refuses a layout with no root, and one too long', () => {
    const config = withUi((c) => {
      c.ui.pages.today.layout = 'header = Heading("Today")'

      c.ui.pages.money.layout = Array.from(
        { length: 20 },
        () => `root = Page([])${' '.repeat(3900)}`,
      )
    })

    expect(problems(config)).toEqual([
      'ui.pages.today.layout: a layout defines `root`: start with `root = Page([...])`',
      `ui.pages.money.layout: a layout is at most ${MAX_LAYOUT_CHARS.toLocaleString('en')} characters`,
    ])
  })

  test('with pages, no object may be called "pages": its list would be at their address', () => {
    const config = withUi((c) => {
      c.objects.pages = {
        label: 'Page',
        labelPlural: 'Pages',
        titleField: 'name',
        fields: { name: { type: 'text' } },
      }
    })

    expect(problems(config).some((line) => line.startsWith('objects.pages'))).toBe(true)
  })
})

describe('who is shown what', () => {
  test('the sidebar lists the pages for the roles someone holds, in order', () => {
    const config = parsed()
    expect(pagesFor(config, []).map((p) => p.key)).toEqual(['today'])
    expect(pagesFor(config, ['office']).map((p) => p.key)).toEqual(['today', 'money'])
    expect(pagesFor(config, ['sales'])).toEqual([{ key: 'today', label: 'Today', icon: 'home' }])
  })

  test('the sidebar is in the order `ui.nav` gives, the rest after it, without what it hides', () => {
    const items = ['home', 'tasks', 'notes', 'pages.today', 'entry.queue'].map((id) => ({ id }))

    const config = withUi((c) => {
      c.ui.nav = { order: ['home', 'pages.today', 'entry.queue'], hide: ['notes'] }
    })

    expect(orderNav(config, items).map((item) => item.id)).toEqual([
      'home',
      'pages.today',
      'entry.queue',
      'tasks',
    ])

    // Without `ui.nav` nothing moves; a link someone isn't shown is simply not there to order.
    expect(orderNav(withUi(), items)).toEqual(items)

    expect(orderNav(config, [{ id: 'tasks' }, { id: 'home' }]).map((item) => item.id)).toEqual([
      'home',
      'tasks',
    ])
  })

  test('`ui.nav` names links that exist, each once', () => {
    const bad = (nav: Json) =>
      crmConfigSchema.safeParse(
        withUi((c) => {
          c.ui.nav = nav
        }),
      )

    expect(bad({ order: ['home', 'pages.today', 'entry.queue', 'team'] }).success).toBe(true)
    expect(bad({ order: ['pages.nowhere'] }).success).toBe(false)
    expect(bad({ order: ['dashboard'] }).success).toBe(false)
    expect(bad({ hide: ['tasks', 'tasks'] }).success).toBe(false)
  })

  test('Home links go to a path in the CRM and nowhere else', () => {
    const home = (links: Json[]) =>
      crmConfigSchema.safeParse({ ...withUi(), home: { links } }).success

    expect(home([{ label: 'Today', to: '/pages/today', icon: 'home' }])).toBe(true)
    expect(home([{ label: 'Elsewhere', to: 'https://example.com' }])).toBe(false)
    expect(home([{ label: 'Elsewhere', to: '//example.com' }])).toBe(false)
  })

  test('a page left out of the sidebar still has its layout', () => {
    expect(pageLayout(parsed(), 'hidden')).toBe('root = Page([])')
    expect(pageLayout(parsed(), 'nowhere')).toBeNull()
  })

  test('a record layout is for its roles; everyone else keeps the classic page', () => {
    const config = parsed()
    expect(recordLayoutFor(config, 'deals', ['sales'])).toBe(STORY.join('\n'))
    expect(recordLayoutFor(config, 'deals', ['office'])).toBeNull()
    expect(recordLayoutFor(config, 'deals', [])).toBeNull()
    expect(recordLayoutFor(config, 'contacts', ['sales'])).toBeNull()
  })

  test("a record layout without roles is everyone's", () => {
    const config = parsed(
      withUi((c) => {
        delete c.ui.records.deals.roles
      }),
    )

    expect(recordLayoutFor(config, 'deals', [])).toBe(STORY.join('\n'))
  })
})

describe('the kit', () => {
  test('every component is in exactly one group of the prompt, under its own name', () => {
    const grouped: string[] = kitGroups.flatMap((group) => group.components)
    expect([...grouped].sort()).toEqual(Object.keys(kitSpecs).sort())
    expect(new Set(grouped).size).toBe(grouped.length)

    for (const [key, spec] of Object.entries(kitSpecs)) {
      expect(spec.name).toBe(key)
    }
  })

  test('the root is a component, and the library knows them all', () => {
    expect(Object.keys(kitSpecs)).toContain(ROOT)
    expect(Object.keys(kitLibrary.components).sort()).toEqual(Object.keys(kitSpecs).sort())
  })

  test('money and days read as the CRM writes them', () => {
    expect(formatMoney(12400)).toBe('$12,400')
    expect(formatMoney('1250.50')).toBe('$1,250.50')
    expect(formatMoney(null)).toBe('')
    expect(formatMoney('soon')).toBe('')
    expect(formatDay('2026-12-03')).toBe('Dec 3, 2026')
    expect(formatDay('2026-01-01T00:30:00.000Z')).toBe('Jan 1, 2026')
    expect(formatDay(null)).toBe('')
  })
})

describe('checking a layout', () => {
  test('a layout that draws has nothing wrong with it', () => {
    expect(checkLayout(STORY)).toEqual([])
  })

  test('says what is used and never defined, and which tool is not one', () => {
    const found = checkLayout([
      'root = Page([missing, Heading("Deals")])',
      'deals = Query("everything", {}, {rows: []})',
    ])

    expect(found).toEqual([
      { severity: 'error', message: '`missing` is used but never defined' },
      {
        severity: 'error',
        message: `"everything" is not a tool. The tools are: ${layoutToolNames.join(', ')}`,
        statement: 'deals',
      },
    ])
  })

  test("a component the kit has not is the app's own, unless strict", () => {
    const layout = 'root = Page([CrewThread("job")])'
    expect(checkLayout(layout).map((p) => p.severity)).toEqual(['note'])
    expect(checkLayout(layout, { strict: true }).map((p) => p.severity)).toEqual(['error'])
  })

  test('a Query may not name a tool that changes the CRM: it runs whenever the page draws', () => {
    const problems = checkLayout([
      'root = Page([Text(made.id)])',
      'made = Query("create_record", {object: "deals", values: {}}, {id: ""})',
    ])

    expect(problems).toEqual([expect.objectContaining({ severity: 'error', statement: 'made' })])
    expect(problems[0]?.message).toContain('Mutation("create_record"')
  })

  test('nothing to draw is an error', () => {
    expect(checkLayout('header = Heading("x")').some((p) => p.severity === 'error')).toBe(true)
  })

  test('every layout of a config, by where it is', () => {
    expect(checkLayouts(parsed()).map((layout) => layout.path)).toEqual([
      'ui.pages.today',
      'ui.pages.money',
      'ui.pages.hidden',
      'ui.records.deals',
    ])

    expect(checkLayouts(parsed()).flatMap((layout) => layout.problems)).toEqual([])
    expect(checkLayouts(crmConfigSchema.parse(structuredClone(example)))).toEqual([])
  })

  test("the prompt names the kit, the tools and this Spool's fields", () => {
    const prompt = layoutPrompt(parsed())

    for (const name of [
      ...Object.keys(kitSpecs),
      ...layoutToolNames,
      '@Navigate',
      '@Alert',
      '@Money',
    ]) {
      expect(prompt).toContain(name)
    }

    expect(prompt).toContain('deals ("Deals", title field `title`)')
    expect(prompt).toContain('stage: select (')
    expect(prompt).toContain('Its roles: sales, office')
  })
})

describe('where', () => {
  const { deals, contacts } = parsed().objects

  const where = (value: Where | undefined, obj = deals) =>
    whereFilters(obj ?? { fields: {} }, value)

  test('each kind of field is asked in its own way', () => {
    expect(
      where({ stage: ['won', 'lost'], owner: '@me', value: 5000, closeDate: '2026-12-03' }),
    ).toEqual([
      [
        { field: 'stage', op: 'in', value: ['won', 'lost'] },
        { field: 'owner', op: 'in', value: ['@me'] },
        { field: 'value', op: 'eq', value: 5000 },
        { field: 'closeDate', op: 'on', value: '2026-12-03' },
      ],
    ])

    expect(where({ name: 'Ada' }, contacts)).toEqual([[{ field: 'name', op: 'is', value: 'Ada' }]])
  })

  test('a relation is matched by id, and null asks for the empty', () => {
    expect(where({ company: 'c1', contact: null })).toEqual([
      [
        { field: 'company', op: 'in', value: ['c1'] },
        { field: 'contact', op: 'empty' },
      ],
    ])
  })

  test('what asks nothing is left out', () => {
    expect(where(undefined)).toEqual([])
    expect(where({ nothing: 'x', stage: [], value: 'much' })).toEqual([])
  })

  test('only values a field can be asked to equal are a `where`', () => {
    expect(
      whereSchema.safeParse({ stage: ['won'], value: 1, done: true, owner: null }).success,
    ).toBe(true)

    expect(whereSchema.safeParse('stage = won').success).toBe(false)
    expect(whereSchema.safeParse({ stage: { not: 'won' } }).success).toBe(false)
  })

  test("a field takes one of the list filters' questions in place of a value", () => {
    const asked: Where = {
      closeDate: { op: 'inNext', value: 30 },
      stage: { op: 'notIn', value: ['won', 'lost'] },
      company: { op: 'notEmpty' },
    }

    expect(whereSchema.safeParse(asked).success).toBe(true)

    expect(where(asked)).toEqual([
      [
        { field: 'closeDate', op: 'inNext', value: 30 },
        { field: 'stage', op: 'notIn', value: ['won', 'lost'] },
        { field: 'company', op: 'notEmpty' },
      ],
    ])

    expect(whereQuestions({ ...asked, owner: '@me' }).map((q) => q.field)).toEqual([
      'closeDate',
      'stage',
      'company',
    ])
  })

  test('a word that is no operator asks nothing, and is known to have been asked', () => {
    expect(where({ stage: { op: 'resembles', value: 'won' } })).toEqual([])

    expect(whereQuestions({ stage: { op: 'resembles', value: 'won' } })).toEqual([
      { field: 'stage', op: 'resembles' },
    ])
  })
})

describe('a summary', () => {
  const { deals } = parsed().objects
  const obj = deals ?? { titleField: 'title', fields: {} }

  const rows = [
    { id: 'a', title: 'A', stage: 'proposal', value: '300.00', owner: 'u1', companyId: 'c1' },
    { id: 'b', title: 'B', stage: 'proposal', value: 200, owner: 'u2', companyId: null },
    { id: 'c', title: 'C', stage: 'won', value: '100', owner: 'u1', companyId: 'c1' },
    { id: 'd', title: 'D', stage: null, value: null, owner: null, companyId: null },
  ].map((row) => ({ ...row, company: row.companyId ? { id: row.companyId, name: 'Acme' } : null }))

  test('a select is its options in order, empty ones too, each counted and added up', () => {
    const summary = summarise(obj, rows, { by: 'stage', sum: 'value' })

    expect(summary.groups.map((g) => [g.value, g.label, g.count, g.sum])).toEqual([
      ['discovery', 'Discovery', 0, 0],
      ['proposal', 'Proposal', 2, 500],
      ['negotiation', 'Negotiation', 0, 0],
      ['won', 'Won', 1, 100],
      ['lost', 'Lost', 0, 0],
      [null, 'None', 1, 0],
    ])

    expect(summary.groups[1]?.color).toBe('blue')
    expect(summary).toMatchObject({ count: 4, sum: 600 })
  })

  test("the weighted sum is by each option's probability", () => {
    const summary = summarise(obj, rows, { by: 'stage', sum: 'value' })
    expect(summary.groups.find((g) => g.value === 'proposal')?.weighted).toBe(200)
    expect(summary.weighted).toBe(300)
    expect(summarise(obj, rows, { by: 'owner', sum: 'value' }).weighted).toBeNull()
  })

  test('only the options `where` names, when it names some', () => {
    const summary = summarise(obj, rows.slice(0, 3), {
      by: 'stage',
      only: ['won', 'proposal', 'negotiation'],
    })

    expect(summary.groups.map((g) => g.value)).toEqual(['proposal', 'negotiation', 'won'])
  })

  test('each group brings its largest few records', () => {
    const summary = summarise(obj, rows, { by: 'stage', sum: 'value', top: 1 })
    expect(summary.groups.find((g) => g.value === 'proposal')?.rows.map((r) => r.id)).toEqual(['a'])

    expect(summarise(obj, rows, { by: 'stage' }).groups.every((g) => g.rows.length === 0)).toBe(
      true,
    )

    expect(summarise(obj, rows, { by: 'stage', top: 999 }).groups[1]?.rows).toHaveLength(2)
  })

  test('a teammate is a name, a related record its title, largest first and the empty last', () => {
    const byOwner = summarise(obj, rows, {
      by: 'owner',
      sum: 'value',
      names: new Map([['u1', 'Ada']]),
    })

    expect(byOwner.groups.map((g) => [g.value, g.label, g.sum])).toEqual([
      ['u1', 'Ada', 400],
      ['u2', 'Someone no longer here', 200],
      [null, 'None', 0],
    ])

    const byCompany = summarise(obj, rows, { by: 'company', relatedTitle: 'name' })

    expect(byCompany.groups.map((g) => [g.value, g.label, g.count])).toEqual([
      ['c1', 'Acme', 2],
      [null, 'None', 2],
    ])
  })

  test('without `by` there are the totals and no groups', () => {
    expect(summarise(obj, rows, { sum: 'value' })).toEqual({
      groups: [],
      count: 4,
      sum: 600,
      weighted: null,
    })
  })

  test("says which field it can't group or add up by", () => {
    expect(summaryProblem(obj, 'deals', { by: 'stage', sum: 'value' })).toBeNull()
    expect(summaryProblem(obj, 'deals', { by: 'colour' })).toBe('"colour" is not a field of deals')
    expect(summaryProblem(obj, 'deals', { by: 'closeDate' })).toContain('"closeDate" is a date')
    expect(summaryProblem(obj, 'deals', { sum: 'stage' })).toContain('"stage" is a select')
  })
})

describe('a line of steps', () => {
  const steps = [
    { label: 'Lead', on: { 'deals.stage': ['discovery'] } },
    { label: 'Proposal', on: { 'deals.stage': ['proposal', 'negotiation'] } },
    { label: 'Contract', on: { 'deals.stage': 'won', 'jobs.stage': ['signed'] } },
    { label: 'Install', on: { 'jobs.stage': ['installing'] } },
    { label: 'Paid', on: { 'jobs.stage': ['complete'] } },
  ].map((step) => stepSchema.parse(step))

  const stops = {
    'deals.stage': { lost: 'This deal was lost.' },
    'jobs.stage': { cancelled: 'This job was cancelled.' },
  }

  const deal = (stage: string) => ({ _object: 'deals', id: 'd1', stage })
  const job = (stage: string) => ({ _object: 'jobs', id: 'j1', stage })

  test('a record is on the step that names its value', () => {
    expect(stepAt(steps, [deal('negotiation')], stops)).toEqual({
      at: 1,
      complete: false,
      stopped: null,
    })
  })

  test('the last record on the line says where things stand', () => {
    expect(stepAt(steps, [deal('won'), job('installing')], stops).at).toBe(3)
    // A job that is on no step yet leaves the deal's word standing.
    expect(stepAt(steps, [deal('won'), job('drafted')], stops).at).toBe(2)
  })

  test('the last step reached is the whole line done', () => {
    expect(stepAt(steps, [deal('won'), job('complete')], stops)).toEqual({
      at: 4,
      complete: true,
      stopped: null,
    })
  })

  test('a stop ends it where the records before it had got to', () => {
    expect(stepAt(steps, [deal('lost')], stops)).toEqual({
      at: -1,
      complete: false,
      stopped: 'This deal was lost.',
    })

    expect(stepAt(steps, [deal('won'), job('cancelled')], stops)).toEqual({
      at: 2,
      complete: false,
      stopped: 'This job was cancelled.',
    })
  })

  test('no records, or none the steps name, is nowhere', () => {
    expect(stepAt(steps, [], stops).at).toBe(-1)
    expect(stepAt(steps, [{ _object: 'contacts', id: 'c1', stage: 'won' }]).at).toBe(-1)
  })
})

describe('checking a layout that summarises', () => {
  test('the summary tool and its components draw', () => {
    expect(
      checkLayout([
        'root = Page([Row([Stat("Open", open.count, @Money(open.sum), "number", "/deals")]), Stats(open.groups, "sum", "currency"), Funnel(open.groups, "deals", "currency", ["closeDate"], true), line])',
        'open = Query("summary", {object: "deals", by: "stage", sum: "value", where: {owner: "@me", closeDate: {op: "inNext", value: 30}}, top: 5, fields: ["closeDate"]}, {groups: [], count: 0, sum: 0})',
        'deal = Query("record", {object: "deals", id: $id}, {record: {}})',
        'line = Steps([{label: "Lead", on: {"deals.stage": ["discovery"]}}, {label: "Won", on: {"deals.stage": ["won"]}}], [deal.record], {"deals.stage": {lost: "Lost."}})',
      ]),
    ).toEqual([])
  })
})
