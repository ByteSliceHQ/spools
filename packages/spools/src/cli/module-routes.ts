import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { RouteClaim } from '../crm/modules'
import type { InstalledModule } from '../server/spool'

/**
 * The route files a Spool's modules expect (`routes` in `defineModule`), and
 * whether the app has each: the app mounts a module's pages and endpoints
 * with small files, as it does the framework's.
 *
 * - `mounted`: the file is there and imports what the module exports.
 * - `missing`: there is no such file. `contents` is what to put in it.
 * - `other`: a file of that name is there and doesn't name the module's
 *   export: the app has a route of its own at that place.
 */
export type RouteStatus = {
  readonly module: string
  readonly claim: RouteClaim
  readonly state: 'mounted' | 'missing' | 'other'
  readonly contents: string
}

/** The file an app mounts a claim with. */
export function routeFile(claim: RouteClaim): string {
  const mounted =
    claim.kind === 'page'
      ? `createFileRoute('${claim.path}')(${claim.export})`
      : `createFileRoute('${claim.path}')({ server: { handlers: ${claim.export} } })`

  return [
    "import { createFileRoute } from '@tanstack/react-router'",
    '',
    `import { ${claim.export} } from '${claim.from}'`,
    '',
    `export const Route = ${mounted}`,
    '',
  ].join('\n')
}

/** Each route file the modules expect, in the app at `root`. */
export function routeStatus(root: string, modules: readonly InstalledModule[]): RouteStatus[] {
  return modules.flatMap((module) =>
    module.routes.map((claim) => {
      const path = join(root, claim.file)
      const contents = routeFile(claim)

      if (!existsSync(path)) {
        return { module: module.name, claim, state: 'missing', contents }
      }

      const file = readFileSync(path, 'utf8')
      const names = new RegExp(`\\b${claim.export}\\b`).test(file) && file.includes(claim.from)
      return { module: module.name, claim, state: names ? 'mounted' : 'other', contents }
    }),
  )
}

/** One line for each route file that isn't mounted. */
export const routeProblems = (statuses: readonly RouteStatus[]): string[] =>
  statuses.flatMap(({ module, claim, state }) =>
    state === 'mounted'
      ? []
      : [
          state === 'missing'
            ? `${claim.file} is missing: module "${module}" has a ${claim.kind} at ${claim.path}`
            : `${claim.file} is the app's own: module "${module}" expects it to mount ${claim.export} from ${claim.from}`,
        ],
  )
