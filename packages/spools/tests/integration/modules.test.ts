import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import starter from '../../../../apps/starter/crm.config.json'
import starterExtensions from '../../../../apps/starter/src/app/extensions'
import { approvalHandlers } from '../../../../examples/modules/approvals/api'
import { approvals } from '../../../../examples/modules/approvals/approvals.server'
import { Decisions } from '../../../../examples/modules/approvals/tables'
import { devAuth } from '../../src/adapters/auth/dev/server'
import type { Extensions } from '../../src/crm/extensions'
import { moduleTable } from '../../src/crm/modules'
import {
  createRecord,
  getRecord,
  listRecords,
  moduleTables,
  runTarget,
  updateRecord,
} from '../../src/server/extension-api'
import { disposeRuntime } from '../../src/server/runtime/app'
import { ExtensionError } from '../../src/server/runtime/errors'
import * as service from '../../src/server/service'
import { defineSpool, type Spool, spool } from '../../src/server/spool'
import { id, text } from '../../src/server/store/table'
import { failure, installStandIns } from '../../src/testing/run'
import { type FixtureStore, OPENING, openFixtureStore } from '../support/fixture-store'

/**
 * The example Approvals module (examples/modules/approvals) in a Spool of its
 * own: the starter's config and code, with the module set to approve deals.
 * Its hooks, handlers, run targets, automations, private table, settings and
 * endpoint all run on a real store: the one TEST_STORE names. On Postgres that
 * is a database of its own (`_modules`), as the starter's schema has no
 * module's tables: its schema is the composed Spool's, with the module's
 * object and private table, written and pushed by Prisma as `spools gen` and
 * `db:push` would for an app that uses the module (tests/support/fixture-store.ts).
 */

/** What the app's own hooks were handed, in order: to see that they run after the module's. */
const seen: string[] = []

const app: Extensions = {
  ...starterExtensions,
  hooks: {
    ...starterExtensions.hooks,
    beforeCreate: (event) => {
      if (event.objectKey === 'approvalRequests') {
        seen.push(`app beforeCreate: status ${String(event.values['status'])}`)
      }

      return starterExtensions.hooks?.beforeCreate?.(event)
    },
    beforeUpdate: ({ objectKey }) => {
      if (objectKey === 'approvalRequests') {
        seen.push('app beforeUpdate')
      }
    },
  },
}

let before: Spool
let opened: FixtureStore

beforeAll(async () => {
  before = spool()

  opened = await openFixtureStore('modules', {
    crm: { ...starter, modules: { approvals: { object: 'deals' } } },
    extensions: app,
    modules: [approvals],
    auth: devAuth(),
  })

  await installStandIns({})
}, OPENING)

afterAll(async () => {
  defineSpool({ ...before, crm: before.config })
  await disposeRuntime()
  await opened.close()
})

const actor = { id: 'user_ada', email: 'ada@example.com', name: 'Ada' }

describe('a module in a running Spool', () => {
  test("its table is made with the rest, and isn't a CRM object", async () => {
    // The store makes its tables when it is first used.
    expect(await moduleTables.count(Decisions)).toBe(0)

    const tables = await opened.sql.query<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'approval%' ORDER BY 1",
    )

    expect(tables.map((r) => r.name)).toEqual(['approval_requests', 'approvals_decisions'])
    expect(Object.keys(spool().config.objects)).not.toContain('approvalsDecisions')
  })

  test('its settings are read by its server code', () => {
    expect(approvals.settings?.read()).toEqual({ object: 'deals' })
  })

  test('the module hook runs before the app hook, which sees what it returned', async () => {
    seen.length = 0

    const made = await createRecord(
      'approvalRequests',
      { title: 'Direct', status: 'approved' },
      actor,
    )

    expect(made['status']).toBe('pending')
    expect(seen).toEqual(['app beforeCreate: status pending'])
  })

  test('a deal goes through approval: action, handler, hook, private table, automation', async () => {
    const deal = await createRecord('deals', { title: 'Big one' }, actor)

    // The action the module added to deals.
    const requested = await runTarget('approval:request', {
      objectKey: 'deals',
      record: deal,
      actor,
      trigger: 'action:requestApproval',
    })

    expect(requested.message).toStartWith('Sent for approval')
    expect((await getRecord('deals', deal.id))?.['approval']).toBe('pending')

    const [request] = await listRecords({
      objectKey: 'approvalRequests',
      where: { subject: deal.id },
    })

    expect(request?.['status']).toBe('pending')

    // The module's handler, as the Approve button runs it.
    const approved = await runTarget('local:approvalsApprove', {
      objectKey: 'approvalRequests',
      record: request ?? deal,
      actor,
      trigger: 'action:approve',
    })

    expect(approved.message).toBe('Approved')

    // The module's afterUpdate hook kept the decision in its own table.
    const decisions = await moduleTables.find(Decisions, {
      where: { requestId: request?.id ?? '' },
    })

    expect(decisions.map((d) => [d.decision, d.decidedBy])).toEqual([['approved', actor.id]])

    // Its automation, on approvalRequests.updated, set the deal's field.
    expect((await getRecord('deals', deal.id))?.['approval']).toBe('approved')
  })

  test('a before hook of the module that throws refuses the change, and the app hook does not run', async () => {
    const request = await createRecord('approvalRequests', { title: 'Settled' }, actor)
    await updateRecord('approvalRequests', request.id, { status: 'rejected' }, actor)
    seen.length = 0

    const refused = await failure(
      service.updateRecord('approvalRequests', request.id, { status: 'approved' }, actor),
    )

    expect(refused).toBeInstanceOf(ExtensionError)

    expect(refused instanceof ExtensionError ? String(refused.cause) : '').toContain(
      'This request was already rejected.',
    )

    expect(seen).toEqual([])
    expect((await getRecord('approvalRequests', request.id))?.['status']).toBe('rejected')
  })

  test("the module's endpoint answers with the request and its decisions", async () => {
    const request = await createRecord('approvalRequests', { title: 'Asked' }, actor)
    await updateRecord('approvalRequests', request.id, { status: 'approved' }, actor)

    const response = await approvalHandlers.GET({
      request: new Request(`http://localhost/api/approvals/${request.id}`),
      params: { id: request.id },
    })

    expect(response.status).toBe(200)

    expect(await response.json()).toEqual({
      id: request.id,
      status: 'approved',
      decisions: [{ decision: 'approved', decidedBy: actor.id }],
    })
  })

  test("a module's table is reached only while the Spool uses the module", async () => {
    const Stray = moduleTable('stray', {
      model: 'Row',
      name: 'rows',
      columns: { id: id(), body: text() },
    })

    await expect(moduleTables.find(Stray)).rejects.toThrow(
      `The table "stray_rows" is module "stray"'s, which this Spool doesn't use`,
    )

    await moduleTables.update(
      Decisions,
      { where: { decision: 'approved' } },
      { decidedBy: 'someone' },
    )

    expect(await moduleTables.count(Decisions, { where: { decidedBy: 'someone' } })).toBe(2)
    expect(await moduleTables.remove(Decisions, { where: { decidedBy: 'someone' } })).toBe(2)
    expect(await moduleTables.first(Decisions, { where: { decidedBy: 'someone' } })).toBeNull()
  })
})
