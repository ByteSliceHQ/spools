#!/usr/bin/env bun
/**
 * spools ui: the Spool's layouts (`ui` in crm.config.json, docs/layouts.md).
 *
 *   spools ui check     what is wrong with each layout. Exits 1 when one will not draw as written.
 *   spools ui prompt    what to give a coding agent to write a layout: the language, the kit,
 *                       the tools, and this Spool's objects and fields.
 *
 * A component the kit hasn't is taken to be one of the app's own
 * (`components` in src/spool.ui.ts): `check --strict` makes it an error.
 */
import { z } from 'zod'

import { checkLayouts, layoutPrompt, problemLines } from '../crm/openui/check'
import { ModuleConflict, spool } from '../server/spool'

const root = `${process.cwd()}/`

try {
  await import(`${root}src/spool.server.ts`)
} catch (error) {
  if (error instanceof z.ZodError) {
    console.error('crm.config.json is invalid:\n')
    console.error(z.prettifyError(error))
    process.exit(1)
  }

  if (!(error instanceof ModuleConflict)) {
    throw error
  }

  console.error(error.message)
  process.exit(1)
}

const { config } = spool()
const [command = '', ...flags] = process.argv.slice(2)

if (command === 'prompt') {
  console.log(layoutPrompt(config))
  process.exit(0)
}

if (command !== 'check') {
  console.error('Usage: spools ui <check [--strict] | prompt>')
  process.exit(1)
}

const checked = checkLayouts(config, { strict: flags.includes('--strict') })

if (checked.length === 0) {
  console.log('This Spool has no layouts ("ui" in crm.config.json).')
  process.exit(0)
}

for (const layout of checked) {
  const failed = layout.problems.some((problem) => problem.severity === 'error')
  console.log(`${failed ? '✗' : '✓'} ${layout.path}`)

  for (const line of problemLines(layout.problems)) {
    console.log(`    ${line}`)
  }
}

process.exit(
  checked.some((layout) => layout.problems.some((problem) => problem.severity === 'error')) ? 1 : 0,
)
