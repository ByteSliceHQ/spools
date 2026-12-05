import type { Feature } from './core/features'
import { FEATURE_LABELS } from './core/features'
import { defineModule, type SpoolModule } from './core/modules'
import { featureTables } from './server/store/tables'

/**
 * The feature sets the framework has built in, as modules a Spool lists in
 * src/spool.server.ts:
 *
 *   import { contactTracking, mailbox, marketing, sequences } from '@swirls/spools/modules'
 *
 *   defineSpool({ config, modules: [sequences, mailbox, marketing, contactTracking], ... })
 *
 * A Spool without one has none of it: no tables, no operations or routes, no
 * schedule, and its part of spool.config.json is refused. docs/modules.md
 */
const builtIn = <const Name extends Feature>(feature: Name): SpoolModule<Name, never> => {
  const made = defineModule({ name: feature, label: FEATURE_LABELS[feature] })

  return {
    name: made.name,
    label: made.label,
    settings: made.settings,
    configFor: made.configFor,
    extensions: made.extensions,
    tables: made.tables,
    builtIn: { feature, tables: featureTables[feature] },
  }
}

/**
 * Email sequences: `campaigns` in spool.config.json, enrolment (`"run": "campaign:<key>"`),
 * unsubscribing and the suppression list. docs/campaigns.md
 */
export const sequences = builtIn('sequences')

/** Teammates' mail and calendars on the records they are about, and sending from their mailbox. docs/mailbox.md */
export const mailbox = builtIn('mailbox')

/** The website's tags, social posts and ad results: `marketing` in spool.config.json. docs/marketing.md */
export const marketing = builtIn('marketing')

/** Calls and meetings logged by hand, and the report of what each teammate did. */
export const contactTracking = builtIn('contactTracking')
