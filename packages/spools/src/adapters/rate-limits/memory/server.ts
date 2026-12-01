import { RateLimiter, type RateLimitAdapter } from '../../../server/runtime/rate-limit'

/**
 * Rate limits counted in this server's memory: what a Spool uses when it
 * chooses none. Each server instance keeps its own counts, and loses them when
 * it stops, so on a host that runs several instances (a serverless one, or
 * more than one container) N warm instances allow up to N times each limit.
 * A brake on one instance, not a guarantee: `storeRateLimits()` counts the
 * same on every instance.
 */
export const memoryRateLimits = (): RateLimitAdapter => ({
  id: 'memory',
  label: 'Rate limits in memory',
  layer: RateLimiter.memory,
})
