import { expect, test } from 'bun:test'

import { Effect, Layer } from 'effect'

import { toolsHandlers } from '../../src/api/tools'
import { runTarget } from '../../src/server/actions'
import * as files from '../../src/server/files'
import * as records from '../../src/server/records'
import { Agents } from '../../src/server/runtime/agents'
import * as service from '../../src/server/service'
import { Store } from '../../src/server/store/store'
import { Activity, FileUpload } from '../../src/server/store/tables'
import * as workspace from '../../src/server/workspace'
import {
  as,
  befores,
  drive,
  grants,
  ids,
  installWorld,
  people,
  scopedWorld,
  sent,
  sightings,
  sys,
  TOOL_TOKEN,
  unattended,
} from './scopes-world'

// What happens outside the database can't be taken back: an email that went, a
// workflow that started, a file the store was handed, the app's own code. So
// whether a person may make the change is settled before any of it, not when
// the first write to the database comes back refused.

scopedWorld()

const { nora, ned, sam, otto } = people

const record = async (objectKey: string, id: string) => {
  const found = await sys(records.getRecord(objectKey, id))

  if (!found) {
    throw new Error(`The world has no ${objectKey} ${id}`)
  }

  return found
}

/** How many lines a record's timeline holds, as the server itself sees it. */
const lines = (recordId: string) =>
  sys(Store.use((store) => store.count(Activity, { where: { recordId } })))

/** What the file store was asked to change since `from`: every call that isn't a read. */
const storeChanges = (from: number) =>
  drive.calls
    .slice(from)
    .filter((call) => !['GET', 'HEAD', 'OPTIONS'].includes(call.method))
    .map((call) => `${call.method} ${call.path}`)

test('an email to a record’s address goes only for someone who may change the record, and nothing is sent before that is known', async () => {
  const email = (recordId: string) => ({
    objectKey: 'contacts',
    recordId,
    field: 'email',
    subject: 'Alder terms',
    body: 'As we said on the phone.',
  })

  const before = await lines(ids.north.contact)
  sent.length = 0

  try {
    // Ned reads North and writes nothing. He is refused, and nothing has gone.
    await expect(
      as('ned', workspace.sendRecordEmail(email(ids.north.contact), ned)),
    ).rejects.toThrow('not change them')

    // Sam and Otto can't see Nina at all: there is no record to write to.
    await expect(
      as('sam', workspace.sendRecordEmail(email(ids.north.contact), sam)),
    ).rejects.toThrow('Record not found')

    await expect(
      as('otto', workspace.sendRecordEmail(email(ids.north.contact), otto)),
    ).rejects.toThrow('Record not found')

    expect(sent).toEqual([])
    expect(await lines(ids.north.contact)).toBe(before)

    // Nora writes North: hers goes, and is kept on the timeline.
    const result = await as('nora', workspace.sendRecordEmail(email(ids.north.contact), nora))
    expect(result.sent).toBe(true)
    expect(sent.map((e) => [e.to, e.subject])).toEqual([['nina@alder.test', 'Alder terms']])
    expect(await lines(ids.north.contact)).toBe(before + 1)
  } finally {
    sent.length = 0

    await sys(
      Store.use((store) =>
        store.remove(Activity, { where: { recordId: ids.north.contact, kind: 'email' } }),
      ),
    )
  }
})

test('with nobody said, a change runs none of the app’s code and starts nothing: it is refused first', async () => {
  const started: string[] = []

  const engine = Layer.succeed(
    Agents,
    Agents.of({
      configured: Effect.succeed(true),
      executeWorkflow: (name) =>
        Effect.sync(() => {
          started.push(name)
          return { skipped: false as const, executionId: 'run' }
        }),
      chat: Effect.succeed(null),
    }),
  )

  /** A call to the tool API that carries no grant, as the assistant's chat makes it. */
  const call = async (tool: string, body: unknown): Promise<{ ok: boolean; error?: string }> => {
    const request = new Request(`http://crm.test/api/swirls/tools/${tool}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOOL_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

    return (await toolsHandlers.POST({ request, params: { tool } })).json()
  }

  befores.length = 0
  sightings.length = 0

  try {
    await installWorld({ agents: engine })

    // A shared object's record, which a call with no grant can read.
    const made = await call('create', { objectKey: 'products', values: { name: 'Tooled crate' } })
    expect(made.ok).toBe(false)
    expect(made.error).toContain('asSystem')

    const changed = await call('update', {
      objectKey: 'products',
      id: ids.product,
      values: { sku: 'TOOLED' },
    })

    expect(changed.ok).toBe(false)
    expect(changed.error).toContain('asSystem')

    // The app's `before` hooks were never called for either.
    expect(befores).toEqual([])
    expect((await record('products', ids.product)).sku).toBe('CR-1')
    expect(await sys(records.listRecords({ objectKey: 'products', q: 'Tooled' }))).toEqual([])

    // A run target with nobody behind it: no workflow, no handler of the app's, no sequence.
    const crate = await record('products', ids.product)
    const ctx = { objectKey: 'products', record: crate, actor: null, trigger: 'cron' }

    for (const target of ['swirls:enrich', 'local:probe', 'look:around']) {
      await expect(unattended(runTarget(target, ctx))).rejects.toThrow('asSystem')
    }

    expect(started).toEqual([])
    expect(sightings).toEqual([])

    // The system's own work says so, and runs.
    await sys(runTarget('swirls:enrich', ctx))
    expect(started).toEqual(['enrich'])
  } finally {
    await installWorld()

    await sys(
      Store.use((store) =>
        store.remove(Activity, { where: { recordId: ids.product, kind: 'workflow' } }),
      ),
    )

    for (const row of await sys(records.listRecords({ objectKey: 'products', q: 'Tooled' }))) {
      await sys(records.deleteRecord('products', row.id))
    }
  }
})

test('a change that names a scope its maker can’t write is refused before the app’s hooks run', async () => {
  befores.length = 0

  try {
    // Nora writes North. A new record for South, and a move to South, are not hers to make.
    await expect(
      as(
        'nora',
        service.createRecord('contacts', { name: 'Alder elsewhere', branch: 'south' }, nora),
      ),
    ).rejects.toThrow("can't add records to that branch")

    await expect(
      as('nora', service.updateRecord('contacts', ids.north.contact, { branch: 'south' }, nora)),
    ).rejects.toThrow("can't move records to that branch")

    expect(befores).toEqual([])
    expect((await record('contacts', ids.north.contact)).branch).toBe('north')

    // What a scope may be is not settled here: a value that is no branch is still told so.
    await expect(
      as('nora', service.updateRecord('contacts', ids.north.contact, { branch: '*' }, nora)),
    ).rejects.toThrow('There is no branch')
  } finally {
    befores.length = 0

    for (const row of await sys(records.listRecords({ objectKey: 'contacts', q: 'elsewhere' }))) {
      await sys(records.deleteRecord('contacts', row.id))
    }
  }
})

test('the file store is asked for nothing on behalf of someone who can’t make the change', async () => {
  const upload = (name: string, folderId: string | null, recordId?: string) => ({
    folderId,
    name,
    sizeBytes: 5,
    sha256: 'c'.repeat(64),
    record: recordId ? { objectKey: 'contacts', recordId } : null,
  })

  const folder = await as('nora', files.recordFolder('companies', ids.north.company))
  const held = grants['user_nora']

  try {
    // With nobody said, the top level is not listed, and its library is not made on the way.
    let from = drive.calls.length
    await expect(unattended(files.listFolder(null))).rejects.toThrow()
    expect(storeChanges(from)).toEqual([])

    // A file added from the Files tab of a record its uploader can't change: the store is not
    // asked to take it, and no upload is kept waiting.
    from = drive.calls.length

    await expect(
      as(
        'nora',
        files.startUpload(upload('Alder planted.txt', folder.folderId, ids.south.contact), nora),
      ),
    ).rejects.toThrow()

    expect(storeChanges(from)).toEqual([])

    expect(
      await sys(
        Store.use((store) => store.count(FileUpload, { where: { name: 'Alder planted.txt' } })),
      ),
    ).toBe(0)

    // Nora starts an upload while she may write North, and is made read-only before it is done.
    const ticket = await as(
      'nora',
      files.startUpload(upload('Alder late.txt', folder.folderId), nora),
    )

    await drive.handle(ticket.url, {
      method: 'PUT',
      body: new TextEncoder().encode('hello').buffer,
    })

    grants['user_nora'] = [{ scope: 'north', role: 'viewer' }]
    from = drive.calls.length
    await expect(as('nora', files.finishUpload(ticket.id, nora))).rejects.toThrow('not change them')
    expect(storeChanges(from)).toEqual([])

    const listed = await sys(files.listFolder(folder.folderId))
    expect(listed.files.map((f) => f.name)).not.toContain('Alder late.txt')

    // Once she may write again it is hers to finish.
    grants['user_nora'] = held ?? []
    const kept = await as('nora', files.finishUpload(ticket.id, nora))
    expect(kept?.name).toBe('Alder late.txt')
    await as('nora', files.deleteFile(kept?.id ?? '', folder.folderId))
  } finally {
    grants['user_nora'] = held ?? []

    await sys(Store.use((store) => store.remove(FileUpload, { where: { uploadedBy: nora.id } })))

    await sys(
      Store.use((store) =>
        store.remove(Activity, { where: { recordId: ids.north.company, kind: 'file' } }),
      ),
    )
  }
})
