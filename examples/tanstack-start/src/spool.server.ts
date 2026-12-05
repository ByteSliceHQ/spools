import { defineSpool } from '@swirls/spools'
import { devAuth } from '@swirls/spools/auth/dev'
import { pglite } from '@swirls/spools/database/pglite'
import { contactTracking, mailbox, marketing, sequences } from '@swirls/spools/modules'

import config from '../../../apps/starter/spool.config.json' with { type: 'json' }
import extensions from '../../../apps/starter/src/app/extensions'

/**
 * The Spool behind this app. It is the starter's CRM, config and code, on the two services that
 * need no account: a Postgres inside the server and the development sign-in.
 * An app of your own has its own spool.config.json and chooses real services
 * here (docs/adapters.md).
 */
export default defineSpool({
  config,
  extensions,
  auth: devAuth(),
  database: pglite(),
  modules: [sequences, mailbox, marketing, contactTracking],
})
