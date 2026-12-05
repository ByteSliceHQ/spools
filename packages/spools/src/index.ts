/**
 * Spools: a composable framework for building a Spool. An app describes its Spool
 * with `defineSpool` in src/spool.server.ts. See docs/architecture.md.
 */
export type { PublicSpoolConfig } from './core/config'
export type { Filters } from './core/filters'
export { defineSpool, type Spool, type SpoolOptions } from './server/spool'
