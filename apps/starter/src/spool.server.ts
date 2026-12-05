import { defineSpool } from '@swirls/spools'
import { swirls } from '@swirls/spools/agents/swirls'
import { clerk } from '@swirls/spools/auth/clerk/backend'
import { devAuth } from '@swirls/spools/auth/dev'
import { pglite } from '@swirls/spools/database/pglite'
import { databaseUrl } from '@swirls/spools/database/postgres'
import { prisma } from '@swirls/spools/database/prisma'
import { resend } from '@swirls/spools/email/resend'
import { flashdrive } from '@swirls/spools/files/flashdrive'
import { contactTracking, mailbox, marketing, sequences } from '@swirls/spools/modules'
import { cipherstash } from '@swirls/spools/vault/cipherstash'

import contract from '../prisma/schema.json' with { type: 'json' }
import config from '../spool.config.json' with { type: 'json' }
import extensions from './app/extensions'

/**
 * Your Spool: the config, your own code and the services it runs on. To change
 * a service, change its adapter here. See docs/adapters.md. Feature sets that
 * plug in are listed in `modules`, in the order their hooks run. See
 * docs/modules.md.
 */

// A copy with no keys still runs on your machine: a database inside the server, and a sign-in that
// lets you straight in. In a build this is always "production", so a deployment that is missing its
// keys refuses to start instead of falling back to either.
const development = process.env['NODE_ENV'] !== 'production'
const isSet = (name: string) => !!process.env[name] && !process.env[name]?.endsWith('...')

export default defineSpool({
  config,
  extensions,
  auth: development && !isSet('CLERK_SECRET_KEY') ? devAuth() : clerk(),
  database: development && !databaseUrl(process.env) ? pglite() : prisma({ contract }),
  files: flashdrive(),
  email: resend(),
  vault: cipherstash(),
  agents: swirls(),
  // What makes this Spool a CRM. Take one out and its tables, operations and schedule go with it.
  modules: [sequences, mailbox, marketing, contactTracking],
})
