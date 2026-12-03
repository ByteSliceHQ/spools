import { z } from 'zod'

import { systemTables } from '../server/store/tables'
import { conversionIssues, conversionSource, conversionValue } from './conversions'
import { fieldSchema, ident, isTextLike } from './field-types'
import { isFolderName } from './files'
import { cleanFilters, cleanSort, resolveTarget, SYSTEM_COLUMNS } from './filters'
import { checkGuides } from './guides'
import { ownerFields } from './home'
import { layoutIssues, layoutsSchema } from './layouts'
import { inverseOf, linkEnds, linksTableName, reservedBy } from './links'
import { DELIVERIES, type TagKind, TAGS } from './marketing'
import { modelName, tableName } from './naming'
import { checkRules, liveSchema, objectRules, roleAccess } from './rules-schema'
import { roleRecordSchema, sectionIssues, sectionSchema } from './sections'
import { durationPattern, fieldPath, fieldPathPattern, placeholderPattern } from './sequences'

export { type CrmField, fieldSchema } from './field-types'

/**
 * The contract for crm.config.json. Everything the CRM renders, stores, and
 * automates is derived from a config that satisfies this schema.
 *
 * Run `bun run crm:gen` after editing the config: it validates the file,
 * regenerates prisma/schema.prisma and crm.config.schema.json, and emits the
 * Prisma contract.
 */

/**
 * What an action or automation runs, as "<kind>:<name>". Built-in kinds:
 *   swirls:<workflow>   a deployed Swirls workflow, by name
 *   campaign:<key>      enroll the record in a campaign from `campaigns`
 *   local:<handler>     a handler from src/app/extensions.ts
 *   convert:<key>       make another record from this one, as `conversions` says
 * Extensions can register more kinds; `crm:gen` and server start-up verify every
 * target resolves.
 */
const runTarget = z
  .string()
  .regex(
    /^[a-z][a-zA-Z0-9]*:[A-Za-z0-9_.-]+$/,
    'use "<kind>:<name>", e.g. "swirls:<workflow>", "campaign:<key>" or "local:<handler>"',
  )

export { durationPattern } from './sequences'

/** What a person may do with the records of a scope they hold, by the role they hold it with. */
const scopeRoleSchema = z.object({
  /** May create, change and delete records. Without it the role only reads. */
  write: z.boolean().default(false),
  /** Reaches every scope, whichever one it was granted in (head office). */
  all: z.boolean().default(false),
})

/** A time of day on a 24-hour clock, "08:00". */
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use a 24-hour time such as "08:00"')

/** A tracking tag's id, in the form its vendor writes it. */
const tagId = (kind: TagKind) =>
  z.string().regex(TAGS[kind].id, `use the form ${TAGS[kind].example}`)

/** The public address of a site: https, and nothing after the host that names a person or a secret. */
const website = z
  .url({ protocol: /^https$/, error: 'use the https:// address of your website' })
  .max(300)
  .refine((value) => !/[?#@]/.test(value), 'leave out the query, the fragment and any user name')

/** Which account at a network: a page id, an organisation, an ad account. Its form is the network's own. */
const networkAccount = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9:_.-]+$/, 'use the id as the network writes it, without spaces')

const marketingSchema = z.object({
  /** The business's website. The CRM reads it to learn the business and to see which tags it carries. */
  website,
  /** The tracking tags the business uses, by id. The Marketing page checks each against the site. */
  tags: z
    .object({
      gtm: tagId('gtm'),
      ga4: tagId('ga4'),
      googleAds: tagId('googleAds'),
      metaPixel: tagId('metaPixel'),
      linkedinInsight: tagId('linkedinInsight'),
    })
    .partial()
    .default({}),
  /**
   * Where posts can be published. `network` is a built-in one (linkedin, x,
   * facebook) or one the app adds in src/app/extensions.ts. `account` is the
   * page or person at the network. `via` says who sends the post: the CRM
   * itself ("direct", the default where the network can) or a workflow of the
   * agent engine ("swirls"), which is how any other network is reached.
   */
  channels: z
    .record(
      ident,
      z.object({
        label: z.string().trim().min(1).max(60),
        network: ident,
        account: networkAccount,
        via: z.enum(DELIVERIES).optional(),
      }),
    )
    .default({}),
  /** The ad accounts whose results the Marketing page shows. */
  ads: z
    .record(
      ident,
      z.object({
        label: z.string().trim().min(1).max(60),
        network: ident,
        account: networkAccount,
        via: z.enum(DELIVERIES).optional(),
      }),
    )
    .default({}),
})

const campaignStepSchema = z.object({
  id: ident,
  /** Delay before this step, relative to the previous one. */
  wait: z.string().regex(durationPattern, 'use a duration like "0m", "2h" or "3d"'),
  subject: z.string().min(1),
  /**
   * Plain text. `{{field}}` placeholders are replaced with the record's values,
   * and `{{relation.field}}` with those of a record it is related to.
   */
  body: z.string().min(1),
})

const campaignSchema = z.object({
  label: z.string(),
  /** Object whose records can be enrolled. */
  object: ident,
  /**
   * An `email` field on that object holding the recipient address, or one on a
   * record it is related to: `client.email` for the email of a deal's client.
   */
  emailField: z
    .string()
    .regex(fieldPathPattern, 'name an email field, or one of a related record ("client.email")'),
  /** Stop the campaign when any listed select field holds one of these values. */
  stopWhen: z.record(ident, z.array(z.string())).default({}),
  steps: z.array(campaignStepSchema).min(1).max(20),
})

const actionSchema = z.object({
  id: ident,
  label: z.string(),
  run: runTarget,
  /** Ask for confirmation before running, with this message. */
  confirm: z.string().optional(),
})

const filterValue = z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))])

const filterCondition = z.object({
  /** A field (`stage`), a field of a related record (`client.town`), or the records that point here (`~deals.client`). */
  field: z.string().min(1),
  /** An operator the field's type has: see docs/search-and-filters.md. */
  op: z.string().min(1),
  value: filterValue.optional(),
  /** With `has` and `hasNone`: conditions the related records must meet. */
  where: z
    .array(
      z.object({ field: z.string().min(1), op: z.string().min(1), value: filterValue.optional() }),
    )
    .optional(),
})

/**
 * Which records a view starts out showing. Either the short form, a field and
 * the value it must hold (`{ "pipeline": "sales" }`), or a list of conditions
 * (`[{ "field": "amount", "op": "gt", "value": 5000 }]`), all of which must
 * hold. A list of lists matches when any one of them does. Users can change a
 * view's filters in the app; this is where the view starts.
 */
const viewFilters = z
  .union([
    z.record(ident, z.union([z.string(), z.boolean()])),
    z.array(z.union([filterCondition, z.array(filterCondition)])),
  ])
  .default({})

const viewSort = z.object({ field: ident, dir: z.enum(['asc', 'desc']).default('asc') })

const viewSchema = z.discriminatedUnion('type', [
  z.object({
    id: ident,
    label: z.string(),
    type: z.literal('table'),
    columns: z.array(ident).min(1),
    /** One column, or up to three: records equal on the first are ordered by the next. */
    sort: z.union([viewSort, z.array(viewSort).min(1).max(3)]).optional(),
    filters: viewFilters,
  }),
  z.object({
    id: ident,
    label: z.string(),
    type: z.literal('board'),
    /** A `select` field; each option becomes a column. */
    groupBy: ident,
    cardFields: z.array(ident).default([]),
    /**
     * When `groupBy` depends on a filtered field, only the options that apply are
     * shown as columns: filter by `pipeline` to get one board per pipeline.
     */
    filters: viewFilters,
  }),
])

/** Sections that files are sorted into; they become folders in the file store. */
const fileFolders = z
  .array(
    z
      .string()
      .refine(
        isFolderName,
        'use a plain folder name: at most 60 characters, none of / \\ : * ? " < > |, no leading or trailing dot or space',
      ),
  )
  .max(40)
  .default([])
  .refine(
    (names) => new Set(names.map((n) => n.toLowerCase())).size === names.length,
    'folder names must be different',
  )

const objectSchema = z.object({
  label: z.string(),
  labelPlural: z.string(),
  /** Prisma model name. Defaults to the PascalCase singular of the object key. */
  model: z
    .string()
    .regex(/^[A-Z][A-Za-z0-9]*$/)
    .optional(),
  /** Sidebar and header icon. */
  icon: z
    .enum([
      'users',
      'user',
      'building',
      'handshake',
      'briefcase',
      'calendar',
      'checklist',
      'clipboard',
      'check',
      'ticket',
      'home',
      'file',
      'box',
    ])
    .optional(),
  /** Field used as the record's display name. */
  titleField: ident,
  fields: z.record(ident, fieldSchema),
  views: z.array(viewSchema).min(1),
  actions: z.array(actionSchema).default([]),
  /**
   * The record page's fields in sections, in order: `[{ "key": "site", "label":
   * "Site", "fields": [...], "collapsed": true }]`. Fields no section names go in
   * a last, collapsed "More details". Without it, every field is one list.
   * Each role's `record` says which start open, and which it leaves off.
   */
  sections: z.array(sectionSchema).max(30).optional(),
  /**
   * Let teammates attach files to this object's records: adds a Files tab.
   * `folders` names the sections a record's files are sorted into, in order,
   * e.g. ["Drawings", "Proposal"]. They become folders in the file store.
   */
  files: z
    .object({
      /** Folders created inside each record's folder, e.g. ["Proposals", "Contracts"]. */
      folders: fileFolders,
      /**
       * A relation field on this object. A record's folder is made inside the
       * folder of the record that field points to: a deal's inside its company's.
       */
      under: ident.optional(),
    })
    .optional(),
  // ── Record rules: unique, lock, appendOnly, signals (src/crm/rules-schema.ts) ──
  ...objectRules,
})

const guideStepSchema = z.object({
  title: z.string().min(1).max(80),
  /** One or two plain sentences. `{record}`, `{records}`, `{Record}`, `{Records}` and `{app}` are filled in. */
  body: z.string().min(1).max(500),
  /**
   * What to point at: an anchor from docs/guides.md, such as "view-menu" or
   * "field:stage". With a list, the first one on the page is used. A step whose
   * anchors are all missing from the page is left out.
   */
  target: z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(4)]).optional(),
  /** Show the step without a pointer when its anchor is not on the page, instead of leaving it out. */
  keep: z.boolean().optional(),
})

/**
 * A short tour of one place in the CRM, offered to each person once. `where` is
 * the place: "anywhere", "search", a page ("home", "tasks", "notes", "files",
 * "reports", "workflows", "integrations", "assistant"), or "list", "board" or
 * "record", optionally for one object ("list:deals"). It can be left out when
 * the guide replaces a built-in one of the same id.
 */
const guideSchema = z.object({
  title: z.string().min(1).max(80),
  where: z.string().min(1).optional(),
  steps: z.array(guideStepSchema).min(1).max(8),
})

/**
 * What Home puts in front of each person as they sign in, beside what it always
 * shows. `create` names an object: Home gets a button that adds one. `pipeline`
 * names the object people sell from, and Home shows each person their own open
 * records by stage, what they are worth and how often they win.
 */
const homeSchema = z.object({
  /** An object. Home shows a "New <record>" button for it, beside the greeting. */
  create: ident.optional(),
  /** The tile per object saying how many records there are. `false` leaves them off Home. */
  counts: z.boolean().default(true),
  /**
   * Links under the greeting, to the pages people go to from Home: a page of
   * the Spool's own (`/pages/today`), a list, a page a module adds. `to` is a
   * path in the CRM.
   */
  links: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(40),
        to: z
          .string()
          .regex(/^\/(?!\/)/, 'a path in the CRM, such as "/pages/today"')
          .max(200),
        /** An icon name, as an object's `icon`. */
        icon: z.string().trim().min(1).max(40).optional(),
      }),
    )
    .max(8)
    .optional(),
  pipeline: z
    .object({
      object: ident,
      /** The `select` field that is a record's stage. */
      stage: ident,
      /**
       * A `user` field: whose each record is. People see the records that name
       * them. A list of up to three when a record has more than one person on it
       * (`["owner", "designer"]`): a record is then someone's when any of them
       * names them.
       */
      owner: z.union([
        ident,
        z
          .array(ident)
          .min(1)
          .max(3)
          .refine((fields) => new Set(fields).size === fields.length, 'name each field once'),
      ]),
      /** Stage values that mean the record was won. */
      won: z.array(z.string().min(1)).min(1),
      /** Stage values that mean it was lost. Every stage that is neither is open. */
      lost: z.array(z.string().min(1)).default([]),
      /** A `currency` field to total. Without it, Home counts records only. */
      value: ident.optional(),
      /**
       * A `date` field holding the day a record was won or lost. With it, the
       * win rate is over the last 90 days; without it, over every record.
       */
      closed: ident.optional(),
    })
    .optional(),
})

/**
 * A role: what someone does in the business, and so what Home and the sidebar
 * put in front of them. It changes what is shown, never what can be reached.
 */
const roleSchema = z.object({
  /** What the role is called: "Salesperson". */
  label: z.string().trim().min(1).max(40),
  /**
   * Objects the sidebar leaves out for this role. Someone with several roles
   * loses only the ones all of them hide. The lists, and their records, stay
   * reachable by search and by link.
   */
  hide: z.array(ident).default([]),
  home: z
    .object({
      /** `false` leaves the New button (`home.create`) off this role's Home. */
      create: z.boolean().default(true),
      /**
       * This role's part of `home.pipeline`. `owner` names which of its owner
       * fields make a record theirs: a salesperson's by `owner`, a designer's
       * by `designer`. `team` shows everyone's records instead of their own.
       * `false` leaves the pipeline off Home.
       */
      pipeline: z
        .union([
          z.literal(false),
          z.object({
            owner: z.union([ident, z.array(ident).min(1).max(3)]).optional(),
            team: z.boolean().default(false),
          }),
        ])
        .optional(),
    })
    .optional(),
  // ── Role access (src/crm/rules-schema.ts, docs/roles.md#access) ──
  /**
   * What this role may reach, which the server enforces: objects it never
   * sees (`deny`) and ones it only reads (`readOnly`). Someone with several
   * roles gets what any of them allows. Without it, everything.
   */
  access: roleAccess.optional(),
  /**
   * How this role sees record pages, by object: the sections that start open
   * (`open`, every other one collapsed) and those left off (`hide`). Someone
   * with several roles gets every section any of them opens, and loses only
   * the ones all of them hide. Presentation only: `access` is what restricts.
   */
  record: z.record(ident, roleRecordSchema).optional(),
})

const automationSchema = z.object({
  on: z.string().regex(/^[a-z][a-zA-Z0-9]*\.(created|updated|deleted)$/, 'e.g. "contacts.created"'),
  /**
   * Only run for records whose `select` fields hold one of these values:
   * `{ "stage": ["lost"] }`. On `.updated` it runs when a record comes to hold
   * them, not each time a record that already does is changed.
   */
  when: z.record(ident, z.array(z.string().min(1)).min(1)).optional(),
  run: runTarget,
})

const conversionSchema = z.strictObject({
  /** The object whose record is turned into another, */
  from: ident,
  /** and the object of the record that is made. */
  to: ident,
  /**
   * The new record's fields, each from one source, or from the first of
   * several that gives a value: `"amount": ["quoted", "estimate"]`.
   */
  fields: z
    .record(ident, z.union([conversionSource, z.array(conversionSource).min(1).max(6)]))
    .refine((fields) => Object.keys(fields).length > 0, 'name at least one field'),
  /**
   * A relation on `from` to `to` that is set to the new record. A record that
   * already holds one is not converted again.
   */
  link: ident.optional(),
  /** Values set on the record it was made from, once the new one exists: `{ "stage": "won" }`. */
  set: z.record(ident, conversionValue).optional(),
})

export const crmConfigSchema = z
  .object({
    $schema: z.string().optional(),
    /** Config format version. Bumped only for breaking changes, with a migration note in CHANGELOG.md. */
    version: z.literal(1, {
      error: 'set "version": 1. If this config came from a newer release, see docs/upgrading.md',
    }),
    app: z.object({
      /** Your business name. Shown in the CRM and, as "<name> CRM", in the browser tab. */
      name: z.string().min(1),
      /**
       * Where the business keeps its calendar, as an IANA name such as
       * "America/New_York". Decides when "today" and "this month" begin in filters.
       */
      timezone: z
        .string()
        .refine((zone) => {
          try {
            Intl.DateTimeFormat('en', { timeZone: zone })
            return true
          } catch {
            return false
          }
        }, 'use an IANA time zone name, e.g. "America/New_York"')
        .default('UTC'),
      /**
       * The hours a sequence's later emails may go out in, on the clock of
       * `timezone`: `{ "from": "08:00", "to": "18:00" }`. An email that falls
       * due outside them waits for the next morning (or Monday, unless
       * `weekdaysOnly` is false). Without this, each goes out when it is due.
       * An email with no wait is always sent at once.
       */
      sendingHours: z
        .object({
          from: clock,
          to: clock,
          weekdaysOnly: z.boolean().default(true),
        })
        .refine((h) => h.from < h.to, { message: '"from" must be earlier than "to"' })
        .optional(),
    }),
    /**
     * Who may use the CRM. Single business per repo: anyone who signs in
     * must also match one of these, otherwise they are rejected server-side.
     */
    /**
     * The shared library on the Files page: files that belong to the business
     * rather than to one record (price lists, templates, forms). `folders` are
     * its sections, in order; `label` is what the library is called.
     */
    files: z
      .object({
        label: z
          .string()
          .refine(isFolderName, 'use a plain name, as for a folder')
          .default('Company files'),
        folders: fileFolders,
      })
      .optional(),
    access: z
      .object({
        allowedDomains: z.array(z.string()).default([]),
        allowedEmails: z.array(z.string().email()).default([]),
        /**
         * The people who give everyone their roles, on the Team page. They must
         * also be let in by the lists above. Without any, nobody can set roles.
         */
        admins: z.array(z.string().email()).default([]),
        // ── Role access (src/crm/rules-schema.ts) ──
        /**
         * What someone who holds no role may reach (docs/roles.md#access).
         * Without it they reach everything, as before roles.
         */
        default: roleAccess.optional(),
      })
      .refine((a) => a.allowedDomains.length + a.allowedEmails.length > 0, {
        message: 'access needs at least one allowed domain or email; the CRM is deny-by-default',
      }),
    objects: z.record(ident, objectSchema),
    /**
     * Record scopes: groups of the business (branches, regions, teams) whose
     * people only see and change their own group's records. `objects` names,
     * for each object that belongs to a group, the field that says which: a
     * `select`, a `text` or a `relation` field. An object left out is shared by
     * everyone. `roles` are what a person can hold a scope with; who holds what
     * comes from the auth adapter or from `scopes` in src/app/extensions.ts.
     * Without this key there are no scopes: every allowed user reads and
     * writes every record. See docs/security.md.
     */
    scopes: z
      .object({
        /** What one scope is called, e.g. "Branch". */
        label: z.string().trim().min(1).max(40).default('Scope'),
        labelPlural: z.string().trim().min(1).max(40).default('Scopes'),
        objects: z.record(ident, ident),
        roles: z.record(ident, scopeRoleSchema),
        /**
         * How many minutes the signed grant a workflow is handed lasts: 15
         * unless this says (docs/swirls.md). Longer only for workflows that
         * wait before they write back: until it runs out, whoever holds a
         * grant has its reach.
         */
        grantMinutes: z.number().int().min(1).max(10_080).optional(),
      })
      .optional(),
    /**
     * What Home shows each person beside the built-in sections: a button that
     * adds a record, and their own pipeline. See docs/configuration.md#home.
     */
    home: homeSchema.optional(),
    /**
     * What people do in the business: each is a role someone can be given on
     * the Team page, and says what Home and the sidebar show them. Without
     * this key there are no roles and no Team page. See docs/roles.md.
     */
    roles: z.record(ident, roleSchema).optional(),
    automations: z.array(automationSchema).default([]),
    /** Email sequences: a few emails with waits between them, sent with Resend. */
    campaigns: z.record(ident, campaignSchema).default({}),
    /**
     * Ways to turn a record of one object into a record of another (a lead
     * into a deal, a deal into a job), by key. Run one from an action or an
     * automation with `"run": "convert:<key>"`. See docs/configuration.md#conversions.
     */
    conversions: z.record(ident, conversionSchema).default({}),
    /**
     * Guides that show people around, by id. Use a built-in guide's id to
     * replace its words, `false` to turn it off, or a new id (with `where`) to
     * add one. The built-in guides are in src/crm/guides.ts; see docs/guides.md.
     */
    guides: z.record(ident, z.union([z.literal(false), guideSchema])).default({}),
    /**
     * The business's website, its tracking tags, the social accounts posts go
     * to and the ad accounts whose results are shown. Without it there is no
     * Marketing page. See docs/marketing.md.
     */
    marketing: marketingSchema.optional(),
    /**
     * How the Ask page presents the assistant. `name` is what it is called
     * there ("Assistant" when unset) and `greeting` the line a new chat opens
     * with. `suggestions` are the prompts offered under the box of a new chat:
     * `label` is the button, `prompt` is what gets asked. Without any, the page
     * writes a few from the first object. What the assistant can do is not set
     * here: that is its tools, in `swirls/assistant.swirls`.
     */
    assistant: z
      .object({
        name: z.string().trim().min(1).max(40).optional(),
        greeting: z.string().trim().min(1).max(80).optional(),
        suggestions: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(40),
              prompt: z.string().trim().min(1).max(2000),
            }),
          )
          .max(6)
          .optional(),
        // ── Role access (src/crm/rules-schema.ts) ──
        /**
         * Objects the tool API (the assistant, workflows) never reads or
         * writes: their records are "not found" to it. A tool call can't say
         * which person it is for, so roles can't narrow it; this can.
         */
        deny: z.array(ident).max(100).optional(),
      })
      .optional(),
    // ── Live updates (src/crm/rules-schema.ts, docs/configuration.md#live) ──
    /** How often list, board and record pages check for changes. Without it they don't. */
    live: liveSchema.optional(),
    // ── Layouts (src/crm/layouts.ts, docs/layouts.md) ──
    /**
     * Pages and record pages the Spool lays out itself, written in OpenUI Lang
     * with the Spools kit. Without it every page is the CRM's own.
     */
    ui: layoutsSchema.optional(),
  })
  .superRefine((cfg, ctx) => {
    const objectKeys = new Set(Object.keys(cfg.objects))

    // Layouts: their roles and objects exist, and each defines `root` (src/crm/layouts.ts).
    for (const issue of layoutIssues(cfg)) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message })
    }

    // A Spool with pages of its own serves them at /pages/<key>.
    if (Object.keys(cfg.ui?.pages ?? {}).length > 0 && objectKeys.has('pages')) {
      ctx.addIssue({
        code: 'custom',
        path: ['objects', 'pages'],
        message: '"pages" is where `ui.pages` are served: rename the object',
      })
    }

    // Record page sections, and each role's view of them (src/crm/sections.ts).
    for (const issue of sectionIssues(cfg)) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message })
    }

    // The CRM is served from the site root, so an object's key is its first path
    // segment. These are the static routes an object key would shadow.
    for (const key of [
      'assistant',
      'settings',
      'new',
      'tasks',
      'notes',
      'reports',
      'workflows',
      'integrations',
      'marketing',
      'team',
      'files',
      'api',
      'crm',
      'unsubscribe',
    ]) {
      if (objectKeys.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['objects', key],
          message: `"${key}" is reserved by a built-in CRM route`,
        })
      }
    }

    const reserved = new Set(['id', ...Object.keys(SYSTEM_COLUMNS)])

    // Every table has a name and a model of its own. The CRM's own tables come first: a server
    // on PGlite makes its tables from the config as it starts, without `crm:gen` to refuse a
    // clash, and would keep an object's records or a field's links in a system table of that name.
    const own = "one of the CRM's own tables"
    const tableNames = new Map(systemTables.map((t) => [t.name, own]))
    const modelNames = new Map(systemTables.map((t) => [t.model, own]))

    for (const [objKey, obj] of Object.entries(cfg.objects)) {
      for (const [names, name, what] of [
        [tableNames, tableName(objKey), 'table'],
        [modelNames, modelName(objKey, obj), 'model'],
      ] as const) {
        if (names.get(name) === own) {
          ctx.addIssue({
            code: 'custom',
            path: ['objects', objKey],
            message: `its records would be kept in the ${what} "${name}", which is ${own}. Rename the object`,
          })
        }

        names.set(name, `${objKey}'s`)
      }
    }

    // A relations field's links are rows of a table of their own, named after the field that owns
    // it. That name, and the name of its model, must be no other table's.
    for (const [objKey, obj] of Object.entries(cfg.objects)) {
      for (const [fKey, f] of Object.entries(obj.fields)) {
        if (f.type !== 'relations' || f.inverse !== undefined) {
          continue
        }

        const name = linksTableName(objKey, fKey)
        const model = `${modelName(objKey, obj)}${fKey.charAt(0).toUpperCase()}${fKey.slice(1)}`
        const fPath = ['objects', objKey, 'fields', fKey]

        for (const [taken, what] of [
          [tableNames.get(name), `table "${name}"`],
          [modelNames.get(model), `model "${model}"`],
        ] as const) {
          if (taken !== undefined) {
            ctx.addIssue({
              code: 'custom',
              path: fPath,
              message: `its links would be kept in the ${what}, which is ${taken}. Rename the field${taken === own ? '' : ' or that object'}`,
            })
          }
        }

        tableNames.set(name, `${objKey}.${fKey}'s`)
        modelNames.set(model, `${objKey}.${fKey}'s`)

        // Postgres cuts a longer name short without saying so.
        if (name.length > 63) {
          ctx.addIssue({
            code: 'custom',
            path: fPath,
            message: `its links table would be named "${name}", which is longer than the 63 characters Postgres allows. Use a shorter key`,
          })
        }
      }
    }

    for (const [objKey, obj] of Object.entries(cfg.objects)) {
      const path = ['objects', objKey]
      const fieldKeys = new Set(Object.keys(obj.fields))

      if (!fieldKeys.has(obj.titleField)) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'titleField'],
          message: `unknown field "${obj.titleField}"`,
        })
      } else if (obj.fields[obj.titleField]?.type === 'relations') {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'titleField'],
          message: `"${obj.titleField}" holds many records; a title is one value`,
        })
      }

      const under = obj.files?.under

      if (under !== undefined && obj.fields[under]?.type !== 'relation') {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'files', 'under'],
          message: `"${under}" is not a relation field on this object`,
        })
      }

      for (const [fKey, f] of Object.entries(obj.fields)) {
        const fPath = [...path, 'fields', fKey]

        if (reserved.has(fKey)) {
          ctx.addIssue({
            code: 'custom',
            path: fPath,
            message: `"${fKey}" is a reserved system field`,
          })
        }

        if ((f.type === 'relation' || f.type === 'relations') && !objectKeys.has(f.to)) {
          ctx.addIssue({
            code: 'custom',
            path: [...fPath, 'to'],
            message: `unknown object "${f.to}"`,
          })
        }

        if (f.type === 'relations') {
          for (const name of reservedBy(fKey)) {
            if (fieldKeys.has(name)) {
              ctx.addIssue({
                code: 'custom',
                path: [...path, 'fields', name],
                message: `"${name}" is reserved by the relations field "${fKey}"`,
              })
            }
          }

          if (f.required) {
            ctx.addIssue({
              code: 'custom',
              path: [...fPath, 'required'],
              message: 'a relations field can be empty; it has no "required"',
            })
          }

          const other = objectKeys.has(f.to) ? cfg.objects[f.to] : undefined
          const named = f.inverse === undefined ? undefined : other?.fields[f.inverse]

          if (f.inverse !== undefined && other) {
            const iPath = [...fPath, 'inverse']
            const theirs = `${f.to}.${f.inverse}`

            if (!Object.hasOwn(other.fields, f.inverse) || named?.type !== 'relations') {
              ctx.addIssue({
                code: 'custom',
                path: iPath,
                message: `${f.to} has no relations field "${f.inverse}"`,
              })
            } else if (named.to !== objKey) {
              ctx.addIssue({
                code: 'custom',
                path: iPath,
                message: `${theirs} leads to ${named.to}, not ${objKey}`,
              })
            } else if (named.inverse !== undefined) {
              ctx.addIssue({
                code: 'custom',
                path: iPath,
                message:
                  named.inverse === fKey
                    ? `${objKey}.${fKey} and ${theirs} name each other: set "inverse" on one of them only (the other owns the links)`
                    : `${theirs} is itself the inverse of ${objKey}.${named.inverse}; name a field that has no "inverse"`,
              })
            } else if (inverseOf(cfg.objects, f.to, f.inverse) !== fKey) {
              ctx.addIssue({
                code: 'custom',
                path: iPath,
                message: `${theirs} already has an inverse (${objKey}.${inverseOf(cfg.objects, f.to, f.inverse)})`,
              })
            } else if (!linkEnds(cfg.objects, objKey, fKey)) {
              ctx.addIssue({
                code: 'custom',
                path: iPath,
                message: `${theirs} can't be its inverse`,
              })
            }
          }
        }

        if (f.encrypted && !isTextLike(f.type)) {
          ctx.addIssue({
            code: 'custom',
            path: [...fPath, 'encrypted'],
            message: 'only text-like fields can be encrypted',
          })
        }

        if (f.searchable && !isTextLike(f.type)) {
          ctx.addIssue({
            code: 'custom',
            path: [...fPath, 'searchable'],
            message: 'only text-like fields can be searchable',
          })
        }

        if (f.type === 'select') {
          const values = new Set(f.options.map((o) => o.value))

          if (f.default !== undefined && !values.has(f.default)) {
            ctx.addIssue({
              code: 'custom',
              path: [...fPath, 'default'],
              message: `"${f.default}" is not an option`,
            })
          }

          const control = f.dependsOn ? obj.fields[f.dependsOn] : undefined

          if (f.dependsOn && (f.dependsOn === fKey || control?.type !== 'select')) {
            ctx.addIssue({
              code: 'custom',
              path: [...fPath, 'dependsOn'],
              message: `"${f.dependsOn}" must be another select field on ${objKey}`,
            })
          } else if (control?.type === 'select' && control.dependsOn) {
            ctx.addIssue({
              code: 'custom',
              path: [...fPath, 'dependsOn'],
              message: `"${f.dependsOn}" depends on "${control.dependsOn}"; a field can't depend on a dependent field`,
            })
          }

          for (const [i, o] of f.options.entries()) {
            if (!o.when) {
              continue
            }

            if (!f.dependsOn) {
              ctx.addIssue({
                code: 'custom',
                path: [...fPath, 'options', i, 'when'],
                message: 'set "dependsOn" on the field to use "when"',
              })
            } else if (control?.type === 'select') {
              for (const v of o.when) {
                if (!control.options.some((c) => c.value === v)) {
                  ctx.addIssue({
                    code: 'custom',
                    path: [...fPath, 'options', i, 'when'],
                    message: `"${v}" is not an option of ${f.dependsOn}`,
                  })
                }
              }
            }
          }
        }

        if (f.searchable && (f.encrypted === 'storage' || f.encrypted === 'eq')) {
          ctx.addIssue({
            code: 'custom',
            path: [...fPath, 'searchable'],
            message: `encrypted: "${f.encrypted}" does not support free-text search; use "match" or "search"`,
          })
        }
      }

      for (const [i, view] of obj.views.entries()) {
        const vPath = [...path, 'views', i]
        const sorts = view.type === 'table' && view.sort ? [view.sort].flat() : []

        const refs =
          view.type === 'table'
            ? [...view.columns, ...sorts.map((s) => s.field)]
            : [view.groupBy, ...view.cardFields]

        for (const ref of refs) {
          if (!fieldKeys.has(ref) && !reserved.has(ref)) {
            ctx.addIssue({ code: 'custom', path: vPath, message: `unknown field "${ref}"` })
          }
        }

        const unsortable = sorts.filter((s) => obj.fields[s.field]?.type === 'relations')

        for (const s of unsortable) {
          ctx.addIssue({
            code: 'custom',
            path: [...vPath, 'sort'],
            message: `can't sort by "${s.field}": it holds many records`,
          })
        }

        if (cleanSort(cfg.objects, objKey, sorts).length !== sorts.length - unsortable.length) {
          ctx.addIssue({
            code: 'custom',
            path: [...vPath, 'sort'],
            message: 'sort by each column once',
          })
        }

        // The same check the app makes on every list: a condition it would drop is a mistake here.
        const groups = Array.isArray(view.filters)
          ? view.filters.map((g) => (Array.isArray(g) ? g : [g]))
          : [Object.entries(view.filters).map(([field, value]) => ({ [field]: value }))]

        for (const [g, group] of groups.entries()) {
          for (const [index, condition] of group.entries()) {
            const single = Array.isArray(view.filters) ? [condition] : condition

            // Cleaning keeps an option that no longer exists (so an old view matches nothing rather than
            // everything); in the config it is a mistake to catch.
            const stale = cleanFilters(cfg.objects, objKey, single)
              .flat()
              .flatMap((c) => [c, ...(c.where ?? []).map((w) => ({ ...w, inside: c.field }))])
              .flatMap((c) => {
                const inside =
                  'inside' in c ? resolveTarget(cfg.objects, objKey, String(c.inside)) : undefined

                const target = resolveTarget(
                  cfg.objects,
                  inside ? inside.objectKey : objKey,
                  c.field,
                )

                const field = target?.kind === 'field' ? target.field : undefined
                const values = Array.isArray(c.value) ? c.value : []
                return field?.type === 'select'
                  ? values
                      .filter((v) => !field.options.some((o) => o.value === v))
                      .map((v) => `"${v}" is not an option of ${c.field}`)
                  : []
              })

            for (const message of stale) {
              ctx.addIssue({ code: 'custom', path: [...vPath, 'filters'], message })
            }

            if (cleanFilters(cfg.objects, objKey, single).length === 0) {
              const name = 'field' in condition ? condition.field : Object.keys(condition)[0]

              ctx.addIssue({
                code: 'custom',
                path: [
                  ...vPath,
                  'filters',
                  ...(Array.isArray(view.filters) ? [g, index] : [String(name)]),
                ],
                message: `can't filter by "${name}" this way: check the field, the operator its type allows, and the value`,
              })
            }
          }
        }

        if (view.type === 'board' && obj.fields[view.groupBy]?.type !== 'select') {
          ctx.addIssue({
            code: 'custom',
            path: [...vPath, 'groupBy'],
            message: 'board views must group by a select field',
          })
        }
      }
    }

    for (const [i, a] of cfg.automations.entries()) {
      const objKey = a.on.split('.')[0]!

      if (!objectKeys.has(objKey)) {
        ctx.addIssue({
          code: 'custom',
          path: ['automations', i, 'on'],
          message: `unknown object "${objKey}"`,
        })

        continue
      }

      for (const [field, values] of Object.entries(a.when ?? {})) {
        const fields = cfg.objects[objKey]?.fields ?? {}
        const f = Object.hasOwn(fields, field) ? fields[field] : undefined
        const path = ['automations', i, 'when', field]

        if (f?.type !== 'select') {
          ctx.addIssue({
            code: 'custom',
            path,
            message: `"${field}" must be a select field on ${objKey}`,
          })

          continue
        }

        for (const v of values) {
          if (!f.options.some((o) => o.value === v)) {
            ctx.addIssue({ code: 'custom', path, message: `"${v}" is not an option of ${field}` })
          }
        }
      }
    }

    if (cfg.home?.create !== undefined && !objectKeys.has(cfg.home.create)) {
      ctx.addIssue({
        code: 'custom',
        path: ['home', 'create'],
        message: `unknown object "${cfg.home.create}"`,
      })
    }

    if (cfg.home?.pipeline) {
      const p = cfg.home.pipeline
      const path = ['home', 'pipeline']
      const obj = Object.hasOwn(cfg.objects, p.object) ? cfg.objects[p.object] : undefined

      if (!obj) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'object'],
          message: `unknown object "${p.object}"`,
        })
      } else {
        const fieldOn = (key: string) =>
          Object.hasOwn(obj.fields, key) ? obj.fields[key] : undefined

        const expectType = (
          key: 'stage' | 'owner' | 'value' | 'closed',
          name: string | undefined,
          type: string,
          a: string,
        ) => {
          if (name !== undefined && fieldOn(name)?.type !== type) {
            ctx.addIssue({
              code: 'custom',
              path: [...path, key],
              message: `"${name}" must be ${a} field on ${p.object}`,
            })
          }
        }

        expectType('stage', p.stage, 'select', 'a select')

        for (const owner of ownerFields(p.owner)) {
          expectType('owner', owner, 'user', 'a user')
        }

        expectType('value', p.value, 'currency', 'a currency')
        expectType('closed', p.closed, 'date', 'a date')

        const stage = fieldOn(p.stage)

        if (stage?.type === 'select') {
          const stages = new Set(stage.options.map((o) => o.value))

          for (const key of ['won', 'lost'] as const) {
            for (const [i, value] of p[key].entries()) {
              if (!stages.has(value)) {
                ctx.addIssue({
                  code: 'custom',
                  path: [...path, key, i],
                  message: `"${value}" is not an option of ${p.object}.${p.stage}`,
                })
              }
            }
          }

          const both = p.won.find((value) => p.lost.includes(value))

          if (both !== undefined) {
            ctx.addIssue({
              code: 'custom',
              path: [...path, 'lost'],
              message: `"${both}" can't be both won and lost`,
            })
          }

          if (stage.options.every((o) => p.won.includes(o.value) || p.lost.includes(o.value))) {
            ctx.addIssue({
              code: 'custom',
              path,
              message: `every stage of ${p.object}.${p.stage} is won or lost: leave at least one open`,
            })
          }
        }
      }
    }

    for (const admin of cfg.access.admins) {
      const domain = admin.split('@')[1]?.toLowerCase() ?? ''

      const letIn =
        cfg.access.allowedEmails.some((e) => e.toLowerCase() === admin.toLowerCase()) ||
        cfg.access.allowedDomains.some((d) => d.toLowerCase() === domain)

      if (!letIn) {
        ctx.addIssue({
          code: 'custom',
          path: ['access', 'admins'],
          message: `"${admin}" is an admin but the access list doesn't let them in`,
        })
      }
    }

    for (const [key, role] of Object.entries(cfg.roles ?? {})) {
      const path = ['roles', key]

      for (const [i, objKey] of role.hide.entries()) {
        if (!objectKeys.has(objKey)) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'hide', i],
            message: `unknown object "${objKey}"`,
          })
        }
      }

      const part = role.home?.pipeline

      if (part === undefined || part === false) {
        continue
      }

      if (!cfg.home?.pipeline) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'home', 'pipeline'],
          message: 'there is no home.pipeline for this role to have a part of',
        })

        continue
      }

      const owners = ownerFields(cfg.home.pipeline.owner)

      for (const owner of part.owner === undefined ? [] : ownerFields(part.owner)) {
        if (!owners.includes(owner)) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'home', 'pipeline', 'owner'],
            message: `"${owner}" is not one of home.pipeline.owner (${owners.join(', ')})`,
          })
        }
      }
    }

    const campaignKeys = new Set(Object.keys(cfg.campaigns))

    const checkTarget = (run: string, path: (string | number)[], objKey: string) => {
      const [kind, name] = run.split(':')

      if (kind === 'convert') {
        const conversion = Object.hasOwn(cfg.conversions, name!)
          ? cfg.conversions[name!]
          : undefined

        if (!conversion) {
          ctx.addIssue({ code: 'custom', path, message: `unknown conversion "${name}"` })
        } else if (conversion.from !== objKey) {
          ctx.addIssue({
            code: 'custom',
            path,
            message: `conversion "${name}" is of ${conversion.from}, not ${objKey}`,
          })
        }
      }

      if (kind === 'campaign' && !campaignKeys.has(name!)) {
        ctx.addIssue({ code: 'custom', path, message: `unknown campaign "${name}"` })
      }
    }

    for (const [objKey, obj] of Object.entries(cfg.objects)) {
      for (const [i, a] of obj.actions.entries()) {
        checkTarget(a.run, ['objects', objKey, 'actions', i, 'run'], objKey)
        const [kind, name] = a.run.split(':')

        if (
          kind === 'campaign' &&
          cfg.campaigns[name!] &&
          cfg.campaigns[name!]!.object !== objKey
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['objects', objKey, 'actions', i, 'run'],
            message: `campaign "${name}" enrolls ${cfg.campaigns[name!]!.object}, not ${objKey}`,
          })
        }
      }
    }

    for (const [i, a] of cfg.automations.entries()) {
      checkTarget(a.run, ['automations', i, 'run'], a.on.split('.')[0] ?? '')
    }

    for (const [key, conversion] of Object.entries(cfg.conversions)) {
      for (const issue of conversionIssues(cfg.objects, conversion)) {
        ctx.addIssue({
          code: 'custom',
          path: ['conversions', key, ...issue.path],
          message: issue.message,
        })
      }
    }

    for (const [key, c] of Object.entries(cfg.campaigns)) {
      const path = ['campaigns', key]
      const obj = Object.hasOwn(cfg.objects, c.object) ? cfg.objects[c.object] : undefined

      if (!obj) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'object'],
          message: `unknown object "${c.object}"`,
        })

        continue
      }

      // A field of the campaign's object, or of the object one of its relations points to.
      const fieldAt = (at: string) => {
        const { relation, field } = fieldPath(at)

        if (relation === undefined) {
          return Object.hasOwn(obj.fields, field) ? obj.fields[field] : undefined
        }

        const via = Object.hasOwn(obj.fields, relation) ? obj.fields[relation] : undefined
        const fields = via?.type === 'relation' ? cfg.objects[via.to]?.fields : undefined
        return fields && Object.hasOwn(fields, field) ? fields[field] : undefined
      }

      if (fieldAt(c.emailField)?.type !== 'email') {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'emailField'],
          message: `"${c.emailField}" must be an email field on ${c.object}, or on a record it is related to ("contact.email")`,
        })
      }

      for (const [field, values] of Object.entries(c.stopWhen)) {
        const f = obj.fields[field]

        if (f?.type !== 'select') {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'stopWhen', field],
            message: `"${field}" must be a select field on ${c.object}`,
          })

          continue
        }

        for (const v of values) {
          if (!f.options.some((o) => o.value === v)) {
            ctx.addIssue({
              code: 'custom',
              path: [...path, 'stopWhen', field],
              message: `"${v}" is not an option of ${field}`,
            })
          }
        }
      }

      const ids = new Set<string>()

      for (const [i, step] of c.steps.entries()) {
        if (ids.has(step.id)) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'steps', i, 'id'],
            message: `duplicate step id "${step.id}"`,
          })
        }

        ids.add(step.id)

        for (const m of `${step.subject} ${step.body}`.matchAll(placeholderPattern)) {
          if (!fieldAt(m[1] ?? '') && m[1] !== 'unsubscribeUrl') {
            ctx.addIssue({
              code: 'custom',
              path: [...path, 'steps', i],
              message: `unknown placeholder {{${m[1]}}}`,
            })
          }
        }
      }
    }

    for (const issue of checkGuides(cfg)) {
      ctx.addIssue({ code: 'custom', ...issue })
    }

    // Record rules, role access and the assistant's (src/crm/rules-schema.ts).
    for (const issue of checkRules(cfg)) {
      ctx.addIssue({ code: 'custom', ...issue })
    }

    if (cfg.scopes) {
      const path = ['scopes']

      if (Object.keys(cfg.scopes.objects).length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'objects'],
          message: 'name at least one object and the field that holds its scope',
        })
      }

      if (Object.keys(cfg.scopes.roles).length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'roles'],
          message: 'name at least one role, e.g. { "member": { "write": true } }',
        })
      }

      for (const [objKey, fieldKey] of Object.entries(cfg.scopes.objects)) {
        const obj = Object.hasOwn(cfg.objects, objKey) ? cfg.objects[objKey] : undefined

        if (!obj) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'objects', objKey],
            message: `unknown object "${objKey}"`,
          })

          continue
        }

        const field = Object.hasOwn(obj.fields, fieldKey) ? obj.fields[fieldKey] : undefined

        // A new record takes the scope its maker is working in. A default would put every record
        // that names none into one scope, and be refused for everyone who doesn't hold that one.
        if (field && 'default' in field && field.default !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'objects', objKey],
            message: `"${fieldKey}" holds the scope of ${objKey}, so it can't have a default: a new record takes the scope its maker is working in`,
          })
        }

        // The scope is compared as it is stored, so it must be a plain value or a key.
        if (!field || !['select', 'text', 'relation'].includes(field.type) || field.encrypted) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'objects', objKey],
            message: `"${fieldKey}" must be a select, text or relation field on ${objKey}, and not encrypted`,
          })
        }
      }
    }
  })

export type CrmConfig = z.output<typeof crmConfigSchema>
export type CrmObject = CrmConfig['objects'][string]
export type CrmView = CrmObject['views'][number]
export type CrmAction = CrmObject['actions'][number]
export type CrmCampaign = CrmConfig['campaigns'][string]
export type CrmMarketing = NonNullable<CrmConfig['marketing']>
export type CrmHomePipeline = NonNullable<NonNullable<CrmConfig['home']>['pipeline']>

export { fieldLabel, modelName, SYSTEM_FIELDS } from './naming'

export type CrmConversion = CrmConfig['conversions'][string]
