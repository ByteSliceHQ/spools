import { expect, test } from 'bun:test'

// A Spool can run with no web framework at all: its own design on another
// framework, a mobile app, a script (docs/headless.md). That holds only while
// nothing on the server's side imports one. TanStack Start is bound in exactly
// two kinds of file: src/start.ts, and the server functions (*.functions.ts),
// which only bind an operation that is defined without it. Lint says so as you
// type; this reads the source and fails for a file lint's overrides miss.

const src = new URL('../../src/', import.meta.url).pathname

/** An import (or re-export) of a web framework or of React, on one line or at the end of several. */
const FRAMEWORK =
  /\bfrom\s+['"](@tanstack\/[^'"]+|react|react-dom|react\/[^'"]+|react-dom\/[^'"]+)['"]/

/** What the browser draws with, which the server has no business importing either. */
const INTERFACE = /\bfrom\s+['"][./]+(?:[\w-]+\/)*(?:crm\/ui|views|pages)\//

const BINDINGS = (path: string) => path.endsWith('.functions.ts')

// The one adapter that needs TanStack Start today: Clerk reads its session through Clerk's Start middleware.
const KNOWN = new Set(['adapters/auth/clerk/server.ts'])

test('the server imports no web framework and nothing of the interface', async () => {
  const found: string[] = []

  for (const pattern of [
    'server/**/*.ts',
    'api/**/*.ts',
    'cli/**/*.ts',
    'crm/*.ts',
    'adapters/**/server.ts',
    'adapters/**/keyring.ts',
    'testing/**/*.ts',
    '{index,extensions,module,adapter,http,operations,client}.ts',
  ]) {
    for await (const path of new Bun.Glob(pattern).scan(src)) {
      if (BINDINGS(path) || KNOWN.has(path)) {
        continue
      }

      const text = await Bun.file(`${src}${path}`).text()

      for (const [i, line] of text.split('\n').entries()) {
        // Only a statement imports: a comment that shows one, or a string a generator writes, does not.
        if (!/^\s*(import\b|export\b|\}\s*from\b)/.test(line)) {
          continue
        }

        if (FRAMEWORK.test(line) || INTERFACE.test(line)) {
          found.push(`${path}:${i + 1}: ${line.trim()}`)
        }
      }
    }
  }

  expect(found).toEqual([])
})

test('a server function only binds an operation', async () => {
  const found: string[] = []

  for await (const path of new Bun.Glob('server/*.functions.ts').scan(src)) {
    const text = await Bun.file(`${src}${path}`).text()

    // Its program lives in src/server/operations, where every other way in finds it too.
    if (/\bfrom\s+['"]effect['"]/.test(text)) {
      found.push(`${path}: imports effect, so it holds a program of its own`)
    }

    if (!/from '\.\/operations\//.test(text)) {
      found.push(`${path}: binds no operation`)
    }
  }

  expect(found).toEqual([])
})

test('what a headless Spool loads reaches no web framework, however far its imports go', async () => {
  // Everything a server with no interface imports: the Spool, the HTTP API, the app's own handlers and
  // extensions, and every adapter but Clerk's for TanStack Start. Bundled with packages left outside, what remains of an
  // import of one is its name.
  const entrypoints = [
    'index.ts',
    'extensions.ts',
    'module.ts',
    'adapter.ts',
    'server/entry.ts',
    'server/http.ts',
    'server/handlers.ts',
    'server/operations/index.ts',
    'server/runtime/index.ts',
    // The whole server of a Spool with no interface, and Clerk as such a Spool signs people in.
    'headless.ts',
    'adapters/auth/clerk/backend.ts',
  ]

  for await (const path of new Bun.Glob('adapters/**/server.ts').scan(src)) {
    if (!KNOWN.has(path)) {
      entrypoints.push(path)
    }
  }

  const built = await Bun.build({
    entrypoints: entrypoints.map((path) => `${src}${path}`),
    target: 'bun',
    packages: 'external',
    splitting: true,
  })

  expect(built.success).toBe(true)

  const reached = new Set<string>()

  for (const output of built.outputs) {
    for (const [, name] of (await output.text()).matchAll(
      /\bfrom\s*["'](@tanstack\/[^"']+|react|react-dom|react\/[^"']+|react-dom\/[^"']+)["']/g,
    )) {
      reached.add(name ?? '')
    }
  }

  expect([...reached]).toEqual([])
})

// src/start.ts is loaded in the browser as well as on the server. Anything it does with
// the server's half of TanStack Start outside a `.server(...)` keeps that half, and React's
// server renderer with it, in the browser's copy, and the page then never comes to life.
test('the Start binding uses the server only where the browser copy drops it', async () => {
  const text = await Bun.file(`${src}start.ts`).text()
  const named = /import\s*\{([^}]+)\}\s*from\s*'@tanstack\/react-start\/server'/.exec(text)
  const names = (named?.[1] ?? '').split(',').map((name) => name.trim())
  const outside = text.replace(/\.server\(\s*\([^)]*\)\s*=>\s*\{[\s\S]*?\n\}\)/g, '')

  expect(names.length).toBeGreaterThan(0)

  for (const name of names.filter(Boolean)) {
    expect(outside.split(name).length - 1, name).toBe(1)
  }
})

// src/start-client.ts is loaded in the browser as well: the API it asks in-process on the
// server must be named only inside `.server(...)`, or the whole server comes with it.
test('the Start client names the server only where the browser copy drops it', async () => {
  const text = await Bun.file(`${src}start-client.ts`).text()
  const start = text.indexOf('.server(')
  const end = text.indexOf('\n  })', start)

  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)

  const outside = (text.slice(0, start) + text.slice(end)).replace(/^import .*$/gm, '')

  for (const name of ['httpApi', 'getRequest']) {
    expect(outside.includes(name), name).toBe(false)
    expect(text.slice(start, end).includes(name), name).toBe(true)
  }
})

test('the query options import no framework and nothing of the server', async () => {
  const text = await Bun.file(`${src}query.ts`).text()
  const imports = [...text.matchAll(/^import (type )?[^;]*? from '([^']+)'/gms)]

  expect(imports.map((found) => [found[1] ?? '', found[2]])).toEqual([['type ', './client']])
})
