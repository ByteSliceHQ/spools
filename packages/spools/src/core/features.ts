/**
 * The feature sets the framework has built in and a Spool opts into: each is a
 * module from `@swirls/spools/modules`, listed in `modules` in
 * src/spool.server.ts. Without its module a feature has no tables, answers no
 * operation or route, runs no schedule, and its part of spool.config.json is
 * refused. Pure: a front end reads which are on from `session.get`.
 */
export const FEATURES = ['sequences', 'mailbox', 'marketing', 'contactTracking'] as const

export type Feature = (typeof FEATURES)[number]

/** What each is called, as staff and messages say it. */
export const FEATURE_LABELS: Record<Feature, string> = {
  sequences: 'Email sequences',
  mailbox: 'Mailbox and calendar sync',
  marketing: 'Marketing',
  contactTracking: 'Contact tracking',
}

/** What to do about a feature that is off, for the end of a message. */
export const featureHint = (feature: Feature): string =>
  `Add "${feature}" from @swirls/spools/modules to "modules" in src/spool.server.ts.`
