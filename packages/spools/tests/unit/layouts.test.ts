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
import { layoutToolNames } from '../../src/crm/openui/tools'
import { type Where, whereFilters, whereSchema } from '../../src/crm/openui/where'
import example from '../fixtures/example.config.json' with { type: 'json' }

// Layouts (`ui` in crm.config.json, docs/layouts.md): the config's checks, who is
// shown which, the kit's contract, what `spools ui check` says of a layout, and
// how a `records` tool's `where` becomes the CRM's filters.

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

    for (const name of [...Object.keys(kitSpecs), ...layoutToolNames, '@Navigate', '@Money']) {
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
})
