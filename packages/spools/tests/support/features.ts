import { contactTracking, mailbox, marketing, sequences } from '../../src/modules'

/** Every built-in module: what a test's Spool lists to be the whole CRM the starter is. */
export const everyFeature = [sequences, mailbox, marketing, contactTracking] as const

/** The built-in modules as keepers of tables, for `allTables` and `generatePrisma` given a config alone. */
export const featureKeepers = everyFeature.map((module) => ({
  tables: module.builtIn?.tables ?? [],
}))
