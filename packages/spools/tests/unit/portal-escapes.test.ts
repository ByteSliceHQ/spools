import { describe, expect, test } from 'bun:test'

// The escapes from a portal member's reach (`portalBookkeeping`, `asSystem`,
// `automationsAsServer` in src/server/scopes.ts) lift single framework calls.
// They never wrap the app's code (a hook through `fromHook`, the app's
// extensions), a route's work or a callback, except the config's automations,
// which are lifted by name. The runtime refuses to run the app's code under a
// lift that wasn't asked for by name (`appCodeMayRun` in runtime/access.ts,
// proven in tests/integration/portal-key-reach.test.ts); this reads the
// framework's and the adapters' source as a second check, and fails for an
// escape that wraps such code, however it is spelled: across lines, as a pipe
// step, or by providing `CurrentPortal` as null directly.

const root = new URL('../../src/', import.meta.url).pathname

/** What an escape's argument must never hold: the app's code, a route's work, a callback. */
const APP_CODE = /\bfromHook\(|\bhooks\(\)|\.extensions\b|\bwork\b|\bprogram\(|\bcall\(\)/

/** Where `CurrentPortal` may be provided as null: the escapes themselves, and a limiter's own table. */
const NULLS_ALLOWED: Readonly<Record<string, string>> = {
  'server/scopes.ts': 'asSystem, portalBookkeeping and automationsAsServer are defined here',
  'adapters/rate-limits/store/server.ts':
    "the limiter's own table calls (`limited`), a closure over its own store work",
}

/** Where an escape is passed as a pipe step rather than called: each lifts only what it is piped. */
const PIPED_ALLOWED: Readonly<Record<string, string>> = {
  'server/signals.ts': "`stamp` writes change signals, the framework's own table, as the system",
}

/** The text of each call of `name(` in `text`, from its opening parenthesis to the one that closes it. */
function callsOf(text: string, name: string): { at: number; argument: string }[] {
  const calls: { at: number; argument: string }[] = []
  const opening = new RegExp(`\\b${name}\\(`, 'g')

  for (const match of text.matchAll(opening)) {
    const start = (match.index ?? 0) + match[0].length
    let depth = 1
    let end = start

    while (end < text.length && depth > 0) {
      const char = text[end]
      depth += char === '(' ? 1 : char === ')' ? -1 : 0
      end++
    }

    calls.push({ at: match.index ?? 0, argument: text.slice(start, end - 1) })
  }

  return calls
}

const lineOf = (text: string, at: number) => text.slice(0, at).split('\n').length

/** The code without its strings and comments, every other character where it was: words in a message aren't code. */
const codeOf = (text: string) =>
  text.replace(/`[^`]*`|'[^'\n]*'|"[^"\n]*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (found) =>
    found.replace(/[^\n]/g, ' '),
  )

async function sources(): Promise<{ path: string; text: string }[]> {
  const found: { path: string; text: string }[] = []

  for (const folder of ['server', 'adapters']) {
    for await (const path of new Bun.Glob(`${folder}/**/*.{ts,tsx}`).scan(root)) {
      found.push({ path, text: codeOf(await Bun.file(`${root}${path}`).text()) })
    }
  }

  return found
}

describe('the portal escapes in framework and adapter code', () => {
  test('wrap no app code, route work or callback, across lines too', async () => {
    const found: string[] = []

    for (const { path, text } of await sources()) {
      for (const escape of ['portalBookkeeping', 'asSystem']) {
        for (const { at, argument } of callsOf(text, escape)) {
          if (APP_CODE.test(argument)) {
            found.push(`${path}:${lineOf(text, at)}: ${escape}(…) wraps the app's code`)
          }
        }
      }

      // The config's automations, and nothing else, are lifted by name.
      for (const { at, argument } of callsOf(text, 'automationsAsServer')) {
        if (!/^\s*fireAutomations\(/.test(argument)) {
          found.push(`${path}:${lineOf(text, at)}: automationsAsServer(…) lifts something else`)
        }
      }
    }

    expect(found).toEqual([])
  })

  test('provide `CurrentPortal` as null only where the escapes are defined', async () => {
    const found: string[] = []

    for (const { path, text } of await sources()) {
      for (const match of text.matchAll(/CurrentPortal\s*,\s*null/g)) {
        if (!Object.hasOwn(NULLS_ALLOWED, path)) {
          found.push(`${path}:${lineOf(text, match.index ?? 0)}`)
        }
      }
    }

    expect(found).toEqual([])
  })

  test('pipe an escape as a step only where it is known to lift the framework’s own work', async () => {
    const found: string[] = []

    for (const { path, text } of await sources()) {
      const lines = text.split('\n')

      // An escape named and not called: passed to a pipe, or handed on as a value.
      for (const match of text.matchAll(
        /\b(asSystem|portalBookkeeping|automationsAsServer)\b(?!\s*[(<:])/g,
      )) {
        const line = lines[lineOf(text, match.index ?? 0) - 1] ?? ''

        // Imports, exports, comments and the definitions themselves name it without using it.
        if (
          /^\s*import\b|^\s*export\s*\{|\bfrom\s|^\s*[A-Za-z]+,?\s*$/.test(line) ||
          /^\s*export const (asSystem|portalBookkeeping|automationsAsServer)\b/.test(line)
        ) {
          continue
        }

        if (!Object.hasOwn(PIPED_ALLOWED, path)) {
          found.push(`${path}:${lineOf(text, match.index ?? 0)}: ${line.trim()}`)
        }
      }
    }

    expect(found).toEqual([])
  })
})
