import { defineConfig } from 'vitest/config'

/**
 * Vitest runs the laws only (tests/laws): TanStack Oracles is built on it.
 * Every other test in this package runs under `bun test`.
 */
export default defineConfig({
  test: {
    include: ['tests/laws/**/*.law.ts'],
    // One Spool for each process, and a PGlite has one connection.
    fileParallelism: false,
  },
})
