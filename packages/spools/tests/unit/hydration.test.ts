import { describe, expect, setSystemTime, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { fixedTime, relativeTime } from '../../src/crm/ui/kit'
import { ActivityList } from '../../src/crm/ui/workspace'

// A record page's timeline is drawn on the server and taken over by the browser. Relative
// words ("just now", "1 minute ago") depend on the clock and the locale, which differ between
// the two, and React rebuilds the tree over a difference (a hydration mismatch). The server
// and the browser's first render write the same fixed time; the words come once mounted.

const at = new Date('2026-12-01T09:30:12Z')

const item = {
  id: 'a1',
  objectKey: 'jobs',
  recordId: 'r1',
  kind: 'call',
  summary: 'called the client',
  body: null,
  actor: 'Pat',
  actorId: 'user_pat',
  occurredAt: null,
  outcome: null,
  externalId: null,
  scope: null,
  createdAt: at,
}

/** The timeline drawn as the server draws it, at a moment of the clock. */
const drawnAt = (now: Date) => {
  setSystemTime(now)

  try {
    return renderToString(createElement(ActivityList, { items: [item] }))
  } finally {
    setSystemTime()
  }
}

describe('a time on the timeline', () => {
  test('is the same fixed text and dateTime whenever and wherever it is drawn first', () => {
    const soon = drawnAt(new Date('2026-12-01T09:30:30Z'))
    const later = drawnAt(new Date('2026-12-01T09:31:40Z'))

    // What "now" was makes no difference to the first render, so it matches the server's.
    expect(soon).toBe(later)
    expect(soon).toContain(`dateTime="${at.toISOString()}"`)
    expect(soon).toContain(fixedTime(at))
    expect(soon).not.toMatch(/just now|ago/)
  })

  test('the words it switches to after mounting are the relative ones', () => {
    setSystemTime(new Date('2026-12-01T09:31:40Z'))

    try {
      expect(relativeTime(at)).toMatch(/minute/)
    } finally {
      setSystemTime()
    }

    expect(fixedTime(at)).toBe('2026-12-01 09:30 UTC')
  })
})
