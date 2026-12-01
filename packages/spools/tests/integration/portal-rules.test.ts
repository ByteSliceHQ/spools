import { beforeEach, expect, test } from 'bun:test'

import { Effect } from 'effect'

import * as api from '../../src/server/extension-api'
import { portalRoute } from '../../src/server/handlers'
import * as records from '../../src/server/records'
import { apiRoute as effectApiRoute } from '../../src/server/runtime/boundary'
import { Vault } from '../../src/server/runtime/vault'
import { asSystem } from '../../src/server/scopes'
import * as service from '../../src/server/service'
import { recordKey } from '../../src/server/signals'
import { spool } from '../../src/server/spool'
import { runTool } from '../../src/server/tools'
import { run } from '../../src/testing/run'
import { describe } from './portal-keys'
import {
  crewRequest,
  ids,
  installWorld,
  portalWorld,
  SIGNED_IN_AS,
  tokens,
  users,
} from './portal-world'

// Portals meet record rules, role access and change signals (tests/fixtures/portal.config.json:
// `checkins` with a partial uniqueness rule, an immutable code, an audited hours field with a
// readonly trail, a readonly field the app's hook sets, and a lock; append-only `notices`;
// `access.default` that keeps payments from teammates with no role and leaves jobs read-only;
// `assistant.deny` on clients, which the crew portal reads).

portalWorld()

type Work = () => Promise<unknown>
let work: Work = async () => null

/** A route whose code is whatever the test says, answering 201 with what it got. */
const route = portalRoute('crew', 'test.rules', async () =>
  Response.json({ answer: (await work()) ?? null }, { status: 201 }),
)

async function asCara(job: Work, options: { key?: string; body?: unknown } = {}) {
  work = job

  const request = crewRequest('/rules', {
    token: tokens.cara,
    method: 'POST',
    body: options.body ?? {},
    key: options.key,
  })

  const response = await route({ request, params: {} })

  return {
    status: response.status,
    replayed: response.headers.get('idempotent-replayed'),
    body: await response.json(),
  }
}

let codes = 0
const code = () => `C-${Date.now()}-${++codes}`

const checkIn = (values: Record<string, unknown> = {}) =>
  api.createRecord('checkins', { code: code(), crewId: ids.cara, jobId: ids.job, ...values }, null)

/** Ends every open check-in on the job, as the server, so a test starts with none. */
async function checkOutAll() {
  const open = await run(
    asSystem(records.listRecords({ objectKey: 'checkins', where: { out: null }, limit: 500 })),
  )

  for (const row of open) {
    await run(asSystem(records.updateRecord('checkins', row.id, { out: new Date().toISOString() })))
  }
}

beforeEach(async () => {
  await installWorld()
  await checkOutAll()
})

describe('a uniqueness rule', () => {
  test('refuses a second open check-in with 409 conflict, the rule and its message, and nothing else', async () => {
    expect((await asCara(() => checkIn())).status).toBe(201)

    const second = await asCara(() => checkIn())
    expect(second.status).toBe(409)

    expect(second.body).toEqual({
      error: 'conflict',
      rule: 'oneOpenCheckin',
      message: 'You are already checked in on this job.',
    })

    // Nothing of the database: no table, column or index name.
    expect(JSON.stringify(second.body)).not.toMatch(/checkins|crew_id|job_id|duplicate|constraint/)
  })

  test('an idempotent replay of the refused request is given the same 409', async () => {
    // Answers are kept with their bodies only when a vault seals them (src/server/idempotency.ts).
    await installWorld({
      vault: Vault.layerTest({
        encrypt: async (text) => `sealed:${Buffer.from(text).toString('base64')}`,
        decrypt: async (text) => Buffer.from(text.slice(7), 'base64').toString(),
      }),
    })

    await asCara(() => checkIn())
    const key = `rules-${Date.now()}`
    const body = { attempt: 1 }

    const first = await asCara(() => checkIn(), { key, body })
    const again = await asCara(() => checkIn(), { key, body })

    expect(first.status).toBe(409)
    expect(again.status).toBe(409)
    expect(again.replayed).toBe('true')
    expect(again.body).toEqual(first.body)
  })
})

describe('field and record rules hold for a member, who is a person', () => {
  test('an immutable field, a readonly field and the audit trail', async () => {
    const made = await asCara(() => checkIn({ hours: 2 }))
    const id = made.body.answer.id

    const recode = await asCara(() => api.updateRecord('checkins', id, { code: 'X' }, null))
    expect(recode).toMatchObject({ status: 400, body: { error: 'invalid' } })
    expect(recode.body.message).toBe("Code stays as it was first written and can't be changed.")

    const trail = await asCara(() => api.updateRecord('checkins', id, { trail: 'mine' }, null))
    expect(trail.body.message).toBe("Trail is kept by the CRM itself and can't be set here.")

    const stamped = await asCara(() => checkIn({ stampedBy: 'me' }))
    expect(stamped.body.message).toBe("Stamped By is kept by the CRM itself and can't be set here.")

    // The app's hook sets it: a hook's values are the app's own.
    const stored = await run(asSystem(records.getRecord('checkins', id)))
    expect(stored?.['stampedBy']).toBe('hook')

    // A member's change to an audited field leaves a line, in their name.
    await asCara(() => api.updateRecord('checkins', id, { hours: 3 }, null))
    const audited = await run(asSystem(records.getRecord('checkins', id)))
    expect(String(audited?.['trail'])).toMatch(/Cara Crew changed Hours: 2 → 3$/)
  })

  test('a lock, and an append-only object', async () => {
    const made = await asCara(() => checkIn())
    const id = made.body.answer.id
    // Checked out and closed in one change: the change that locks it is let through whole.
    const closing = { closed: true, out: new Date().toISOString() }
    expect((await asCara(() => api.updateRecord('checkins', id, closing, null))).status).toBe(201)

    const locked = await asCara(() => api.updateRecord('checkins', id, { hours: 9 }, null))
    expect(locked.status).toBe(400)

    expect(locked.body.message).toBe(
      'This check-in is locked (Closed is true): it can no longer be changed.',
    )

    const notice = await asCara(() =>
      api.createRecord('notices', { text: 'Gate open', jobId: ids.job }, null),
    )

    const changed = await asCara(() =>
      api.updateRecord('notices', notice.body.answer.id, { text: 'x' }, null),
    )

    expect(changed.body.message).toBe(
      'Notices stay as they were written: one can be added or deleted, not changed.',
    )
  })

  test('the server writes what a member may not: asSystem in the route', async () => {
    const made = await asCara(() => checkIn())
    const id = made.body.answer.id

    const system = await asCara(() =>
      api.asSystem(() => api.updateRecord('checkins', id, { trail: 'by the office' }, null)),
    )

    expect(system.status).toBe(201)

    expect((await run(asSystem(records.getRecord('checkins', id))))?.['trail']).toBe(
      'by the office',
    )
  })
})

/** Runs `work` with the crew portal reading fewer of an object's fields, as a config could say. */
async function unread<A>(objectKey: string, fields: readonly string[], work: () => Promise<A>) {
  const rules = spool().config.portals?.['crew']?.objects[objectKey]

  if (!rules) {
    throw new Error(`the fixture's crew portal names ${objectKey}`)
  }

  const was = rules.read
  rules.read = was.filter((field) => !fields.includes(field))

  try {
    return await work()
  } finally {
    rules.read = was
  }
}

describe('what a member is told names nothing they can’t read', () => {
  test('a lock whose condition they can’t read is described in no detail', async () => {
    const made = await asCara(() => checkIn())
    const id = made.body.answer.id

    await run(
      asSystem(
        records.updateRecord('checkins', id, { closed: true, out: new Date().toISOString() }),
      ),
    )

    const locked = await unread('checkins', ['closed'], () =>
      asCara(() => api.updateRecord('checkins', id, { hours: 9 }, null)),
    )

    expect(locked.status).toBe(400)
    expect(locked.body.message).toBe('This check-in is locked: it can no longer be changed here.')
  })

  test('an immutable or readonly field they can’t read is never compared with what it holds', async () => {
    const made = await asCara(() => checkIn())
    const id = made.body.answer.id
    const stored = await run(asSystem(records.getRecord('checkins', id)))
    await run(asSystem(records.updateRecord('checkins', id, { trail: 'T-1' })))

    // Sending what it holds would pass, and so tell them they guessed it: it is refused like any value.
    const code = await unread('checkins', ['code'], () =>
      asCara(() => api.updateRecord('checkins', id, { code: stored?.['code'] }, null)),
    )

    expect(code).toMatchObject({ status: 400, body: { error: 'invalid' } })

    const trail = await unread('checkins', ['trail'], () =>
      asCara(() => api.updateRecord('checkins', id, { trail: 'T-1' }, null)),
    )

    expect(trail).toMatchObject({ status: 400, body: { error: 'invalid' } })

    // Readable, the same value is no change, as for a teammate.
    const same = await asCara(() =>
      api.updateRecord('checkins', id, { code: stored?.['code'] }, null),
    )

    expect(same.status).toBe(201)
  })

  test('a dependent choice refused because of a field they can’t read doesn’t say what it holds', async () => {
    const stage = spool().config.objects['jobs']?.fields['stage']

    if (stage?.type !== 'select') {
      throw new Error('the fixture’s jobs have a stage select')
    }

    const was = { dependsOn: stage.dependsOn, options: stage.options }
    // Done only for a job whose amount is 999 (Cara's is 12345.67, which she can't read).
    stage.dependsOn = 'amount'
    stage.options = stage.options.map((o) => (o.value === 'done' ? { ...o, when: ['999'] } : o))

    try {
      const refused = await asCara(() => api.updateRecord('jobs', ids.job, { stage: 'done' }, null))
      expect(refused).toMatchObject({ status: 400, body: { error: 'invalid' } })
      expect(JSON.stringify(refused.body)).not.toMatch(/12345|Amount/)
    } finally {
      stage.dependsOn = was.dependsOn
      stage.options = was.options
    }
  })
})

describe('role access and portals are apart', () => {
  test("a member's reach is their portal's: no teammate role, and not `access.default`", async () => {
    // access.default leaves jobs read-only for a teammate with no role. A member is no such teammate.
    const moved = await asCara(() => api.updateRecord('jobs', ids.job, { stage: 'onSite' }, null))
    expect(moved.status).toBe(201)
  })

  test("a teammate with no role gets access.default, whatever a portal's members may do", async () => {
    // The framework's own write path, as a teammate's server function or route reaches it.
    const staff = effectApiRoute('test.staff', ({ user }) =>
      Effect.as(
        service.updateRecord('jobs', ids.job, { stage: 'done' }, user),
        Response.json({ ok: true }),
      ),
    )

    const response = await staff({
      request: new Request('https://crm.fitout.example/api/staff', {
        headers: { [SIGNED_IN_AS]: users.olive.id },
      }),
      params: {},
    })

    expect(response.status).toBe(500)

    expect(await response.json()).toEqual({
      ok: false,
      error: 'You can look at jobs but not change them.',
    })
  })

  test('`assistant.deny` and the portal allowlist are independent', async () => {
    const tool = await run(runTool('get', { objectKey: 'clients', id: ids.client }))
    expect(tool).toMatchObject({ ok: false, error: expect.stringContaining('Unknown object') })

    const member = await asCara(() => api.getRecord('clients', ids.client))
    expect(member.body.answer).toMatchObject({ name: 'Ada Client' })
  })
})

describe('change signals for a portal front end', () => {
  test('a member is told what changed of what they read, and nothing of the rest', async () => {
    const keys = [recordKey('jobs', ids.job), 'payments', recordKey('payments', ids.payment)]
    const first = await asCara(() => api.changedSince(keys))
    const token = first.body.answer.token as string

    expect(token.split('.').slice(1)).toEqual(['-', '-'])

    await run(asSystem(records.updateRecord('jobs', ids.job, { siteNotes: 'new gate code' })))
    await run(asSystem(records.updateRecord('payments', ids.payment, { amount: '501' })))

    const next = await asCara(() => api.changedSince(keys, token))
    expect(next.body.answer.changed).toEqual([recordKey('jobs', ids.job)])
  })
})
