import { afterAll, beforeAll, expect, test } from 'bun:test'

import { Cause, Effect, Exit, Layer } from 'effect'

import starter from '../../../../apps/starter/spool.config.json'
import extensions from '../../../../apps/starter/src/app/extensions'
import { devAuth } from '../../src/adapters/auth/dev/server'
import * as operations from '../../src/server/durable'
import { disposeRuntime } from '../../src/server/runtime/app'
import { restoreSpool, spool, type Spool } from '../../src/server/spool'
import { Store } from '../../src/server/store/store'
import { run, failure, installStandIns } from '../../src/testing/run'
import { type FixtureStore, OPENING, openFixtureStore } from '../support/fixture-store'
import { servers, onAll, shutDown } from '../support/servers'

let before: Spool
let opened: FixtureStore

beforeAll(async () => {
  before = spool()

  opened = await openFixtureStore('durable', {
    config: starter,
    extensions,
    modules: [operations.durable],
    auth: devAuth(),
  })

  await installStandIns({})
}, OPENING)

afterAll(async () => {
  restoreSpool(before)
  await disposeRuntime()
  await opened.close()
})

const quota = { resource: 'export', subject: 'scope-a', windowMs: 86400000, limit: 2 }
const work = { actor: 'example', operation: 'export', key: 'example', timeoutMs: 3000 }

test('one dispatch across runtimes, releases cannot refund another subject', async () => {
  const pool = servers(3, Layer.empty)

  try {
    let calls = 0

    const program = operations.run({
      ...work,
      quota,
      execute: ({ idempotencyKey }) =>
        Effect.sync(() => {
          calls++
          return { value: idempotencyKey, reference: 'file-one' }
        }),
    })

    const results = await onAll(pool, program, 2)
    expect(results.filter(Exit.isSuccess)).toHaveLength(1)
    expect(calls).toBe(1)

    expect(await run(operations.status(work))).toMatchObject({
      state: 'succeeded',
      reference: 'file-one',
    })

    expect((await run(operations.remaining(quota))).remaining).toBe(1)
    const slots = await onAll(pool, operations.reserve(quota), 3)
    expect(slots.filter(Exit.isSuccess)).toHaveLength(1)
    expect((await failure(operations.reserve(quota)))._tag).toBe('QuotaExceeded')
    const id = slots.find(Exit.isSuccess)?.value ?? ''
    expect(await run(operations.release(id, 'other'))).toBe(false)
    expect(await run(operations.release(id, quota.subject))).toBe(true)
    expect(await run(operations.release(id, quota.subject))).toBe(false)
    expect((await run(operations.remaining(quota))).remaining).toBe(1)
  } finally {
    await shutDown(pool)
  }
})

test('defects, interruption and timeouts are uncertain and cannot dispatch again', async () => {
  for (const [key, effect] of [
    ['defect', Effect.die('private')],
    ['timeout', Effect.never],
    ['cancel', Effect.interrupt],
  ] as const) {
    const job = {
      ...work,
      key,
      timeoutMs: 20,
      quota: { ...quota, subject: key },
      execute: () => effect,
    }

    expect(Exit.isFailure(await run(Effect.exit(operations.run(job))))).toBe(true)
    expect(await run(operations.status(job))).toMatchObject({ state: 'uncertain', charged: true })
    expect(await failure(operations.run(job))).toMatchObject({ reason: 'duplicate' })
    await run(operations.reconcile(job, { state: 'succeeded', reference: 'receipt' }))

    expect(await failure(operations.reconcile(job, { state: 'failed' }))).toMatchObject({
      reason: 'changed',
    })
  }
})

test('known refusal can refund, ambient transactions and invalid limits cannot dispatch', async () => {
  const job = {
    ...work,
    key: 'refused',
    quota: { ...quota, subject: 'new', onFailure: 'release' as const },
    execute: () => Effect.fail('denied'),
    rejected: (error: string) => error === 'denied',
  }

  expect(await failure(operations.run(job))).toMatchObject({ reason: 'failed' })
  expect(await run(operations.status(job))).toMatchObject({ state: 'failed', charged: false })
  expect((await failure(operations.reserve({ ...quota, limit: 0 })))._tag).toBe('Invalid')

  expect((await failure(Store.use((db) => db.transaction(operations.run(job)))))._tag).toBe(
    'Invalid',
  )
})

test('only expired work becomes uncertain, an explicit policy can return its slot', async () => {
  const job = {
    ...work,
    key: 'expired',
    quota: { ...quota, subject: 'expiry', onUncertain: 'release' as const },
    execute: () => Effect.succeed({ value: true }),
  }

  await run(operations.run(job))

  await opened.sql.exec(
    "update durable_attempts set state='running',expires=now()-interval '1 minute' where key='expired'",
  )

  expect(await run(operations.recover('other'))).toEqual([])

  const sweeps = await Promise.all([
    run(operations.recover(work.actor)),
    run(operations.recover(work.actor)),
  ])

  const attempt = await run(operations.status(job))

  expect(sweeps.flat()).toEqual([
    { id: attempt?.id ?? '', actor: job.actor, operation: job.operation, key: job.key },
  ])

  expect(await run(operations.status(job))).toMatchObject({ state: 'uncertain', charged: false })
  expect(await failure(operations.run(job))).toMatchObject({ reason: 'duplicate' })
})

test('a full window leaves the operation unclaimed and subject windows independent', async () => {
  const single = { ...quota, subject: 'limited', limit: 1 }
  const id = await run(operations.reserve(single))

  const job = {
    ...work,
    key: 'deferred',
    quota: single,
    execute: () => Effect.succeed({ value: 1 }),
  }

  expect((await failure(operations.run(job)))._tag).toBe('QuotaExceeded')
  expect(await run(operations.status(job))).toBeNull()
  expect((await run(operations.remaining({ ...single, subject: 'another' }))).remaining).toBe(1)
  await run(operations.release(id, single.subject))
  expect(await run(operations.run(job))).toBe(1)
  expect((await failure(operations.status({ ...job, key: '' })))._tag).toBe('Invalid')
})

test('distinct request keys cannot overlap an unresolved operation for the same source', async () => {
  const first = { ...work, exclusive: 'document-one', key: 'tab-one' }
  const second = { ...first, key: 'tab-two', execute: () => Effect.succeed({ value: 'saved' }) }

  const outcome = await failure(
    operations.run({
      ...first,
      execute: () =>
        operations.run(second).pipe(
          Effect.flip,
          Effect.flatMap((error) => Effect.fail(error._tag)),
        ),
    }),
  )

  expect(outcome).toMatchObject({ reason: 'uncertain' })
  expect(await run(operations.status(second))).toBeNull()
  expect(await failure(operations.run(second))).toMatchObject({ reason: 'duplicate' })
  await run(operations.reconcile(first, { state: 'failed' }))
  expect(await run(operations.run(second))).toBe('saved')
})

test('a rejection mixed with an unknown outcome keeps the charge and source claim', async () => {
  const job = {
    ...work,
    key: 'mixed',
    exclusive: 'report',
    quota: { ...quota, subject: 'mixed', onFailure: 'release' as const },
    rejected: (error: string) => error === 'rejected',
    execute: () =>
      Effect.failCause(Cause.combine(Cause.fail('rejected'), Cause.fail('lost response'))),
  }

  expect(await failure(operations.run(job))).toMatchObject({ reason: 'uncertain' })
  expect(await run(operations.status(job))).toMatchObject({ state: 'uncertain', charged: true })

  expect(await failure(operations.run({ ...job, key: 'retry' }))).toMatchObject({
    reason: 'duplicate',
  })
})
