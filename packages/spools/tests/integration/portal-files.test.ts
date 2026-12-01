import { beforeEach, expect, test } from 'bun:test'

import * as api from '../../src/server/extension-api'
import { portalRoute } from '../../src/server/handlers'
import * as records from '../../src/server/records'
import { asSystem } from '../../src/server/scopes'
import { spool } from '../../src/server/spool'
import { run } from '../../src/testing/run'
import { describe } from './portal-keys'
import {
  crewRequest,
  drive,
  ids,
  installWorld,
  portalWorld,
  secretsIn,
  tokens,
} from './portal-world'

// A crew member adds a photo to a job's Photos folder: through the file store
// and the CRM's upload bookkeeping, as themself, never as a teammate, and only
// where their portal says.

portalWorld()

const BYTES = new TextEncoder().encode('\xff\xd8\xff photo')
const sha = new Bun.CryptoHasher('sha256').update(BYTES).digest('hex')

type Probe = () => Promise<unknown>
let probe: Probe = async () => null

const route = portalRoute('crew', 'test.files', async () =>
  Response.json({ answer: (await probe()) ?? null }),
)

async function as(token: string, work: Probe) {
  probe = work

  const response = await route({
    request: crewRequest('/files', { token, method: 'POST', body: {} }),
    params: {},
  })

  return { status: response.status, body: await response.json() }
}

const rules = { accept: ['image/jpeg'], maxBytes: 5_000_000 }

const photo = (overrides: Partial<api.PortalUpload> = {}): api.PortalUpload => ({
  objectKey: 'jobs',
  recordId: ids.job,
  folder: 'Photos',
  name: 'arrival.jpg',
  sizeBytes: BYTES.byteLength,
  sha256: sha,
  contentType: 'image/jpeg',
  ...overrides,
})

beforeEach(async () => {
  await installWorld()
})

describe('an upload', () => {
  test('goes into the record’s Photos folder, as the member, and onto the timeline as theirs', async () => {
    const started = await as(tokens.cara, () => api.startPortalUpload(photo(), rules))
    expect(started.status).toBe(200)
    const ticket = started.body.answer
    expect(ticket.method).toBe('PUT')

    // The device's part: the bytes go straight to the store.
    await drive.handle(ticket.url, { method: 'PUT', body: BYTES.buffer })

    const finished = await as(tokens.cara, () => api.finishPortalUpload(ticket.id))
    expect(finished.status).toBe(200)
    expect(finished.body.answer.name).toBe('arrival.jpg')

    const file = [...drive.docs.values()].find((doc) => doc.name === 'arrival.jpg')
    expect(drive.pathOf(file?.folder ?? null)).toEndWith('/Photos')

    const timeline = await run(asSystem(records.listActivities('jobs', ids.job)))
    const added = timeline.find((a) => a.summary === 'added a file: arrival.jpg')
    expect(added?.actor).toBe('Cara Crew')
    expect(added?.actorId).toBe(`portal:crew:${ids.cara}`)

    // A link is given for it, because the route's code asked, in a folder the portal names.
    const link = await as(tokens.cara, () =>
      api.portalFileLink({
        objectKey: 'jobs',
        recordId: ids.job,
        folder: 'Photos',
        fileId: file?.id ?? '',
      }),
    )

    expect(link.status).toBe(200)
    expect(link.body.answer.kind).toBe('link')
  })

  test('a file larger than its upload declared is removed when it is finished, and not put on the timeline', async () => {
    const started = await as(tokens.cara, () =>
      api.startPortalUpload(photo({ name: 'small-said.jpg' }), rules),
    )

    expect(started.status).toBe(200)

    // The device sends far more than it declared (and was counted for).
    const big = new Uint8Array(BYTES.byteLength * 1000)
    await drive.handle(started.body.answer.url, { method: 'PUT', body: big.buffer })

    const finished = await as(tokens.cara, () => api.finishPortalUpload(started.body.answer.id))
    expect(finished.status).not.toBe(200)
    expect([...drive.docs.values()].some((doc) => doc.name === 'small-said.jpg')).toBe(false)

    const timeline = await run(asSystem(records.listActivities('jobs', ids.job)))
    expect(timeline.some((a) => a.summary === 'added a file: small-said.jpg')).toBe(false)
  })

  test('only its own member can finish it', async () => {
    const started = await as(tokens.cara, () =>
      api.startPortalUpload(photo({ name: 'b.jpg' }), rules),
    )

    const finished = await as(tokens.eve, () => api.finishPortalUpload(started.body.answer.id))
    expect(finished.status).toBe(503)
  })

  test('is refused, before the store is asked, for a folder, type, size or object the portal does not allow', async () => {
    const before = drive.calls.length

    const tries: [Probe, number][] = [
      [() => api.startPortalUpload(photo({ folder: 'Contract' }), rules), 403],
      [() => api.startPortalUpload(photo({ contentType: 'text/html' }), rules), 400],
      [() => api.startPortalUpload(photo({ sizeBytes: 6_000_000 }), rules), 400],
      [
        () => api.startPortalUpload(photo({ objectKey: 'payments', recordId: ids.payment }), rules),
        403,
      ],
    ]

    // Each is started inside a route, as the member.
    for (const [attempt, status] of tries) {
      expect((await as(tokens.cara, attempt)).status).toBe(status)
    }

    expect(drive.calls.length).toBe(before)
  })

  test('a size that isn’t a whole number of bytes is refused first, and never spoils the day’s count', async () => {
    const limits = spool().config.portals?.['crew']?.limits

    if (!limits) {
      throw new Error('the fixture has a crew portal')
    }

    const was = { ...limits }
    limits.uploadsPerDay = 10
    limits.uploadMegabytesPerDay = 1

    try {
      const before = drive.calls.length

      for (const sizeBytes of [Number.NaN, -1, 0, 1.5, Number.POSITIVE_INFINITY, 2 ** 60]) {
        const answer = await as(tokens.cara, () =>
          api.startPortalUpload(photo({ name: 'odd.jpg', sizeBytes }), rules),
        )

        expect(answer.status).toBe(400)
      }

      expect(drive.calls.length).toBe(before)

      // The day's megabyte is still counted as it should be: 600 KB fits, 600 KB more doesn't.
      const start = (name: string) =>
        as(tokens.cara, () => api.startPortalUpload(photo({ name, sizeBytes: 600_000 }), rules))

      expect((await start('first.jpg')).status).toBe(200)
      expect((await start('second.jpg')).status).toBe(400)
    } finally {
      Object.assign(limits, was)
    }
  })

  test('a file whose size the store can’t say is not kept for a member', async () => {
    drive.state.sizes = false

    try {
      const started = await as(tokens.cara, () =>
        api.startPortalUpload(photo({ name: 'unsized.jpg' }), rules),
      )

      await drive.handle(started.body.answer.url, { method: 'PUT', body: BYTES.buffer })
      const finished = await as(tokens.cara, () => api.finishPortalUpload(started.body.answer.id))
      expect(finished.status).not.toBe(200)
      expect([...drive.docs.values()].some((doc) => doc.name === 'unsized.jpg')).toBe(false)
    } finally {
      drive.state.sizes = true
    }
  })

  test('a size the store fails to say for a moment keeps the upload open, and it finishes after', async () => {
    const started = await as(tokens.cara, () =>
      api.startPortalUpload(photo({ name: 'later.jpg' }), rules),
    )

    await drive.handle(started.body.answer.url, { method: 'PUT', body: BYTES.buffer })
    drive.state.documentReadsFail = true

    try {
      const failed = await as(tokens.cara, () => api.finishPortalUpload(started.body.answer.id))
      expect(failed.status).not.toBe(200)
      // Not taken for a store that can't say: the file stays, and the upload can still be finished.
      expect([...drive.docs.values()].some((doc) => doc.name === 'later.jpg')).toBe(true)
    } finally {
      drive.state.documentReadsFail = false
    }

    const finished = await as(tokens.cara, () => api.finishPortalUpload(started.body.answer.id))
    expect(finished.status).toBe(200)
    expect(finished.body.answer.name).toBe('later.jpg')
  })

  test('past the member’s uploads or megabytes for the day is refused, before the store is asked', async () => {
    const limits = spool().config.portals?.['crew']?.limits

    if (!limits) {
      throw new Error('the fixture has a crew portal')
    }

    const was = { ...limits }
    limits.uploadsPerDay = 2
    limits.uploadMegabytesPerDay = 3

    try {
      const start = (overrides: Partial<api.PortalUpload>) =>
        as(tokens.cara, () => api.startPortalUpload(photo(overrides), rules))

      expect((await start({ name: 'q1.jpg' })).status).toBe(200)
      // 3 MB is all the day's megabytes, and the first upload has used a kilobyte of them.
      const before = drive.calls.length
      const big = await start({ name: 'q2.jpg', sizeBytes: 3_000_000 })
      expect(big.status).toBe(400)
      expect(drive.calls.length).toBe(before)

      // It spent one of the day's two uploads, and none of the megabytes: 2.9 MB more is too many uploads.
      expect((await start({ name: 'q3.jpg' })).status).toBe(400)

      // Another member's day is their own.
      expect(
        (
          await as(tokens.eve, () =>
            api.startPortalUpload(photo({ recordId: ids.otherJob }), rules),
          )
        ).status,
      ).not.toBe(400)
    } finally {
      Object.assign(limits, was)
    }
  })

  test('outside a portal route is refused: these are for members only', async () => {
    await expect(api.startPortalUpload(photo(), rules)).rejects.toThrow("portal route's own code")
  })
})

describe('a link', () => {
  test('is not given for a folder the portal does not name', async () => {
    const answer = await as(tokens.cara, () =>
      api.portalFileLink({ objectKey: 'jobs', recordId: ids.job, folder: 'Contract', fileId: 'x' }),
    )

    expect(answer).toEqual({ status: 403, body: { error: 'forbidden' } })
  })

  test('is not given for a file that is not in that folder', async () => {
    const answer = await as(tokens.cara, () =>
      api.portalFileLink({
        objectKey: 'jobs',
        recordId: ids.job,
        folder: 'Photos',
        fileId: '00000000-0000-4000-8000-999999999999',
      }),
    )

    expect([404, 503]).toContain(answer.status)
  })
})

describe('a listing and a read', () => {
  /** A photo of Cara's in the job's Photos folder, uploaded and finished as she would. */
  const uploaded = async (name: string) => {
    const started = await as(tokens.cara, () => api.startPortalUpload(photo({ name }), rules))
    await drive.handle(started.body.answer.url, { method: 'PUT', body: BYTES.buffer })
    const finished = await as(tokens.cara, () => api.finishPortalUpload(started.body.answer.id))
    expect(finished.status).toBe(200)
    return finished.body.answer.id as string
  }

  /** An office file in the job's Contract folder, which the crew portal doesn't name. */
  const officeFile = () => {
    const photos = [...drive.folders.values()].find(
      (folder) => folder.name === 'Photos' && drive.pathOf(folder.id).includes('Kitchen'),
    )

    const contract = [...drive.folders.values()].find(
      (folder) => folder.name === 'Contract' && folder.parent === photos?.parent,
    )

    if (!contract) {
      throw new Error("the job's Contract folder is made with its record folder")
    }

    const id = '00000000-0000-4000-8000-00000000c0de'

    drive.docs.set(id, {
      id,
      name: 'SECRET-contract.pdf',
      folder: contract.id,
      revision: 1,
      bytes: new TextEncoder().encode('SECRET-terms'),
      metadata: { added_by: 'SECRET-office' },
      created: new Date().toISOString(),
    })

    return id
  }

  test('lists the files of the folders the portal names, as name, size, type and date only', async () => {
    const id = await uploaded('listed.jpg')
    officeFile()

    const listed = await as(tokens.cara, () =>
      api.listPortalFiles({ objectKey: 'jobs', recordId: ids.job }),
    )

    expect(listed.status).toBe(200)
    expect(secretsIn(listed.body)).toEqual([])
    expect(listed.body.answer.map((one: { folder: string }) => one.folder)).toEqual(['Photos'])

    const file = listed.body.answer[0].files.find((one: { id: string }) => one.id === id)

    expect(Object.keys(file).sort()).toEqual(['addedAt', 'contentType', 'id', 'name', 'sizeBytes'])

    expect(file).toMatchObject({
      name: 'listed.jpg',
      sizeBytes: BYTES.byteLength,
      contentType: 'image/jpeg',
    })
  })

  test('a folder the portal does not name, or another crew’s job, gives nothing', async () => {
    const contract = await as(tokens.cara, () =>
      api.listPortalFiles({ objectKey: 'jobs', recordId: ids.job, folder: 'Contract' }),
    )

    expect(contract).toEqual({ status: 403, body: { error: 'forbidden' } })

    const theirs = await as(tokens.cara, () =>
      api.listPortalFiles({ objectKey: 'jobs', recordId: ids.otherJob }),
    )

    expect(theirs.status).toBe(404)
  })

  test('reads a file’s bytes up to a cap, and nothing of a file outside the folder', async () => {
    const id = await uploaded('read.jpg')

    const read = await as(tokens.cara, async () => {
      const file = await api.readPortalFile(
        { objectKey: 'jobs', recordId: ids.job, folder: 'Photos', fileId: id },
        { maxBytes: 1000 },
      )

      return { name: file.name, size: file.bytes.byteLength, type: file.contentType }
    })

    expect(read.body.answer).toEqual({
      name: 'read.jpg',
      size: BYTES.byteLength,
      type: 'image/jpeg',
    })

    const capped = await as(tokens.cara, () =>
      api.readPortalFile(
        { objectKey: 'jobs', recordId: ids.job, folder: 'Photos', fileId: id },
        { maxBytes: 2 },
      ),
    )

    expect(capped.status).toBe(400)

    const office = officeFile()

    const outside = await as(tokens.cara, () =>
      api.readPortalFile(
        { objectKey: 'jobs', recordId: ids.job, folder: 'Photos', fileId: office },
        { maxBytes: 1000 },
      ),
    )

    expect(outside.status).not.toBe(200)
    expect(secretsIn(outside.body)).toEqual([])

    // Nor a link to it: a file is asked where it is, whether or not the Spool has record scopes.
    const link = await as(tokens.cara, () =>
      api.portalFileLink({
        objectKey: 'jobs',
        recordId: ids.job,
        folder: 'Photos',
        fileId: office,
      }),
    )

    expect(link.status).not.toBe(200)
    expect(secretsIn(link.body)).toEqual([])
  })
})

describe('an upload is a write', () => {
  test('a record the member reads but may not write to takes no upload', async () => {
    const jobs = spool().config.portals?.['crew']?.objects['jobs']

    if (!jobs) {
      throw new Error('the fixture has a crew portal that reads jobs')
    }

    const was = jobs.rows

    jobs.rows = {
      read: { member: 'crew' },
      write: { member: 'crew', where: { field: 'stage', equals: 'booked' } },
    }

    try {
      await run(asSystem(records.updateRecord('jobs', ids.job, { stage: 'onSite' })))

      const started = await as(tokens.cara, () =>
        api.startPortalUpload(photo({ name: 'not-now.jpg' }), rules),
      )

      expect(started.status).toBe(404)
    } finally {
      jobs.rows = was
      await run(asSystem(records.updateRecord('jobs', ids.job, { stage: 'booked' })))
    }
  })
})
