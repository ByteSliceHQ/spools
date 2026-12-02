import { expect, test } from 'bun:test'

// "3 minutes ago" depends on the clock and the locale, which differ between the
// server that draws a page and the browser that takes it over: written during
// render it makes React rebuild the tree. Pages write a moment with
// `<RelativeTime>` (src/crm/ui/kit.tsx), which draws the same fixed form on the
// server and the first render and the words after. This reads the browser code
// and fails for a page that calls `relativeTime(...)` itself.

const src = new URL('../../src/', import.meta.url).pathname

test('no page draws relative words during render: they go through <RelativeTime>', async () => {
  const found: string[] = []

  for (const folder of ['crm/ui', 'views', 'pages']) {
    for await (const path of new Bun.Glob(`${folder}/**/*.tsx`).scan(src)) {
      if (path === 'crm/ui/kit.tsx') {
        continue
      }

      const text = await Bun.file(`${src}${path}`).text()

      for (const [i, line] of text.split('\n').entries()) {
        if (/\brelativeTime\(/.test(line)) {
          found.push(`${path}:${i + 1}: ${line.trim()}`)
        }
      }
    }
  }

  expect(found).toEqual([])
})
