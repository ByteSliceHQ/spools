import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import * as records from '../../src/server/records'
import { asSystem } from '../../src/server/scopes'
import * as service from '../../src/server/service'
import { spoolConfig } from '../../src/server/spool'
import { Activity } from '../../src/server/store/tables'
import { db, run } from '../../src/testing/run'
import { useRulesSpool } from '../support/rules-spool'

// A line on a record's timeline is read by everyone who reads the record, and kept for good. It
// never names a record of an object one of them is kept from by role access: in the rules
// fixture the designer role and `assistant.deny` keep the ledger from them, and a message's
// `source` points at a ledger entry.

useRulesSpool()

const office = { id: 'user_pat', email: 'pat@example.com', name: 'Pat Office' }

/** Messages are append-only in the fixture: here they change, so a change line is written. */
beforeAll(() => {
  const messages = spoolConfig().objects['messages']

  if (messages) {
    messages.appendOnly = false
  }
})

afterAll(() => {
  const messages = spoolConfig().objects['messages']

  if (messages) {
    messages.appendOnly = true
  }
})

const ledger = async (path: string) =>
  (await run(asSystem(records.createRecord('ledger', { path }, 'seed')))).id

const message = async () =>
  (await run(asSystem(records.createRecord('messages', { body: 'Hello' }, 'seed')))).id

describe('a relation to an object someone is kept from', () => {
  test('a change says the field changed, never the record it now points at', async () => {
    const id = await message()
    const source = await ledger('Zed Hidden Ltd')

    await run(asSystem(service.updateRecord('messages', id, { sourceId: source }, office)))

    const lines = await run(asSystem(records.listActivities('messages', id)))
    expect(lines.map((line) => line.summary)).toContain('updated Source')
    expect(JSON.stringify(lines)).not.toContain('Zed Hidden')
  })

  test('lines written before are rewritten by `spools timeline redact`', async () => {
    const id = await message()

    const old = await db.insert(Activity, {
      objectKey: 'messages',
      recordId: id,
      kind: 'change',
      summary: 'changed Source to Ada Ledger',
      actor: 'Pat Office',
    })

    expect(await run(asSystem(service.redactHiddenTitles()))).toBeGreaterThanOrEqual(1)
    const lines = await run(asSystem(records.listActivities('messages', id)))
    expect(lines.find((line) => line.id === old.id)?.summary).toBe('updated Source')
    expect(JSON.stringify(lines)).not.toContain('to Ada Ledger')
  })

  test('a change line says which field it is about, so redact finds it under any label', async () => {
    const id = await message()
    const source = await ledger('Field Key Ltd')

    await run(asSystem(service.updateRecord('messages', id, { sourceId: source }, office)))
    const written = await db.find(Activity, { where: { recordId: id, kind: 'change' } })
    expect(written.some((line) => line.field === 'source')).toBe(true)

    // Written when the field was labelled otherwise (or by an older version, before it was hidden).
    const renamed = await db.insert(Activity, {
      objectKey: 'messages',
      recordId: id,
      kind: 'change',
      field: 'source',
      summary: 'changed Origin to Ada Ledger',
      actor: 'Pat Office',
    })

    await run(asSystem(service.redactHiddenTitles()))
    const [line] = await db.find(Activity, { where: { id: renamed.id } })
    expect(line?.summary).toBe('updated Source')
  })
})
