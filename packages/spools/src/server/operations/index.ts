import { hasFeature } from '../features'
import * as assistant from './assistant'
import * as core from './core'
import type { AnyOperation } from './define'
import * as email from './email'
import * as files from './files'
import * as integrations from './integrations'
import * as mailbox from './mailbox'
import * as marketing from './marketing'
import * as roles from './roles'
import * as workspace from './workspace'

/**
 * Every operation the Spool has, by name. The HTTP API answers exactly these
 * (src/server/http.ts), and `Operations` is what a typed client is made from
 * (src/client.ts).
 */

/**
 * Each file's operations under its own name, so two files may export the same
 * word (`records`, `status`) without one hiding the other.
 */
const areas = {
  assistant,
  core,
  email,
  files,
  integrations,
  mailbox,
  marketing,
  roles,
  workspace,
}

type Areas = typeof areas

/** One of the operations, whatever file it is in. */
type Each = { [A in keyof Areas]: Areas[A][keyof Areas[A]] }[keyof Areas]

/** Every operation, by its public name (`records.get`). */
export type Operations = { [O in Each as O['name']]: O }

const named = new Map<string, AnyOperation>()

for (const area of Object.values(areas)) {
  for (const operation of Object.values<AnyOperation>(area)) {
    // Two operations of one name would be two answers at one address: a mistake in the framework, found at start-up.
    if (named.has(operation.name)) {
      console.error(`[operations] "${operation.name}" is defined twice; the first is kept`)
      continue
    }

    named.set(operation.name, operation)
  }
}

/** Whether this Spool has the operation: one of a built-in feature needs that feature's module. */
const present = (operation: AnyOperation) =>
  operation.feature === undefined || hasFeature(operation.feature)

/** The operation of this name, if this Spool has it. */
export const operationNamed = (name: string): AnyOperation | undefined => {
  const found = named.get(name)
  return found && present(found) ? found : undefined
}

/** Every operation this Spool has, in name order. */
export const operations = (): AnyOperation[] =>
  [...named.values()].filter(present).toSorted((a, b) => a.name.localeCompare(b.name))

export { assistant, core, email, files, integrations, mailbox, marketing, roles, workspace }
export { callAs, callOpen } from '../api'
export type { AnyOperation, Kind, OpenOperation, StaffOperation } from './define'
