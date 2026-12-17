import { afterAll, beforeAll, expect } from 'bun:test'
import { createHash } from 'node:crypto'

import { Effect } from 'effect'

import { createClient, SpoolsError } from '../../src/client'
import {
  createKey,
  DEFAULT_DAYS,
  keyHolder,
  listKeys,
  revokeKey,
  sealKey,
} from '../../src/server/api-keys'
import { httpApi } from '../../src/server/http'
import { operationNamed } from '../../src/server/operations'
import { deleteRecord, getRecord } from '../../src/server/records'
import { Auth } from '../../src/server/runtime/auth'
import { Tokens } from '../../src/server/runtime/tokens'
import { Vault, VaultError } from '../../src/server/runtime/vault'
import { Store } from '../../src/server/store/store'
import { ApiKey } from '../../src/server/store/tables'
import { installLiveServices, installStandIns, run } from '../../src/testing/run'
import { exampleTest } from './example-app'

/**
 * The Spool over HTTP (src/server/http.ts), with no web framework anywhere: the
 * handler is mounted on a plain `Bun.serve` and called with `fetch`, as a front
 * end of someone's own would. On the starter's objects, signed in by the
 * development sign-in (whose session stands for a cookie), and by the tokens
 * the stand-in below hands out.
 */

const FRONT_END = 'https://app.example.com'
const TOKEN = 'tok-dev-0001'
const tag = `http${Date.now()}`
const made: string[] = []

// A reversible stand-in for a vault's cipher, so these tests need no credentials.
const cipher = {
  encrypt: async (plaintext: string) =>
    JSON.stringify({ c: Buffer.from(plaintext).toString('base64') }),
  decrypt: async (ciphertext: string) => Buffer.from(JSON.parse(ciphertext).c, 'base64').toString(),
}

// API keys are taken only where the app says so.
const api = httpApi({ keys: true })
const withoutKeys = httpApi()
const withTokens = httpApi({ tokens: { authorizedParties: [FRONT_END] }, origins: [FRONT_END] })

let server: ReturnType<typeof Bun.serve>
let base = ''

beforeAll(async () => {
  // The development sign-in's one person, known by a token issued to the front end above.
  await installStandIns({
    tokens: Tokens.layerTest({ [TOKEN]: { userId: 'user_dev', parties: [FRONT_END] } }),
    // What seals an API key, and a kept answer before it is stored.
    vault: Vault.layerTest(cipher),
  })

  server = Bun.serve({ port: 0, fetch: (request) => api(request) })
  base = `http://localhost:${server.port}/api/v1`
})

afterAll(async () => {
  delete process.env['DEV_AUTH_SIGNED_OUT']

  await server.stop(true)

  for (const id of made) {
    await run(deleteRecord('companies', id))
  }

  await installLiveServices()
})

/** An operation's input, as the text of a request's body. */
const json = (input: Parameters<typeof JSON.stringify>[0]) => JSON.stringify(input)

const post = (name: string, body?: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body ?? null,
  })

/** A request straight to a handler, for what `fetch` won't send (a browser's own headers). */
const direct = (name: string, init: RequestInit = {}) =>
  new Request(`https://api.example.com/api/v1/${name}`, { method: 'POST', ...init })

const create = async (name: string, headers?: Record<string, string>) => {
  const response = await post(
    'records.create',
    json({ objectKey: 'companies', values: { name } }),
    headers,
  )

  const body = await response.json()
  made.push(body.data.id)
  return { response, id: String(body.data.id) }
}

exampleTest('lists every operation with what it takes', async () => {
  const response = await fetch(base)
  const { data } = await response.json()
  const get = data.find((operation: { name: string }) => operation.name === 'records.get')

  expect(response.status).toBe(200)
  expect(get).toMatchObject({ kind: 'read', access: 'staff' })
  expect(get.input.required).toEqual(['objectKey', 'id'])
  // Every operation of the interface is here: nothing has a server function and no address.
  expect(data.length).toBeGreaterThan(60)
})

exampleTest('a teammate creates, reads, changes and lists records on a plain server', async () => {
  const { response, id } = await create(`Co ${tag}`)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')

  const read = await (await post('records.get', json({ objectKey: 'companies', id }))).json()
  expect(read.data.record.name).toBe(`Co ${tag}`)
  // It went through the service, as a change in the interface does: the timeline says who made it.
  expect(read.data.activities.length).toBeGreaterThan(0)

  const changed = await post(
    'records.update',
    json({
      objectKey: 'companies',
      id,
      values: { name: `Co ${tag} Ltd` },
    }),
  )

  expect(changed.status).toBe(200)

  // A read is also a GET, its input in the query.
  const input = encodeURIComponent(JSON.stringify({ objectKey: 'companies', q: tag }))
  const listed = await (await fetch(`${base}/records.list?input=${input}`)).json()
  expect(listed.data.rows.map((row: { name: string }) => row.name)).toEqual([`Co ${tag} Ltd`])
})

exampleTest(
  'the typed client surfaces a stale snapshot as a conflict and keeps the winner',
  async () => {
    const { id } = await create('Concurrent')
    const companies = createClient({ baseUrl: base }).records('companies')
    const { record } = await companies.get(id)

    if (!record) {
      throw new Error('Missing fixture')
    }

    const expected = { updatedAt: record.updatedAt }
    await companies.update(id, { name: 'Winner' }, { expected })

    await expect(companies.update(id, { name: 'Lost' }, { expected })).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
    })

    expect((await companies.get(id)).record?.['name']).toBe('Winner')
  },
)

exampleTest('a list that names no view is read through none', async () => {
  await create(`Kept view${tag}`)
  await create(`Left view${tag}`)

  const made = await post(
    'views.create',
    json({
      objectKey: 'companies',
      label: `Kept ${tag}`,
      filters: [[{ field: 'name', op: 'contains', value: 'Kept' }]],
    }),
  )

  const viewId = (await made.json()).data.id

  const list = async (input: {
    strict?: boolean
    viewId?: string
    filters?: { field: string; op: string }[][]
  }) => await post('records.list', json({ objectKey: 'companies', q: `view${tag}`, ...input }))

  // No view is chosen for it, whatever views the object has: every record that matches.
  const whole = (await (await list({})).json()).data
  expect(whole.view).toBeNull()
  expect(whole.total).toBe(2)

  const through = (await (await list({ viewId })).json()).data
  expect(through.view.id).toBe(viewId)
  expect(through.rows.map((row: { name: string }) => row.name)).toEqual([`Kept view${tag}`])

  // A filter is never refused, and one that did nothing is said: a boolean is asked "yes" or "no".
  const sent = [
    [
      { field: 'name', op: 'is false' },
      { field: 'name', op: 'contains', value: 'Kept' },
    ],
  ]

  for (const item of [
    { field: 'id', op: 'is', value: 'test' },
    { field: 'name', op: 'gt', value: 3 },
    { field: 'name', op: 'is', value: 'x'.repeat(501) },
    { field: 'name', op: 'is' },
  ]) {
    expect((await list({ strict: true, filters: [[item]] })).status).toBe(400)
  }

  for (const input of [
    { q: 'x'.repeat(201) },
    { q: 'one two three four five six seven eight nine' },
    { q: '  ' },
    { page: 0 },
    { pageSize: 501 },
    { filters: [[{ field: 'company', op: 'notIn', value: ['not-an-id'] }]] },
    { filter: [[{ field: 'name', op: 'is', value: 'Ada' }]] },
    { filters: [[{ field: 'status', op: 'notIn', value: ['removed'] }]] },
    { filters: [[{ field: 'status', op: 'notIn', value: [''] }]] },
    { filters: [[{ field: 'name', op: 'is', value: 'Ada', wher: [] }]] },
  ]) {
    expect(
      (await post('records.list', json({ objectKey: 'contacts', strict: true, ...input }))).status,
    ).toBe(400)
  }

  const valid = { field: 'name', op: 'contains', value: 'Kept' }
  expect((await (await list({ strict: true, filters: [[valid]] })).json()).data.total).toBe(1)
  const filtered = (await (await list({ filters: sent })).json()).data
  expect(filtered.total).toBe(1)

  expect(filtered.dropped).toEqual([
    {
      field: 'name',
      op: 'is false',
      reason: expect.stringContaining('a text field takes "contains"'),
    },
  ])

  expect(whole.dropped).toEqual([])

  // A view that isn't there is said, not swapped for another or for none.
  const unknown = await list({ viewId: 'no-such-view' })
  expect(unknown.status).toBe(404)
  expect((await unknown.json()).error.code).toBe('not_found')

  await post('views.delete', json({ objectKey: 'companies', viewId }))
})

exampleTest('refuses what it cannot answer, with a code and the status that fits', async () => {
  const missing = await post('records.nope', json({}))
  expect(missing.status).toBe(404)

  const invalid = await post('records.get', json({ objectKey: 'nothing', id: 'x' }))
  expect(invalid.status).toBe(400)
  expect((await invalid.json()).error.code).toBe('invalid_input')

  const notJson = await fetch(`${base}/records.get`, { method: 'POST', body: '{' })
  expect(notJson.status).toBe(400)

  // A change is never a GET, so a link or an image tag can't make one.
  const viaGet = await fetch(`${base}/records.delete?input=%7B%7D`)
  expect(viaGet.status).toBe(405)
  expect(viaGet.headers.get('allow')).toBe('POST')

  const gone = await post(
    'records.update',
    json({
      objectKey: 'companies',
      id: crypto.randomUUID(),
      values: { name: 'x' },
    }),
  )

  expect(gone.status).toBe(404)
  expect((await gone.json()).error.code).toBe('not_found')
})

exampleTest('a write sent twice with one Idempotency-Key runs once', async () => {
  const key = { 'idempotency-key': crypto.randomUUID() }
  const first = await create(`Once ${tag}`, key)
  const again = await create(`Once ${tag}`, key)

  expect(again.id).toBe(first.id)
  expect(again.response.headers.get('idempotent-replayed')).toBe('true')

  const listed = await (
    await post('records.list', json({ objectKey: 'companies', q: `Once ${tag}` }))
  ).json()

  expect(listed.data.total).toBe(1)
})

exampleTest("another site's page can't act through a teammate's cookie", async () => {
  const crossSite = await api(
    direct('records.deleteMany', {
      headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      body: JSON.stringify({ objectKey: 'companies', ids: made }),
    }),
  )

  expect(crossSite.status).toBe(403)
  expect((await crossSite.json()).error.code).toBe('cross_site')

  // An older browser says where a request came from with `Origin` alone.
  const otherOrigin = await api(
    direct('home.dashboard', { headers: { origin: 'https://evil.example' } }),
  )

  expect(otherOrigin.status).toBe(403)

  const sameSite = await api(
    direct('home.dashboard', { headers: { 'sec-fetch-site': 'same-origin' } }),
  )

  expect(sameSite.status).toBe(200)

  // Nothing was deleted.
  expect(await run(getRecord('companies', made[0] ?? ''))).not.toBeNull()
})

exampleTest('signed out, only what answers anyone is answered', async () => {
  process.env['DEV_AUTH_SIGNED_OUT'] = '1'

  try {
    const refused = await post('records.list', json({ objectKey: 'companies' }))
    expect(refused.status).toBe(401)
    expect((await refused.json()).error.code).toBe('unauthorized')

    const brand = await post('brand.get')
    expect(brand.status).toBe(200)

    const session = await (await post('session.get')).json()
    expect(session.data).toMatchObject({ signedIn: false, user: null, config: null })
  } finally {
    delete process.env['DEV_AUTH_SIGNED_OUT']
  }
})

exampleTest('a bearer token opens the API only where the app says whose tokens count', async () => {
  // Nobody has a cookie here: whoever gets in, gets in by the token.
  process.env['DEV_AUTH_SIGNED_OUT'] = '1'

  try {
    const bearer = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }

    const ask = (handler: typeof api, headers: Record<string, string>) =>
      handler(direct('session.get', { headers }))

    // This API was mounted without `tokens`: a sign-in token is not a key to it.
    expect((await ask(api, bearer)).status).toBe(401)

    const taken = await ask(withTokens, bearer)
    expect(taken.status).toBe(200)
    expect((await taken.json()).data).toMatchObject({ signedIn: true, user: { id: 'user_dev' } })

    const forged = await ask(withTokens, { ...bearer, authorization: 'Bearer tok-made-up' })
    expect(forged.status).toBe(401)

    const staff = await withTokens(
      direct('records.list', { headers: bearer, body: JSON.stringify({ objectKey: 'companies' }) }),
    )

    expect(staff.status).toBe(200)
  } finally {
    delete process.env['DEV_AUTH_SIGNED_OUT']
  }
})

exampleTest('a token sent with a cookie is judged alone', async () => {
  // The cookie's session is a teammate's; the token is nobody's. The token decides.
  const response = await withTokens(
    direct('home.dashboard', { headers: { authorization: 'Bearer tok-made-up' } }),
  )

  expect(response.status).toBe(401)
})

exampleTest('a browser on a named origin is told it may call, and no other', async () => {
  const from = (origin: string) =>
    withTokens(direct('brand.get', { method: 'OPTIONS', headers: { origin } }))

  expect((await from(FRONT_END)).headers.get('access-control-allow-origin')).toBe(FRONT_END)
  expect((await from('https://evil.example')).headers.get('access-control-allow-origin')).toBeNull()
  // Cookies are never taken from another site, so no answer says they may be sent.
  expect((await from(FRONT_END)).headers.get('access-control-allow-credentials')).toBeNull()
})

exampleTest(
  'the typed client calls it by name, and a refusal is an error with its code',
  async () => {
    const spool = createClient({ baseUrl: base })

    const { id } = await spool.call('records.create', {
      objectKey: 'companies',
      values: { name: `Client ${tag}` },
    })

    made.push(id)

    const { record } = await spool.call('records.get', { objectKey: 'companies', id })
    expect(record?.['name']).toBe(`Client ${tag}`)

    // An operation that takes nothing is called by name alone.
    expect((await spool.call('brand.get')).name.length).toBeGreaterThan(0)

    const refused = await spool
      .call('records.update', { objectKey: 'companies', id: crypto.randomUUID(), values: {} })
      .catch((error: unknown) => error)

    expect(refused).toBeInstanceOf(SpoolsError)
    expect(refused).toMatchObject({ status: 404, code: 'not_found' })
  },
)

/** A key for the development sign-in's one person. */
const keyFor = async (
  change: { readOnly?: boolean; days?: number; neverExpires?: boolean } = {},
) => {
  const [me] = await run(Effect.flatMap(Auth, (auth) => auth.listUsers))
  return run(createKey({ name: `test ${tag}`, email: me?.email ?? '', ...change }))
}

const bearer = (key: string) => ({ authorization: `Bearer ${key}` })

/** A change to a key's row, as someone who can write to the database would make it. */
const changeKey = (id: string, changes: Partial<NonNullable<typeof ApiKey.insert>>) =>
  run(Effect.flatMap(Store, (store) => store.update(ApiKey, { where: { id } }, changes)))

exampleTest(
  'an API key opens the API as the teammate it was made for, until it is revoked',
  async () => {
    const { key, info } = await keyFor()

    // Only a seal is kept: the table holds nothing that opens the API.
    const row = await run(
      Effect.flatMap(Store, (store) => store.first(ApiKey, { where: { id: info.id } })),
    )

    expect(key.includes(row?.digest ?? 'none')).toBe(false)
    expect(JSON.stringify(row)).not.toContain(key.slice(-43))

    // It needs no cookie and no sign-in token.
    process.env['DEV_AUTH_SIGNED_OUT'] = '1'

    try {
      const { response, id } = await create(`Keyed ${tag}`, bearer(key))
      expect(response.status).toBe(200)

      const read = await (
        await post('records.get', json({ objectKey: 'companies', id }), bearer(key))
      ).json()

      // The change is the teammate's, as one they made in the interface would be.
      expect(JSON.stringify(read.data.activities)).toContain('user_dev')

      // The same key with one character of its secret changed, a key that never was, and half a key.
      const last = key.at(-1) === 'A' ? 'B' : 'A'

      for (const bad of [
        `${key.slice(0, -1)}${last}`,
        `spk_${crypto.randomUUID()}_${'a'.repeat(43)}`,
        'spk_nothing',
      ]) {
        expect((await post('session.get', undefined, bearer(bad))).status).toBe(401)
      }

      expect(await run(revokeKey(info.id))).toBe(true)
      expect((await post('session.get', undefined, bearer(key))).status).toBe(401)
    } finally {
      delete process.env['DEV_AUTH_SIGNED_OUT']
    }

    const listed = await run(listKeys())
    expect(listed.find((one) => one.id === info.id)?.revokedAt).not.toBeNull()
    expect(listed.find((one) => one.id === info.id)?.lastUsedAt).not.toBeNull()
  },
)

exampleTest('a read-only key reads and changes nothing; an expired key opens nothing', async () => {
  const reader = await keyFor({ readOnly: true })

  expect((await post('session.get', undefined, bearer(reader.key))).status).toBe(200)

  const refused = await post(
    'records.create',
    json({ objectKey: 'companies', values: { name: `Never ${tag}` } }),
    bearer(reader.key),
  )

  expect(refused.status).toBe(403)
  expect((await refused.json()).error.code).toBe('read_only')

  // A key whose time has come: its row as the server itself would have sealed it, a second ago.
  const brief = await keyFor({ days: 1 })
  const secret = brief.key.slice(-43)
  const row = { id: brief.info.id, userId: brief.info.userId, readOnly: false }

  const ending = async (expiresAt: Date) =>
    changeKey(brief.info.id, {
      expiresAt,
      digest: await run(sealKey({ ...row, expiresAt }, secret)),
    })

  await ending(new Date(Date.now() - 1000))
  expect((await post('session.get', undefined, bearer(brief.key))).status).toBe(401)
  // The same row with a day left is taken, so it was the time that refused it.
  await ending(new Date(Date.now() + 86_400_000))

  expect((await post('session.get', undefined, bearer(brief.key))).status).toBe(200)

  await run(revokeKey(reader.info.id))
  await run(revokeKey(brief.info.id))
})

exampleTest('a server takes keys only when its API says so', async () => {
  const { key, info } = await keyFor()
  const asking = () => direct('session.get', { headers: bearer(key) })

  expect((await api(asking())).status).toBe(200)
  expect((await withoutKeys(asking())).status).toBe(401)

  await run(revokeKey(info.id))
})

exampleTest('a key ends after ninety days unless whoever makes it says otherwise', async () => {
  const usual = await keyFor()
  const days = ((usual.info.expiresAt?.getTime() ?? 0) - Date.now()) / 86_400_000
  expect(DEFAULT_DAYS).toBe(90)
  expect(Math.round(days)).toBe(90)

  const kept = await keyFor({ neverExpires: true })
  expect(kept.info.expiresAt).toBeNull()
  expect((await post('session.get', undefined, bearer(kept.key))).status).toBe(200)

  const both = await keyFor({ days: 5, neverExpires: true }).catch((error: unknown) => error)
  expect(String(both)).toContain('say one')

  await run(revokeKey(usual.info.id))
  await run(revokeKey(kept.info.id))
})

exampleTest('writing to the table makes no key, and widens none', async () => {
  const status = async (key: string, name = 'session.get', body?: string) =>
    (await post(name, body, bearer(key))).status

  // A row put there by hand, with the hash of a secret its maker knows: no seal the vault made.
  const secret = 'f'.repeat(43)
  const [me] = await run(Effect.flatMap(Auth, (auth) => auth.listUsers))

  const forged = await run(
    Effect.flatMap(Store, (store) =>
      store.insert(ApiKey, {
        name: `forged ${tag}`,
        userId: me?.id ?? '',
        digest: createHash('sha256').update(secret).digest('hex'),
      }),
    ),
  )

  const forgedKey = `spk_${forged.id}_${secret}`
  const quiet = console.error
  console.error = () => undefined

  try {
    expect(await status(forgedKey)).toBe(500)

    // Nor with a real key's seal copied onto it: that was sealed for the row it came from.
    const real = await keyFor()

    const theirs = await run(
      Effect.flatMap(Store, (store) => store.first(ApiKey, { where: { id: real.info.id } })),
    )

    await changeKey(forged.id, { digest: theirs?.digest ?? '', expiresAt: real.info.expiresAt })
    expect(await status(`spk_${forged.id}_${real.key.slice(-43)}`)).toBe(500)
    await run(revokeKey(real.info.id))
  } finally {
    console.error = quiet
  }

  // A real key, read-only and short-lived, whose holder can write to the database.
  const narrow = await keyFor({ readOnly: true, days: 1 })
  expect(await status(narrow.key)).toBe(200)

  for (const change of [
    { readOnly: false },
    { userId: 'someone_else' },
    { expiresAt: new Date(Date.now() + 365 * 86_400_000) },
    { expiresAt: null },
  ]) {
    await changeKey(narrow.info.id, change)
    expect(await status(narrow.key), JSON.stringify(change)).toBe(401)
  }

  // Put back as it was, it is the key it was.
  await changeKey(narrow.info.id, {
    readOnly: true,
    userId: narrow.info.userId,
    expiresAt: narrow.info.expiresAt,
  })

  expect(await status(narrow.key)).toBe(200)

  // Revoked, it can't be brought back by clearing the date.
  await run(revokeKey(narrow.info.id))
  await changeKey(narrow.info.id, { revokedAt: null })
  expect(await status(narrow.key)).toBe(401)

  await run(Effect.flatMap(Store, (store) => store.remove(ApiKey, { where: { id: forged.id } })))
})

exampleTest('a Spool with no vault has no keys: none is made and none is taken', async () => {
  const { key, info } = await keyFor()

  const none = Vault.make({
    cipher: Effect.fail(new VaultError({ message: 'No vault' })),
    problem: Effect.succeed('No vault is set up to encrypt stored secrets'),
  })

  const without = <A, E>(program: Effect.Effect<A, E, Vault | Store | Auth>) =>
    run(Effect.provideService(program, Vault, none))

  const [me] = await run(Effect.flatMap(Auth, (auth) => auth.listUsers))
  const made = without(createKey({ name: `no vault ${tag}`, email: me?.email ?? '' }))

  expect(String(await made.catch((error: unknown) => error))).toContain('No vault is set up')
  expect(await without(keyHolder(key))).toBeNull()
  expect((await run(keyHolder(key)))?.userId).toBe(info.userId)

  await run(revokeKey(info.id))
})

exampleTest('a key is made only for a teammate on the access list', async () => {
  const refused = await run(createKey({ name: 'x', email: 'stranger@elsewhere.example' })).catch(
    (error: unknown) => error,
  )

  expect(String(refused)).toContain('not a teammate')
})

/** The part of the example's objects these tests use, as `spools gen` would write it. */
type SpoolObjects = {
  companies: {
    record: { id: string; createdAt: string; updatedAt: string; name: string }
    values: { name: string; employees?: number | null }
  }
}

exampleTest('the client knows an object by its fields, and the API describes itself', async () => {
  const spool = createClient<SpoolObjects>({ baseUrl: base })
  const companies = spool.records('companies')

  const { id } = await companies.create({ name: `Typed ${tag}` })
  made.push(id)
  await companies.update(id, { employees: 12 })

  const { record } = await companies.get(id)
  expect(record?.name).toBe(`Typed ${tag}`)

  const { rows } = await companies.list({ q: `Typed ${tag}` })
  expect(rows.map((row) => row.name)).toEqual([`Typed ${tag}`])

  const document = await (await fetch(`${base}/openapi.json`)).json()

  expect(document.openapi).toBe('3.1.0')

  expect(
    document.paths['/records.get'].post.requestBody.content['application/json'].schema.required,
  ).toEqual(['objectKey', 'id'])

  // An operation for anyone says it needs no one signed in.
  expect(document.paths['/email.unsubscribe'].post.security).toEqual([])
  expect(Object.keys(document.paths).length).toBeGreaterThan(60)
})

exampleTest(
  'the headless server answers the API and the rest of a Spool, pages aside',
  async () => {
    const { headlessServer } = await import('../../src/headless')
    const spools = headlessServer()

    const ask = (path: string, init: RequestInit = {}) =>
      spools.fetch(new Request(`https://api.example.com${path}`, init))

    expect(await (await ask('/healthz')).text()).toBe('ok')

    const session = await ask('/api/v1/session.get', { method: 'POST' })
    expect(session.status).toBe(200)
    // Every answer carries the headers a Spool's pages do.
    expect(session.headers.get('x-content-type-options')).toBe('nosniff')

    // A route with a part that varies reaches its handler with it: no such file, said by the handler.
    expect((await ask(`/api/files/${crypto.randomUUID()}`)).status).toBe(404)
    expect((await ask('/api/files/not-an-id')).status).toBe(404)
    // A cron route with no secret set is closed, and a method a route has no handler for is refused.
    expect((await ask('/api/cron/warm')).status).toBeGreaterThanOrEqual(401)
    expect((await ask('/api/cron/warm', { method: 'DELETE' })).status).toBe(405)

    // The assistant's chat is opened by the cookie alone, so never by another site's page.
    const crossSite = await ask('/api/assistant', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'cross-site' },
    })

    expect(crossSite.status).toBe(403)

    // There are no pages.
    expect((await ask('/')).status).toBe(404)
    expect((await ask('/contacts')).status).toBe(404)

    // Signed out, a link opened in a browser goes to the front end's sign-in page.
    const { pageAddress } = await import('../../src/server/front-end')
    expect(pageAddress({}, 'signIn')).toBe('/sign-in')

    // The unsubscribe link from an email is answered here when the front end has no page for it:
    // opening it changes nothing, and a link nobody signed is refused.
    const forged = await ask('/unsubscribe?t=forged')
    expect(forged.status).toBe(400)
    expect(forged.headers.get('content-type')).toContain('text/html')
  },
)

exampleTest(
  'a route of the app whose handler no route adapter made is refused at start',
  async () => {
    const { headlessServer } = await import('../../src/headless')
    const { publicRoute } = await import('../../src/server/handlers')

    const bare = () => Promise.resolve(new Response('anyone'))
    const checked = publicRoute('test.hello', () => new Response('hello'))

    expect(() => headlessServer({ routes: { '/api/open': { GET: bare, POST: checked } } })).toThrow(
      'GET /api/open',
    )

    const served = headlessServer({ routes: { '/api/hello': { GET: checked } } })
    const answer = await served.fetch(new Request('https://api.example.com/api/hello'))

    expect(await answer.text()).toBe('hello')
  },
)

exampleTest(
  'an Authorization header this server cannot read is refused, never passed over for the cookie',
  async () => {
    // The development sign-in would let a request with no header in.
    for (const authorization of ['abc.def.ghi', 'Basic dXNlcjpwYXNz', 'Bearer']) {
      const response = await post('session.get', undefined, { authorization })
      expect(response.status).toBe(401)
    }
  },
)

exampleTest('what the API says an operation answers is what it answers', async () => {
  const { id } = await create(`Described ${tag}`)
  const ref = { objectKey: 'companies', id }

  const asked: Record<string, object | undefined> = {
    'brand.get': undefined,
    'records.get': ref,
    'records.list': { objectKey: 'companies', q: `Described ${tag}` },
    'records.titles': { objectKey: 'companies', ids: [id] },
    'records.searchTitles': { objectKey: 'companies', q: 'Described' },
    'records.update': { ...ref, values: { employees: 3 } },
    'records.deleteMany': { objectKey: 'companies', ids: [crypto.randomUUID()] },
  }

  for (const [name, input] of Object.entries(asked)) {
    const response = await post(name, input && json(input))
    const { data } = await response.json()
    const said = operationNamed(name)?.answer?.safeParse(data)

    expect(response.status, name).toBe(200)
    expect(said?.error?.message, name).toBeUndefined()
    expect(said?.success, name).toBe(true)
  }

  // The same, where a client in another language reads it.
  const document = await (await fetch(`${base}/openapi.json`)).json()

  const answer = (name: string) =>
    document.paths[`/${name}`].post.responses[200].content['application/json'].schema.properties
      .data

  expect(answer('records.create').required).toEqual(['id'])
  expect(answer('records.list').required).toContain('rows')
  // An operation that says nothing of its answer is still JSON, of any shape.
  expect(answer('search.deep')).toEqual({})
})
