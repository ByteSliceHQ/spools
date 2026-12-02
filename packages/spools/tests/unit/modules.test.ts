import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { z } from 'zod'

import starter from '../../../../apps/starter/crm.config.json'
import { approvals } from '../../../../examples/modules/approvals/approvals.server'
import { devAuth } from '../../src/adapters/auth/dev/server'
import { pglite } from '../../src/adapters/database/pglite/server'
import { routeFile, routeProblems, routeStatus } from '../../src/cli/module-routes'
import { generatePrisma } from '../../src/crm/codegen'
import { crmConfigSchema } from '../../src/crm/config-schema'
import type { Extensions } from '../../src/crm/extensions'
import {
  type CodePath,
  type ConfigPathsOf,
  defineModule,
  defineModuleSettings,
  moduleTable,
  type ObjectInput,
  type SpoolModule,
} from '../../src/crm/modules'
import { duplicateKeys, panelsFor, shownEntries } from '../../src/crm/slots'
import { defineSpoolUi } from '../../src/crm/ui/slots'
import {
  defineSpool,
  ModuleConflict,
  type Spool,
  type SpoolOptions,
  spool,
  tableKeepersOf,
} from '../../src/server/spool'
import { createdAt, id, text } from '../../src/server/store/table'

/**
 * Modules: how their parts and the app's are put together (src/crm/compose.ts,
 * through `defineSpool`), what is refused, the order hooks run in, settings,
 * private tables, routes and slots. The database is not touched here; see
 * tests/integration/modules.test.ts for that.
 */

let before: Spool

beforeAll(() => {
  before = spool()
})

// Every test that defines a Spool leaves the preload file's in place.
afterAll(() => {
  defineSpool({ ...before, crm: before.config })
})

const base = {
  version: 1,
  app: { name: 'Test' },
  access: { allowedDomains: ['example.com'] },
  objects: {
    companies: {
      label: 'Company',
      labelPlural: 'Companies',
      titleField: 'name',
      fields: { name: { type: 'text', required: true } },
      views: [{ id: 'all', label: 'All', type: 'table', columns: ['name'] }],
    },
  },
} as const

const object = (title: string): ObjectInput => ({
  label: title,
  labelPlural: `${title}s`,
  titleField: 'name',
  fields: { name: { type: 'text', required: true } },
  views: [{ id: 'all', label: 'All', type: 'table', columns: ['name'] }],
})

const adapters = { auth: devAuth(), database: pglite() }

/** Defines a Spool from the base config (and more), with these modules. */
const define = <const M extends readonly SpoolModule[]>(
  options: Omit<SpoolOptions<M>, 'auth' | 'database' | 'crm'> & { crm?: object },
) => defineSpool({ crm: base, ...adapters, ...options })

/** The problems a Spool's definition is refused with, or [] when it isn't. */
const refusal = (run: () => unknown): string[] => {
  try {
    run()
    return []
  } catch (error) {
    if (error instanceof ModuleConflict) {
      return [...error.problems]
    }

    throw error
  }
}

const notes = defineModule({
  name: 'notesPlus',
  label: 'Notes plus',
  config: { objects: { memos: object('Memo') } },
})

const memosToo = defineModule({
  name: 'memosToo',
  label: 'Memos too',
  config: { objects: { memos: object('Other memo') } },
})

describe('a Spool with no modules', () => {
  test('has the config and extensions it was given, exactly as before', () => {
    const extensions: Extensions = { handlers: { go: async () => ({ message: 'ok' }) } }
    const made = defineSpool({ crm: starter, extensions, ...adapters })

    expect(made.config).toEqual(crmConfigSchema.parse(starter))
    expect(made.extensions).toBe(extensions)
    expect(made.installed).toEqual([])

    expect(generatePrisma(made.config, tableKeepersOf(made)).schema).toBe(
      generatePrisma(crmConfigSchema.parse(starter), [made.database]).schema,
    )
  })

  test('refuses settings for a module it does not use', () => {
    expect(refusal(() => define({ crm: { ...base, modules: { ghost: {} } } }))).toEqual([
      `crm.config.json has settings for module "ghost" (modules.ghost), which src/spool.server.ts doesn't list in "modules"`,
    ])
  })
})

describe('the config of modules and the app', () => {
  test("a module's objects come after the app's, and its automations before the app's", () => {
    const tracked = defineModule({
      name: 'tracked',
      label: 'Tracked',
      config: {
        objects: { visits: object('Visit') },
        automations: [{ on: 'visits.created', run: 'local:noted' }],
      },
      extensions: { handlers: { noted: async () => ({ message: 'noted' }) } },
    })

    const made = define({
      crm: { ...base, automations: [{ on: 'companies.created', run: 'local:noted' }] },
      modules: [tracked],
    })

    expect(Object.keys(made.config.objects)).toEqual(['companies', 'visits'])

    expect(made.config.automations.map((a) => a.on)).toEqual([
      'visits.created',
      'companies.created',
    ])
  })

  test('two modules with one object are refused, naming both', () => {
    expect(refusal(() => define({ modules: [notes, memosToo] }))).toEqual([
      'objects.memos is defined by module "notesPlus" and by module "memosToo". Only one of them can be used',
    ])
  })

  test('the app and a module with one object are refused, unless the app overrides it', () => {
    const crm = {
      ...base,
      objects: {
        ...base.objects,
        memos: { ...object('Note'), fields: { body: { type: 'text' } } },
      },
    }

    expect(refusal(() => define({ crm, modules: [notes] }))).toEqual([
      `objects.memos is defined by the app and by module "notesPlus". To use the app's, add "objects.memos" to overrides in src/spool.server.ts`,
    ])

    const made = define({ crm, modules: [notes], overrides: ['objects.memos'] })
    // The app's keys win; fields are merged, the module's first.
    expect(made.config.objects['memos']?.label).toBe('Note')
    expect(Object.keys(made.config.objects['memos']?.fields ?? {})).toEqual(['name', 'body'])
  })

  test('an override that names nothing a module contributes is refused', () => {
    // The compiler refuses this path for `notes`: typed as any module, it gets as far as the Spool.
    const modules: readonly SpoolModule[] = [notes]

    expect(refusal(() => define({ modules, overrides: ['objects.memoz'] }))).toEqual([
      `overrides names "objects.memoz", which the app doesn't define over any module's. Take it out`,
    ])
  })

  test('a module adds fields and actions to an object the app owns, and a clash is refused', () => {
    const tagged = defineModule({
      name: 'tagged',
      label: 'Tagged',
      config: {
        extend: {
          companies: {
            fields: { tier: { type: 'text' } },
            actions: [{ id: 'retier', label: 'Retier', run: 'local:retier' }],
          },
        },
      },
      extensions: { handlers: { retier: async () => ({ message: 'done' }) } },
    })

    const made = define({ modules: [tagged] })
    expect(Object.keys(made.config.objects['companies']?.fields ?? {})).toEqual(['name', 'tier'])
    expect(made.config.objects['companies']?.actions.map((a) => a.id)).toEqual(['retier'])

    const crm = {
      ...base,
      objects: {
        companies: {
          ...base.objects.companies,
          fields: { ...base.objects.companies.fields, tier: { type: 'number' } },
        },
      },
    }

    expect(refusal(() => define({ crm, modules: [tagged] }))).toEqual([
      `objects.companies.fields.tier is defined by the app and by module "tagged". To use the app's, add "objects.companies.fields.tier" to overrides in src/spool.server.ts`,
    ])

    // Overridden, the app's field stands and the module's is left out.
    const kept = define({ crm, modules: [tagged], overrides: ['objects.companies.fields.tier'] })
    expect(kept.config.objects['companies']?.fields['tier']?.type).toBe('number')

    const twice = defineModule({
      name: 'twice',
      label: 'Twice',
      config: { extend: { companies: { fields: { tier: { type: 'text' } } } } },
    })

    expect(refusal(() => define({ modules: [tagged, twice] }))).toEqual([
      'objects.companies.fields.tier is defined by module "tagged" and by module "twice". Only one of them can be used',
    ])
  })

  test('a module adds record page sections to an object it doesn’t own, over anyone’s fields', () => {
    const sectioned = defineModule({
      name: 'sectioned',
      label: 'Sectioned',
      config: {
        extend: {
          companies: {
            fields: { tier: { type: 'text' } },
            // Over the module's own field and the app's.
            sections: [{ key: 'grading', label: 'Grading', fields: ['tier'] }],
          },
        },
      },
    })

    // The app's own section, then the module's; a role names the module's.
    const crm = {
      ...base,
      objects: {
        companies: {
          ...base.objects.companies,
          fields: { ...base.objects.companies.fields, phone: { type: 'phone' } },
          sections: [{ key: 'contact', label: 'Contact', fields: ['phone'] }],
        },
      },
      roles: { office: { label: 'Office', record: { companies: { open: ['grading'] } } } },
    }

    const made = define({ crm, modules: [sectioned] })

    expect(made.config.objects['companies']?.sections?.map((section) => section.key)).toEqual([
      'contact',
      'grading',
    ])

    // A key the app's object has already is refused, naming both, unless the app overrides it.
    const clashing = defineModule({
      name: 'clashing',
      label: 'Clashing',
      config: {
        extend: {
          companies: { sections: [{ key: 'contact', label: 'Theirs', fields: ['phone'] }] },
        },
      },
    })

    const plain = { ...crm, roles: {} }

    expect(refusal(() => define({ crm: plain, modules: [clashing] }))).toEqual([
      `objects.companies.sections.contact is defined by the app and by module "clashing". To use the app's, add "objects.companies.sections.contact" to overrides in src/spool.server.ts`,
    ])

    const kept = define({
      crm: plain,
      modules: [clashing],
      overrides: ['objects.companies.sections.contact'],
    })

    expect(kept.config.objects['companies']?.sections?.[0]?.label).toBe('Contact')

    // A section naming a field nobody gives is refused on the composed config.
    const stray = defineModule({
      name: 'straySection',
      label: 'Stray section',
      config: {
        extend: { companies: { sections: [{ key: 'x', label: 'X', fields: ['nothing'] }] } },
      },
    })

    expect(() => define({ modules: [stray] })).toThrow(/unknown field .+nothing.+ on companies/)
  })

  test('a module that adds to an object nobody defines is refused', () => {
    const stray = defineModule({
      name: 'stray',
      label: 'Stray',
      config: { extend: { projects: { fields: { crew: { type: 'text' } } } } },
    })

    expect(refusal(() => define({ modules: [stray] }))).toEqual([
      'module "stray" adds to objects.projects, which neither the app nor any module defines',
    ])
  })

  test('a module can add to an object a later module defines', () => {
    const adds = defineModule({
      name: 'adds',
      label: 'Adds',
      config: { extend: { memos: { fields: { pinned: { type: 'boolean' } } } } },
    })

    const made = define({ modules: [adds, notes] })
    expect(Object.keys(made.config.objects['memos']?.fields ?? {})).toEqual(['name', 'pinned'])
  })

  test('roles and guides clash the same way', () => {
    const roles = defineModule({
      name: 'roles',
      label: 'Roles',
      config: {
        roles: { approver: { label: 'Approver' } },
        guides: { welcome: { title: 'Hello', steps: [{ title: 'Hi', body: 'There.' }] } },
      },
    })

    const crm = {
      ...base,
      roles: { approver: { label: 'Signer' } },
      guides: { welcome: false },
    }

    expect(refusal(() => define({ crm, modules: [roles] }))).toEqual([
      `roles.approver is defined by the app and by module "roles". To use the app's, add "roles.approver" to overrides in src/spool.server.ts`,
      `guides.welcome is defined by the app and by module "roles". To use the app's, add "guides.welcome" to overrides in src/spool.server.ts`,
    ])

    const made = define({ crm, modules: [roles], overrides: ['roles.approver', 'guides.welcome'] })
    expect(made.config.roles?.['approver']?.label).toBe('Signer')
    expect(made.config.guides['welcome']).toBe(false)
  })

  test('a module adds roles without making a Spool that had none grow a Team page by accident', () => {
    expect(define({ modules: [notes] }).config.roles).toBeUndefined()
  })

  test('the merged config is checked against the contract: a module may point at an object of the app', () => {
    const linked = defineModule({
      name: 'linked',
      label: 'Linked',
      config: {
        objects: {
          visits: {
            ...object('Visit'),
            fields: { name: { type: 'text' }, company: { type: 'relation', to: 'companies' } },
          },
        },
      },
    })

    expect(define({ modules: [linked] }).config.objects['visits']?.fields['company']?.type).toBe(
      'relation',
    )

    const broken = defineModule({
      name: 'broken',
      label: 'Broken',
      config: {
        objects: {
          visits: { ...object('Visit'), fields: { name: { type: 'relation', to: 'nowhere' } } },
        },
      },
    })

    expect(() => define({ modules: [broken] })).toThrow(z.ZodError)
  })

  test('a module listed twice is refused', () => {
    expect(refusal(() => define({ modules: [notes, notes] }))).toContain(
      'module "notesPlus" is listed twice in "modules"',
    )
  })
})

describe('settings', () => {
  test("are read from modules.<name>, checked by the module's schema, and handed to configure", () => {
    const made = define({
      crm: { ...starter, modules: { approvals: { object: 'deals' } } },
      modules: [approvals],
    })

    expect(approvals.settings?.read()).toEqual({ object: 'deals' })
    expect(Object.keys(made.config.objects['deals']?.fields ?? {})).toContain('approval')

    expect(made.config.objects['approvalRequests']?.fields['subject']).toMatchObject({
      type: 'relation',
      to: 'deals',
    })
  })

  test('settings the schema refuses are refused, naming the module', () => {
    const problems = refusal(() =>
      define({ crm: { ...starter, modules: { approvals: { object: 7 } } }, modules: [approvals] }),
    )

    expect(problems).toHaveLength(1)
    expect(problems[0]).toStartWith('crm.config.json modules.approvals: ')
  })

  test('settings of a module that takes none are refused', () => {
    expect(
      refusal(() =>
        define({ crm: { ...base, modules: { notesPlus: { x: 1 } } }, modules: [notes] }),
      ),
    ).toEqual(['crm.config.json has settings for module "notesPlus", which takes none'])
  })

  test("reading the settings of a module the Spool doesn't use throws", () => {
    define({ modules: [notes] })
    expect(() => approvals.settings?.read()).toThrow('"approvals" is not one of this Spool\'s')
  })

  test('a JSON Schema of the settings goes into crm.config.schema.json', () => {
    const settings = defineModuleSettings('sized', z.object({ size: z.number().default(3) }))

    expect(settings.jsonSchema()).toMatchObject({
      type: 'object',
      properties: { size: { type: 'number', default: 3 } },
    })
  })
})

describe('the code of modules and the app', () => {
  const run = async () => ({ message: 'ran' })

  test('a handler, a run-target kind or an integration two contributors give is refused', () => {
    const one = defineModule({
      name: 'one',
      label: 'One',
      extensions: { handlers: { go: run }, runTargets: { ping: { run } } },
    })

    const two = defineModule({
      name: 'two',
      label: 'Two',
      extensions: { handlers: { go: run }, runTargets: { ping: { run } } },
    })

    expect(refusal(() => define({ modules: [one, two] }))).toEqual([
      'handlers.go is defined by module "one" and by module "two". Only one of them can be used',
      'runTargets.ping is defined by module "one" and by module "two". Only one of them can be used',
    ])

    expect(
      refusal(() => define({ modules: [one], extensions: { handlers: { go: run } } })),
    ).toEqual([
      `handlers.go is defined by the app and by module "one". To use the app's, add "handlers.go" to overrides in src/spool.server.ts`,
    ])

    const own = async () => ({ message: 'the app' })

    const made = define({
      modules: [one],
      extensions: { handlers: { go: own } },
      overrides: ['handlers.go'],
    })

    expect(made.extensions.handlers?.['go']).toBe(own)
  })

  test('a module may not replace a built-in run-target kind, though the app still may', () => {
    const local = defineModule({
      name: 'local',
      label: 'Local',
      extensions: { runTargets: { local: { run } } },
    })

    expect(refusal(() => define({ modules: [local] }))).toEqual([
      `runTargets.local from module "local" would replace the framework's own`,
    ])
  })

  test("the email transport and the scope source are one contributor's", () => {
    const send = async () => ({ id: null, sent: true })

    const mailer = defineModule({
      name: 'mailer',
      label: 'Mailer',
      extensions: { email: { send } },
    })

    expect(refusal(() => define({ modules: [mailer], extensions: { email: { send } } }))).toEqual([
      `email is defined by the app and by module "mailer". To use the app's, add "email" to overrides in src/spool.server.ts`,
    ])

    expect(define({ modules: [mailer] }).extensions.email?.send).toBe(send)
  })
})

describe('integrations, networks and sources', () => {
  const provider = {
    label: 'Books',
    description: 'Invoices',
    clientId: 'BOOKS_CLIENT_ID',
    clientSecret: 'BOOKS_CLIENT_SECRET',
    authUrl: 'https://books.example.com/authorize',
    tokenUrl: 'https://books.example.com/token',
    scopes: ['read'],
    account: async () => 'acct',
  }

  const network = { label: 'Notices', limit: 280 }
  const grants = () => []

  const books = defineModule({
    name: 'books',
    label: 'Books',
    extensions: {
      integrations: { books: provider },
      marketing: { posts: { notices: network } },
      scopes: { grants },
      files: { location: () => 'Books' },
    },
  })

  test("a module's are the Spool's", () => {
    const made = define({ modules: [books] })
    expect(Object.keys(made.extensions.integrations ?? {})).toEqual(['books'])
    expect(made.extensions.marketing?.posts?.['notices']).toBe(network)
    expect(made.extensions.scopes?.grants).toBe(grants)
  })

  test('the same integration, network, scope source or file layout from the app is refused, naming the module', () => {
    const app: Extensions = {
      integrations: { books: provider },
      marketing: { posts: { notices: network } },
      scopes: { grants },
      files: { location: () => 'Mine' },
    }

    expect(refusal(() => define({ modules: [books], extensions: app }))).toEqual([
      `marketing.posts.notices is defined by the app and by module "books". To use the app's, add "marketing.posts.notices" to overrides in src/spool.server.ts`,
      `files.location is defined by the app and by module "books". To use the app's, add "files.location" to overrides in src/spool.server.ts`,
      `integrations.books is defined by the app and by module "books". To use the app's, add "integrations.books" to overrides in src/spool.server.ts`,
      `scopes is defined by the app and by module "books". To use the app's, add "scopes" to overrides in src/spool.server.ts`,
    ])

    const made = define({
      modules: [books],
      extensions: app,
      overrides: ['integrations.books', 'marketing.posts.notices', 'scopes', 'files.location'],
    })

    expect(
      made.extensions.files?.location?.({
        objectKey: 'x',
        record: { id: '1', createdAt: new Date(), updatedAt: new Date() },
      }),
    ).toBe('Mine')
  })
})

describe('hooks', () => {
  /** Modules whose hooks note when they run, and what they were handed. */
  const noting = (name: string, seen: string[], refuse = false) =>
    defineModule({
      name,
      label: name,
      extensions: {
        hooks: {
          beforeCreate: ({ values }) => {
            seen.push(`${name} saw ${String(values['name'])}`)

            if (refuse) {
              throw new Error(`${name} refuses`)
            }

            return { ...values, name: `${String(values['name'])}+${name}` }
          },
          afterCreate: () => {
            seen.push(`${name} after`)

            if (refuse) {
              throw new Error(`${name} failed after`)
            }
          },
        },
      },
    })

  const appHooks = (seen: string[]): Extensions => ({
    hooks: {
      beforeCreate: ({ values }) => {
        seen.push(`app saw ${String(values['name'])}`)
      },
      afterCreate: () => {
        seen.push('app after')
      },
    },
  })

  const event = { objectKey: 'companies', values: { name: 'Acme' }, actor: null }

  test('every before hook runs, modules in order then the app, each seeing what the last returned', async () => {
    const seen: string[] = []

    const made = define({
      modules: [noting('first', seen), noting('second', seen)],
      extensions: appHooks(seen),
    })

    const values = await made.extensions.hooks?.beforeCreate?.(event)

    expect(seen).toEqual(['first saw Acme', 'second saw Acme+first', 'app saw Acme+first+second'])
    // The app's hook returned nothing: the values stay as the last module left them.
    expect(values).toEqual({ name: 'Acme+first+second' })
  })

  test('a before hook that throws refuses the change, and the hooks after it do not run', async () => {
    const seen: string[] = []

    const made = define({
      modules: [noting('first', seen, true), noting('second', seen)],
      extensions: appHooks(seen),
    })

    await expect(made.extensions.hooks?.beforeCreate?.(event)).rejects.toThrow('first refuses')
    expect(seen).toEqual(['first saw Acme'])
  })

  test('every after hook runs even when one fails, and the first failure is what is reported', async () => {
    const seen: string[] = []

    const made = define({
      modules: [noting('first', seen, true), noting('second', seen)],
      extensions: appHooks(seen),
    })

    const record = { id: 'r1', createdAt: new Date(), updatedAt: new Date() }
    let failed = ''

    try {
      await made.extensions.hooks?.afterCreate?.({ objectKey: 'companies', record, actor: null })
    } catch (error) {
      failed = error instanceof Error ? error.message : ''
    }

    expect(seen).toEqual(['first after', 'second after', 'app after'])
    expect(failed).toBe('first failed after')
  })

  test('with no hooks anywhere there are none, as before', () => {
    expect(define({ modules: [notes] }).extensions.hooks).toBeUndefined()
  })
})

describe('private tables', () => {
  const Kept = moduleTable('keeper', {
    model: 'Entry',
    name: 'entries',
    columns: { id: id(), createdAt: createdAt(), body: text() },
  })

  test("are named after their module, so two modules can't collide", () => {
    expect(Kept.name).toBe('keeper_entries')
    expect(Kept.model).toBe('KeeperEntry')
    expect(Kept.module).toBe('keeper')
    expect(Kept.scope).toBeUndefined()
  })

  test('go into the schema with the rest', () => {
    const keeper = defineModule({ name: 'keeper', label: 'Keeper', tables: [Kept] })
    const made = define({ modules: [keeper] })

    expect(generatePrisma(made.config, tableKeepersOf(made)).schema).toContain(
      '@@map("keeper_entries")',
    )
  })

  test("a module can't list another module's table", () => {
    expect(() => defineModule({ name: 'thief', label: 'Thief', tables: [Kept] })).toThrow(
      'Module "thief" lists the table "keeper_entries", which is module "keeper"\'s.',
    )
  })

  test("a table whose name an object's table has is refused, naming both", () => {
    const keeper = defineModule({ name: 'keeper', label: 'Keeper', tables: [Kept] })
    const crm = { ...base, objects: { ...base.objects, keeperEntries: object('Entry') } }

    expect(refusal(() => define({ crm, modules: [keeper] }))).toEqual([
      `the table "keeper_entries" is the table of objects.keeperEntries and module "keeper"'s. Rename one`,
      `the model "KeeperEntry" is the table of objects.keeperEntries and module "keeper"'s. Rename one`,
    ])
  })
})

describe('routes', () => {
  const page = {
    kind: 'page',
    path: '/_crm/memos-board',
    file: 'src/routes/_crm/memos-board.tsx',
    from: '@acme/memos/pages',
    export: 'memosBoardPage',
  } as const

  test('two modules claiming one route file are refused', () => {
    const a = defineModule({ name: 'a', label: 'A', routes: [page] })
    const b = defineModule({ name: 'b', label: 'B', routes: [page] })

    expect(refusal(() => define({ modules: [a, b] }))).toEqual([
      'the route path /_crm/memos-board is claimed by module "a" and by module "b"',
      'the route file src/routes/_crm/memos-board.tsx is claimed by module "a" and by module "b"',
    ])
  })

  test("a page where an object's list is is refused", () => {
    const shadow = defineModule({
      name: 'shadow',
      label: 'Shadow',
      routes: [{ ...page, path: '/_crm/companies', file: 'src/routes/_crm/companies.tsx' }],
    })

    expect(refusal(() => define({ modules: [shadow] }))).toEqual([
      'module "shadow" has a page at /_crm/companies, where the list of objects.companies is',
    ])
  })

  test("spools modules says which route files are mounted, missing, or the app's own", async () => {
    const root = await mkdtemp(join(tmpdir(), 'spools-modules-'))

    const endpoint = {
      ...page,
      kind: 'endpoint',
      path: '/api/memos',
      file: 'src/routes/api/memos.ts',
      export: 'memoHandlers',
    } as const

    const other = {
      ...page,
      path: '/_crm/other',
      file: 'src/routes/_crm/other.tsx',
      export: 'otherPage',
    } as const

    const write = async (file: string, contents: string) => {
      await mkdir(dirname(join(root, file)), { recursive: true })
      await writeFile(join(root, file), contents)
    }

    await write(page.file, routeFile(page))

    await write(
      other.file,
      "export const Route = createFileRoute('/_crm/other')({ component: Mine })\n",
    )

    const modules = [
      {
        name: 'memos',
        label: 'Memos',
        settings: undefined,
        config: {},
        tables: [],
        routes: [page, endpoint, other],
      },
    ]

    const statuses = routeStatus(root, modules)
    expect(statuses.map((s) => s.state)).toEqual(['mounted', 'missing', 'other'])

    expect(statuses[1]?.contents).toBe(
      "import { createFileRoute } from '@tanstack/react-router'\n\nimport { memoHandlers } from '@acme/memos/pages'\n\nexport const Route = createFileRoute('/api/memos')({ server: { handlers: memoHandlers } })\n",
    )

    expect(routeProblems(statuses)).toEqual([
      'src/routes/api/memos.ts is missing: module "memos" has a endpoint at /api/memos',
      'src/routes/_crm/other.tsx is the app\'s own: module "memos" expects it to mount otherPage from @acme/memos/pages',
    ])
  })
})

describe('slots', () => {
  const Panel = () => null

  test('entries are shown in order, without those of objects a role hides', () => {
    const entries = [{ key: 'a', object: 'visits' }, { key: 'b' }, { key: 'c', object: 'crews' }]
    const objects = ['visits', 'crews']

    expect(shownEntries(entries, objects, ['crews']).map((e) => e.key)).toEqual(['a', 'b'])
  })

  test('an entry naming an object the Spool has not is shown to nobody', () => {
    // The browser half of a module whose server half the Spool doesn't list.
    const entries = [{ key: 'queue', object: 'approvalRequests' }, { key: 'plain' }]

    expect(shownEntries(entries, ['deals'], []).map((e) => e.key)).toEqual(['plain'])
  })

  test("a record's panels are chosen by object list or by a test of the object", () => {
    const config = { objects: { deals: { fields: { approval: {} } }, contacts: { fields: {} } } }

    const panels = [
      { key: 'listed', objects: ['contacts'] },
      {
        key: 'tested',
        when: ({ objectKey }: { objectKey: string }) =>
          Object.hasOwn(config.objects[objectKey as 'deals']?.fields ?? {}, 'approval'),
      },
      { key: 'everywhere' },
    ]

    expect(panelsFor(panels, 'deals', config).map((p) => p.key)).toEqual(['tested', 'everywhere'])

    expect(panelsFor(panels, 'contacts', config).map((p) => p.key)).toEqual([
      'listed',
      'everywhere',
    ])
  })

  test("the modules' entries come first, in order, then the app's; a key used twice by one owner throws", () => {
    const ui = defineSpoolUi({
      modules: [
        { name: 'one', home: [{ key: 'h', title: 'One', Panel }] },
        { name: 'two', home: [{ key: 'h', title: 'Two', Panel }] },
      ],
      home: [{ key: 'h', title: 'App', Panel }],
    })

    expect(ui.home.map((p) => p.title)).toEqual(['One', 'Two', 'App'])

    expect(() =>
      defineSpoolUi({
        home: [
          { key: 'h', title: 'A', Panel },
          { key: 'h', title: 'B', Panel },
        ],
      }),
    ).toThrow('a slot has the same key twice: app:h')

    expect(
      duplicateKeys([
        { owner: 'x', key: 'k' },
        { owner: 'y', key: 'k' },
      ]),
    ).toEqual([])
  })
})

describe('types', () => {
  test("the paths an app may override follow from a module's config", () => {
    type Paths = NonNullable<typeof notes.overridable>[number]
    const object: Paths = 'objects.memos'
    const handler: Paths = 'handlers.anything'
    // A path the module doesn't contribute is not one of them.
    const missing: 'objects.memoz' extends Paths ? 'wrong' : 'right' = 'right'

    const listed: ConfigPathsOf<{ extend: { companies: { fields: { tier: { type: 'text' } } } } }> =
      'objects.companies.fields.tier'

    const code: CodePath = 'files.location'

    expect([object, handler, missing, listed, code]).toHaveLength(5)
  })
})
