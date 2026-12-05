#!/usr/bin/env bun
/**
 * Does what someone starting a Spool does, with the packages as they would be
 * published: builds and packs them, looks inside, makes a new Spool from the
 * tarballs in a folder of its own, then checks it, seeds it and asks its API.
 * It never publishes.
 *
 *   bun run check:package            needs nothing but Bun
 *   bun run check:package --image    builds its Docker image too, and starts it
 *   bun run check:package --keep     leaves the new Spool where it is
 */
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { $ } from 'bun'

const root = resolve(import.meta.dirname, '..')
const temporaryRoot = await mkdtemp(join(tmpdir(), 'spools-package-'))
const app = join(temporaryRoot, 'my-app')

// Nothing from the environment this is run in: a new Spool has no keys.
const env = {
  PATH: process.env.PATH ?? '',
  HOME: process.env.HOME ?? '',
  TMPDIR: process.env.TMPDIR ?? '/tmp',
  CI: '1',
}

function step(what: string) {
  console.log(`\n── ${what}`)
}

/** Packs a package and lists the files in it. */
async function pack(directory: string, name: string) {
  await $`bun pm pack --destination ${temporaryRoot} --quiet`.cwd(join(root, directory)).quiet()
  const [tarball] = [...new Bun.Glob(`*${name}-[0-9]*.tgz`).scanSync({ cwd: temporaryRoot })]

  if (!tarball) {
    throw new Error(`${directory} was not packed`)
  }

  const listing = await $`tar -tzf ${join(temporaryRoot, tarball)}`.text()
  const paths = listing.split('\n').flatMap((path) => path.replace(/^package\//, '') || [])
  return { tarball, paths }
}

function checkContents(
  name: string,
  paths: readonly string[],
  { required, forbidden }: { required: readonly string[]; forbidden: (path: string) => boolean },
) {
  const missing = required.filter((path) => !paths.includes(path))
  const unwanted = paths.filter(forbidden)

  if (missing.length > 0) {
    throw new Error(`${name} is missing:\n${missing.join('\n')}`)
  }

  if (unwanted.length > 0) {
    throw new Error(`${name} contains:\n${unwanted.join('\n')}`)
  }

  console.log(`✓ ${name}: ${paths.length} files`)
}

let server: Bun.Subprocess | undefined

try {
  step('Build and pack')
  await $`bun run build`.cwd(join(root, 'packages/spools')).quiet()
  const spools = await pack('packages/spools/dist', 'spools')

  checkContents('@swirls/spools', spools.paths, {
    required: [
      'index.js',
      'index.d.ts',
      'adapter.js',
      'extensions.js',
      'cli/main.js',
      'server/entry.js',
      'headless.js',
      'client.js',
      'query.js',
      'react.js',
      'state.js',
      'start-client.js',
      'api/http.js',
      'server/http.js',
      'adapters/auth/clerk/backend.js',
      'package.json',
      'README.md',
      'LICENSE',
      'NOTICE',
    ],
    forbidden: (path) =>
      (/\.tsx?$/.test(path) && !path.endsWith('.d.ts')) || /\.(test|map)\b|(^|\/)\.env/.test(path),
  })

  const create = await pack('packages/create-spools', 'create-spools')

  checkContents('@swirls/create-spools', create.paths, {
    required: [
      'src/main.ts',
      'template/package.json',
      'template/_gitignore',
      'template/src/spool.server.ts',
      'template/src/server.ts',
      'template/examples/client.ts',
    ],
    forbidden: (path) =>
      /(^|\/)\.env$|\.data\/|node_modules\/|^template-headless\/|src\/routes\/|e2e\//.test(path),
  })

  step('Create')
  await $`tar -xzf ${create.tarball}`.cwd(temporaryRoot)

  await $`bun ${join(temporaryRoot, 'package/src/main.ts')} ${app} --no-install --yes`
    .cwd(temporaryRoot)
    .env(env)

  const manifestFile = Bun.file(join(app, 'package.json'))
  const manifest = await manifestFile.json()
  manifest.dependencies['@swirls/spools'] = `file:./${spools.tarball}`
  await cp(join(temporaryRoot, spools.tarball), join(app, spools.tarball))
  await Bun.write(manifestFile, JSON.stringify(manifest, null, 2))
  await $`bun install`.cwd(app).env(env).quiet()
  await $`bunx spools init --name Scaffold --domain example.com --yes`.cwd(app).env(env).quiet()

  // No web framework is installed, so nothing it loads may ask for one.
  for (const name of ['@tanstack/react-start', '@tanstack/react-router', 'vite', 'react-dom']) {
    if (await Bun.file(join(app, 'node_modules', name, 'package.json')).exists()) {
      throw new Error(`A new Spool installed ${name}`)
    }
  }

  step('The check an agent is told to run')
  // Types, lint, config and tests, with nothing installed but what the Spool depends on.
  await $`bun run check`.cwd(app).env(env).quiet()

  step('A production server without keys refuses to start')
  const refused = await $`bun run start`.cwd(app).env(env).nothrow().quiet()

  if (refused.exitCode === 0) {
    throw new Error('It started')
  }

  for (const missing of ['CLERK_SECRET_KEY is not set', 'CS_WORKSPACE_CRN is not set']) {
    if (!refused.stderr.toString().includes(missing)) {
      throw new Error(`It failed otherwise:\n${refused.stderr.toString()}`)
    }
  }

  if (process.argv.includes('--image')) {
    step('Docker image')
    await $`docker build --quiet --tag spools-check .`.cwd(app).env(env).quiet()

    const bare = await $`docker run --rm spools-check`.nothrow().quiet()

    if (bare.exitCode === 0) {
      throw new Error("The image started with nobody's keys")
    }

    // Not a real Clerk instance: enough to start, and to refuse whoever is not signed in.
    const keys = [
      'DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres',
      'CLERK_PUBLISHABLE_KEY=pk_test_ZXhhbXBsZS5jbGVyay5hY2NvdW50cy5kZXYk',
      'CLERK_SECRET_KEY=sk_test_placeholder',
      // Nor a real CipherStash workspace: nothing is sealed here.
      'CS_WORKSPACE_CRN=crn:placeholder',
      'CS_CLIENT_ID=placeholder',
      'CS_CLIENT_KEY=placeholder',
      'CS_CLIENT_ACCESS_KEY=placeholder',
    ].flatMap((variable) => ['--env', variable])

    const container = (
      await $`docker run --detach --rm --publish 127.0.0.1::3000 ${keys} spools-check`.text()
    ).trim()

    try {
      const address = (await $`docker port ${container} 3000`.text()).trim().split('\n')[0]
      const ask = (path: string) => fetch(`http://${address}${path}`, { redirect: 'manual' })
      let healthy = false

      for (let tries = 0; tries < 60 && !healthy; tries++) {
        healthy = await ask('/healthz').then(
          (response) => response.ok,
          () => false,
        )

        await Bun.sleep(500)
      }

      const listing = await ask('/api/v1')
      const records = await ask('/api/v1/records.list')

      if (!healthy || listing.status !== 200 || records.status !== 401) {
        throw new Error(
          `Expected the API to list its operations and refuse a stranger; got ${listing.status}, and ${records.status} from records.list`,
        )
      }
    } finally {
      await $`docker stop ${container}`.nothrow().quiet()
    }
  }

  step('Seed and serve')
  await $`bun run db:seed`.cwd(app).env(env)
  const apiPort = 3900 + Math.floor(Math.random() * 90)

  server = Bun.spawn(['bun', 'src/server.ts'], {
    cwd: app,
    env: { ...env, PORT: String(apiPort) },
    stdout: 'ignore',
    stderr: 'inherit',
  })

  async function askApi(path: string) {
    for (let tries = 0; tries < 60; tries++) {
      const response = await fetch(`http://localhost:${apiPort}${path}`).catch(() => null)

      if (response) {
        return { status: response.status, body: await response.text() }
      }

      await Bun.sleep(500)
    }

    throw new Error('The server never answered')
  }

  for (const { path, status, holds } of [
    { path: '/healthz', status: 200, holds: '' },
    { path: '/api/v1', status: 200, holds: 'records.list' },
    { path: '/api/v1/openapi.json', status: 200, holds: '"openapi":"3.1.0"' },
    { path: '/api/v1/brand.get', status: 200, holds: '"data"' },
    // The development sign-in is whoever asks, so a teammate's read is answered.
    {
      path: `/api/v1/records.list?input=${encodeURIComponent('{"objectKey":"contacts"}')}`,
      status: 200,
      holds: '"rows"',
    },
    // It has no pages.
    { path: '/', status: 404, holds: '' },
  ]) {
    const answer = await askApi(path)

    if (answer.status !== status || !answer.body.includes(holds)) {
      throw new Error(
        `${path} answered ${answer.status} without "${holds}": ${answer.body.slice(0, 300)}`,
      )
    }

    console.log(`✓ ${path}`)
  }

  console.log('\nValidated the packed @swirls/spools and @swirls/create-spools')
} finally {
  server?.kill()
  await server?.exited

  if (process.argv.includes('--keep')) {
    console.log(`Kept: ${app}`)
  } else {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}
