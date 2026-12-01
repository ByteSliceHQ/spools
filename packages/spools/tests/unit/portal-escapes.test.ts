import { describe, expect, test } from 'bun:test'

// The escapes from a portal member's reach (`portalBookkeeping`, `asSystem`,
// `automationsAsServer` in src/server/scopes.ts) lift single framework calls.
// They never wrap the app's code (a hook through `fromHook`), a route's work,
// or a callback, except the config's automations, which are lifted by name.
// This reads the framework's source and fails for an escape that wraps them.

const src = new URL('../../src/server/', import.meta.url).pathname

/** What an escape is called with, when it is something it must never wrap. */
const WRAPPED_APP_CODE =
  /\b(portalBookkeeping|asSystem)\(\s*(fromHook|work\b|program\b|call\b|fireAutomations)/

describe('the portal escapes in framework code', () => {
  test('wrap no app code, route work or callback, and automations only by name', async () => {
    const found: string[] = []

    for await (const path of new Bun.Glob('**/*.ts').scan(src)) {
      const text = await Bun.file(`${src}${path}`).text()

      for (const [i, line] of text.split('\n').entries()) {
        if (WRAPPED_APP_CODE.test(line)) {
          found.push(`${path}:${i + 1}: ${line.trim()}`)
        }

        // `automationsAsServer` is for the config's automations and nothing else.
        if (
          /\bautomationsAsServer\(/.test(line) &&
          !/automationsAsServer\(fireAutomations\(/.test(line) &&
          !/export const automationsAsServer/.test(line)
        ) {
          found.push(`${path}:${i + 1}: ${line.trim()}`)
        }
      }
    }

    expect(found).toEqual([])
  })
})
