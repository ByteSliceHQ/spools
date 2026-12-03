import { defineSpool } from '@swirls/spools'
import { swirls } from '@swirls/spools/agents/swirls'
import { devAuth } from '@swirls/spools/auth/dev'
import { pglite } from '@swirls/spools/database/pglite'
import { databaseUrl } from '@swirls/spools/database/postgres'
import { prisma } from '@swirls/spools/database/prisma'
import { resend } from '@swirls/spools/email/resend'
import { flashdrive } from '@swirls/spools/files/flashdrive'
import { aes } from '@swirls/spools/vault/aes'
import { cipherstash } from '@swirls/spools/vault/cipherstash'

import { approvals } from '../../../examples/modules/approvals/approvals.server'
import crm from '../crm.config.json' with { type: 'json' }
import contract from '../prisma/schema.json' with { type: 'json' }
import { stubAgents } from './assistant-stub'
import extensions from './extensions'
import { withLayouts } from './layouts'
import { people, scoped, SCOPED, scopes } from './scoped'
import { withSections } from './sections'
import { withTags } from './tags'

const teammates = SCOPED
  ? people
  : [
      // A teammate on the default allowlist domain, and an outsider who must never be listed.
      { id: 'user_teammate', name: 'Tess Teammate', email: 'tess@example.com' },
      { id: 'user_outsider', name: 'Otto Outsider', email: 'otto@elsewhere.test' },
    ]

const dev = devAuth(SCOPED ? { teammates, scopes } : { teammates })

/** The cookie a browser test sets to be one of the teammates instead of the person everyone is signed in as. */
const AS = 'e2e_as'

/**
 * Who a request is signed in as: the development sign-in's one person, or the
 * teammate its `e2e_as` cookie names. A test of what a second person may do
 * needs a second person on the same database, and the development sign-in has
 * one. Nobody is signed in who wasn't already: this build lets everyone in.
 */
const session: typeof dev.session = async (request) => {
  const signedIn = await dev.session(request)

  const named = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${AS}=`))
    ?.slice(AS.length + 1)

  const teammate = teammates.find((t) => t.id === named)
  return signedIn && teammate ? { ...signedIn, userId: teammate.id } : signedIn
}

/**
 * The app with sign-in stubbed (vite.config.e2e.ts uses this in place of
 * src/spool.server.ts). The app's own access list still decides who gets in.
 *
 * `E2E_TAGS=on` adds the objects and fields the browser tests of many-to-many
 * relations need (e2e/tags.ts), with the Tags record page in sections and a
 * role that sees it its own way (e2e/sections.ts), and the layouts of e2e/layouts.ts. e2e/serve.ts sets it, always on PGlite, which
 * makes their tables itself. Without it (`bun run demo`, `bun run dev:e2e`)
 * the config is the starter's, as its database and its Prisma contract are.
 * With `E2E_SCOPES=1` record scopes are laid over whichever of the two it is
 * (e2e/scoped.ts). With `E2E_MODULES=1` the Spool uses the example Approvals
 * module (examples/modules/approvals), set to approve deals: its browser half
 * is in every build (e2e/spool.ui.tsx), and shows only where its objects are.
 */
const base = process.env['E2E_TAGS'] === 'on' ? withLayouts(withSections(withTags(crm))) : crm
const MODULES = process.env['E2E_MODULES'] === '1'
const withModules = MODULES ? { ...base, modules: { approvals: { object: 'deals' } } } : base

export default defineSpool({
  crm: SCOPED ? scoped(withModules) : withModules,
  modules: MODULES ? [approvals] : [],
  extensions,
  database: databaseUrl(process.env) ? prisma({ contract }) : pglite(),
  files: flashdrive(),
  email: resend(),
  // With a key of its own (the browser tests set one) accounts can be connected without CipherStash.
  vault: process.env['VAULT_KEY'] ? aes() : cipherstash(),
  agents: process.env['E2E_ASSISTANT'] === 'stub' ? stubAgents() : swirls(),
  auth: { ...dev, session },
})
