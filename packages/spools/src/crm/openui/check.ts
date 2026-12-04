import {
  createLibrary,
  createParser,
  defineAction,
  defineComponent,
  defineFunction,
} from '@openuidev/lang-core'
import { z } from 'zod'

import type { CrmConfig } from '../config-schema'
import { layoutText } from '../layouts'
import { fieldLabel } from '../naming'
import {
  dayFunction,
  kitGroups,
  kitSpecs,
  moneyFunction,
  alertAction,
  navigateAction,
  refreshAction,
  ROOT,
} from './specs'
import { layoutToolNames, layoutTools } from './tools'

/**
 * Checking a layout without drawing it, and the prompt a coding agent writes
 * one from. No React here: `spools gen` and `spools ui` run it from the command
 * line. The library is the kit's specs with nothing to render.
 */

/** The kit as a library with no renderers: what the parser and the prompt need of it. */
export const kitLibrary = createLibrary({
  components: Object.values(kitSpecs).map((spec) => defineComponent({ ...spec, component: null })),
  componentGroups: kitGroups,
  actions: [defineAction(navigateAction), defineAction(refreshAction), defineAction(alertAction)],
  functions: [defineFunction(moneyFunction), defineFunction(dayFunction)],
  root: ROOT,
})

export type LayoutProblem = {
  /** `error`: the layout will not draw as written. `note`: worth a look. */
  readonly severity: 'error' | 'note'
  readonly message: string
  /** The statement it is in, when the parser knows: `header` of `header = RecordHeader(...)`. */
  readonly statement?: string
}

/** A piece of plain text in a parsed layout: the tool a Query or Mutation names, when it is written out. */
const textNode = z.object({ k: z.literal('Str'), v: z.string() })

/**
 * What is wrong with a layout. `own` names components the app adds in
 * src/spool.ui.ts: the command line can't see the browser's half, so a
 * component it doesn't know is a note, not an error, unless `strict`.
 */
export function checkLayout(
  source: string | readonly string[],
  options: { readonly strict?: boolean } = {},
): LayoutProblem[] {
  const result = createParser(kitLibrary.toJSONSchema()).parse(layoutText(source))
  const problems: LayoutProblem[] = []

  if (!result.root) {
    problems.push({
      severity: 'error',
      message: `nothing to draw: \`root\` must be a ${ROOT}, as in \`root = ${ROOT}([...])\``,
    })
  }

  for (const error of result.meta.errors) {
    const own = error.code === 'unknown-component' && !options.strict

    const problem: LayoutProblem = {
      severity: own ? 'note' : 'error',
      message: own
        ? `"${error.component}" is not in the Spools kit: it must be a component the app adds in src/spool.ui.ts`
        : error.message,
    }

    problems.push(error.statementId ? { ...problem, statement: error.statementId } : problem)
  }

  for (const name of result.meta.unresolved) {
    problems.push({ severity: 'error', message: `\`${name}\` is used but never defined` })
  }

  for (const name of result.meta.orphaned) {
    problems.push({
      severity: 'note',
      message: `\`${name}\` is defined but nothing shows it`,
      statement: name,
    })
  }

  for (const query of result.queryStatements) {
    const tool = textNode.safeParse(query.toolAST).data?.v
    const changes = layoutTools.some((one) => one.name === tool && !one.reads)

    if (changes) {
      problems.push({
        severity: 'error',
        message: `"${tool}" changes the CRM, and a Query runs whenever the page draws: use \`Mutation("${tool}", ...)\` and run it from a Button`,
        statement: query.statementId,
      })
    }
  }

  for (const call of [...result.queryStatements, ...result.mutationStatements]) {
    const tool = textNode.safeParse(call.toolAST).data?.v

    if (tool !== undefined && !layoutToolNames.includes(tool)) {
      problems.push({
        severity: 'error',
        message: `"${tool}" is not a tool. The tools are: ${layoutToolNames.join(', ')}`,
        statement: call.statementId,
      })
    }
  }

  return problems
}

/** Problems as lines to print: "error  in `header`: ...". */
export const problemLines = (problems: readonly LayoutProblem[]): string[] =>
  problems.map(
    (problem) =>
      `${problem.severity === 'error' ? 'error' : 'note '}  ${problem.statement ? `in \`${problem.statement}\`: ` : ''}${problem.message}`,
  )

/** Every layout in a config with what is wrong with it, by where it is in the config. */
export function checkLayouts(
  config: Pick<CrmConfig, 'ui'>,
  options: { readonly strict?: boolean } = {},
): { readonly path: string; readonly problems: LayoutProblem[] }[] {
  const pages = Object.entries(config.ui?.pages ?? {}).map(([key, page]) => ({
    path: `ui.pages.${key}`,
    problems: checkLayout(page.layout, options),
  }))

  const records = Object.entries(config.ui?.records ?? {}).map(([key, record]) => ({
    path: `ui.records.${key}`,
    problems: checkLayout(record.layout, options),
  }))

  return [...pages, ...records]
}

/** One object as the prompt describes it: its key, and each field's key, type and options. */
function describeObject(key: string, obj: CrmConfig['objects'][string]): string {
  const lines = Object.entries(obj.fields).map(([fieldKey, field]) => {
    const options =
      field.type === 'select' ? ` (${field.options.map((o) => o.value).join(' | ')})` : ''

    const to = field.type === 'relation' || field.type === 'relations' ? ` -> ${field.to}` : ''

    return `  - ${fieldKey}: ${field.type}${to}${options} — ${fieldLabel(fieldKey, field)}`
  })

  const actions =
    obj.actions.length > 0 ? [`  actions: ${obj.actions.map((a) => a.id).join(', ')}`] : []

  return [
    `${key} ("${obj.labelPlural}", title field \`${obj.titleField}\`)`,
    ...lines,
    ...actions,
  ].join('\n')
}

const EXAMPLE = [
  'root = Page([header, Stages(deal.record, "stage"), Columns([main, side], "2:1")])',
  'deal = Query("record", {object: "deals", id: $id}, {record: {}, activities: [], tasks: [], notes: [], related: {}})',
  'header = RecordHeader(deal.record, ["amount", "owner"])',
  'main = Stack([Card([Fields(deal.record, ["amount", "closeDate", "company"], 2)], "Deal"), Card([Timeline(deal.activities, 8)], "What has happened")])',
  'side = Stack([RecordActions(deal.record), Card([Tasks(deal.tasks, deal.record)], "To do"), Card([Notes(deal.notes, deal.record)], "Notes")])',
].join('\n')

/**
 * What a coding agent (or a model the CRM asks) is told to write a layout: the
 * language, the kit, the tools, and this Spool's objects and fields.
 */
export function layoutPrompt(config: Pick<CrmConfig, 'objects' | 'app' | 'roles'>): string {
  const objects = Object.entries(config.objects)
    .map(([key, obj]) => describeObject(key, obj))
    .join('\n\n')

  return kitLibrary.prompt({
    preamble: [
      `You write page layouts for ${config.app.name}'s CRM, a Spool (https://spools.codes), in openui-lang.`,
      'A layout is one page of the CRM: it arranges the Spools kit below and reads the CRM through the tools.',
      'Your whole answer is the layout: openui-lang only, one statement a line.',
    ].join(' '),
    tools: layoutTools.map(({ name, description, inputSchema, outputSchema, reads }) => ({
      name,
      description,
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: reads },
    })),
    toolExamples: [EXAMPLE],
    additionalRules: [
      'A record page\'s layout is given `$id`, the record\'s id, and `$object`, its object key. Every layout is given `$me`, the id of whoever is signed in, and `$today` ("2026-12-03").',
      'Read through Query with real defaults (`{record: {}}`, `{rows: [], total: 0}`): the page draws before the data arrives.',
      'Never write literal records, names or amounts into a layout: everything on the page comes from a Query.',
      'Use the kit as it is. It has no colours, sizes or spacing to set beyond the arguments listed.',
      'Field, Fields and Stages save their own changes. A Mutation is for a Button.',
      'After a Mutation, @Refresh() reads the page again: `Button("Mark won", Action([@Run(win), @Refresh()]))`.',
      `This CRM's objects and their fields:\n\n${objects}`,
      ...(config.roles
        ? [`Its roles: ${Object.keys(config.roles).join(', ')}. \`me.roles\` holds the reader's.`]
        : []),
    ],
  })
}
