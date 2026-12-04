#!/usr/bin/env bun
/**
 * Builds `template/`, what a new Spool starts as, from the working Spool in
 * apps/starter. Run before the package is packed (`prepack`), so what people get
 * is what is developed and tested here.
 */
import { existsSync } from 'node:fs'
import { cp, mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const here = join(import.meta.dir, '..')
const starter = join(here, '../../apps/starter')
const out = join(here, 'template')

/** What is copied as it is. */
const FILES = [
  '.dockerignore',
  '.env.example',
  'Dockerfile',
  'crm.config.json',
  'crm.config.schema.json',
  'prisma.config.ts',
  'prisma',
  'scripts/seed.ts',
  'server.prod.ts',
  'src',
  'supabase/config.toml',
  'swirls',
  'tests',
  'vercel.json',
  'vite.config.ts',
]

/**
 * A headless Spool: the same backend with no interface (`--headless`). It has
 * none of the starter's pages, and a server of its own (overrides-headless).
 */
const HEADLESS_FILES = [
  '.env.example',
  'crm.config.json',
  'crm.config.schema.json',
  'prisma.config.ts',
  'prisma',
  'scripts/seed.ts',
  'src/app',
  'src/crm.types.ts',
  'src/spool.server.ts',
  'supabase/config.toml',
  'swirls',
  'tests',
]

/** What only an interface needs: a headless Spool installs none of it. */
const INTERFACE_PACKAGES = new Set([
  '@clerk/tanstack-react-start',
  '@tanstack/react-router',
  '@tanstack/react-start',
  'react',
  'react-dom',
  '@tailwindcss/vite',
  '@types/react',
  '@types/react-dom',
  '@vitejs/plugin-react',
  'nitro',
  'tailwindcss',
  'vite',
])

/** Scripts that build or serve the interface. */
const INTERFACE_SCRIPTS = new Set(['dev', 'build', 'start'])

/** Scripts that are about developing the framework. */
const NOT_SCRIPTS = new Set(['dev:e2e', 'demo'])

await rm(out, { recursive: true, force: true })

for (const file of FILES) {
  if (!existsSync(join(starter, file))) {
    throw new Error(`The template needs ${file}, which isn't in apps/starter.`)
  }

  await mkdir(dirname(join(out, file)), { recursive: true })
  await cp(join(starter, file), join(out, file), { recursive: true })
}

await cp(join(here, 'overrides'), out, { recursive: true })

// npm leaves dotfiles out of a package; src/main.ts puts the dot back.
for (const file of FILES.filter((f) => f.startsWith('.'))) {
  await rename(join(out, file), join(out, `_${file.slice(1)}`))
}

const manifest = await Bun.file(join(starter, 'package.json')).json()
const { version } = await Bun.file(join(here, '../spools/package.json')).json()
const root = await Bun.file(join(here, '../../package.json')).json()

const scripts = Object.fromEntries(
  Object.entries(manifest.scripts).filter(([name]) => !NOT_SCRIPTS.has(name)),
)

await Bun.write(
  join(out, 'package.json'),
  `${JSON.stringify(
    {
      name: 'my-crm',
      version: '0.0.0',
      private: true,
      type: 'module',
      engines: manifest.engines,
      scripts: {
        ...scripts,
        lint: 'bunx --bun oxlint --deny-warnings',
        check: 'bun run check-types && bun run lint && bun run crm:gen --no-emit && bun run test',
      },
      dependencies: { ...manifest.dependencies, '@swirls/spools': `^${version}` },
      devDependencies: {
        ...manifest.devDependencies,
        '@oxlint/plugins': root.devDependencies['@oxlint/plugins'],
        oxlint: root.devDependencies.oxlint,
      },
    },
    null,
    2,
  )}\n`,
)

// ── The headless template ───────────────────────────────────────────────────

const headless = join(here, 'template-headless')

await rm(headless, { recursive: true, force: true })

for (const file of HEADLESS_FILES) {
  if (!existsSync(join(starter, file))) {
    throw new Error(`The headless template needs ${file}, which isn't in apps/starter.`)
  }

  await mkdir(dirname(join(headless, file)), { recursive: true })
  await cp(join(starter, file), join(headless, file), { recursive: true })
}

await cp(join(here, 'overrides-headless'), headless, { recursive: true })

for (const file of HEADLESS_FILES.filter((f) => f.startsWith('.'))) {
  await rename(join(headless, file), join(headless, `_${file.slice(1)}`))
}

// The starter signs people in with Clerk through TanStack Start. A headless Spool reads
// Clerk's session from the request itself.
const spoolFile = join(headless, 'src/spool.server.ts')
const spoolText = await Bun.file(spoolFile).text()
const START_CLERK = "from '@swirls/spools/auth/clerk'"

if (!spoolText.includes(START_CLERK)) {
  throw new Error(
    "apps/starter/src/spool.server.ts no longer imports Clerk's adapter as the headless template expects.",
  )
}

await Bun.write(
  spoolFile,
  spoolText
    .replace(START_CLERK, "from '@swirls/spools/auth/clerk/backend'")
    .replace(' (and in spool.ui.ts when it has a browser\n * half)', '')
    .replace(', with their browser halves in spool.ui.ts', ''),
)

const without = (packages: Record<string, string>) =>
  Object.fromEntries(Object.entries(packages).filter(([name]) => !INTERFACE_PACKAGES.has(name)))

const clerkBackend = (await Bun.file(join(here, '../spools/package.json')).json()).peerDependencies[
  '@clerk/backend'
]

await Bun.write(
  join(headless, 'package.json'),
  `${JSON.stringify(
    {
      name: 'my-crm',
      version: '0.0.0',
      private: true,
      type: 'module',
      engines: manifest.engines,
      scripts: {
        dev: 'bun --watch src/server.ts',
        start: 'NODE_ENV=production bun src/server.ts',
        ...Object.fromEntries(
          Object.entries(scripts).filter(([name]) => !INTERFACE_SCRIPTS.has(name)),
        ),
        lint: 'bunx --bun oxlint --deny-warnings',
        check: 'bun run check-types && bun run lint && bun run crm:gen --no-emit && bun run test',
      },
      dependencies: {
        ...without(manifest.dependencies),
        '@clerk/backend': clerkBackend,
        '@swirls/spools': `^${version}`,
      },
      devDependencies: {
        ...without(manifest.devDependencies),
        '@oxlint/plugins': root.devDependencies['@oxlint/plugins'],
        oxlint: root.devDependencies.oxlint,
      },
    },
    null,
    2,
  )}\n`,
)

console.log(`✓ template, template-headless (@swirls/spools ^${version})`)
