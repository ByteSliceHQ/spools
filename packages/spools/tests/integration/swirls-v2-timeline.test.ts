import { afterAll, beforeAll, expect } from 'bun:test'

import { Effect, Layer } from 'effect'

import { swirlsV2 } from '../../src/adapters/agents/swirls-v2/server'
import { runTarget } from '../../src/server/actions'
import * as records from '../../src/server/records'
import { httpLayer } from '../../src/server/runtime/http'
import * as service from '../../src/server/service'
import { makeStore, Store } from '../../src/server/store/store'
import { installLiveServices, installStandIns, run } from '../../src/testing/run'
import { exampleTest, isExampleApp } from './example-app'

const tag = `sv2_${Date.now()}`
const user = { id: 'user_test', email: 'tester@example.com', name: 'Test User' }
const ids: string[] = []
let recordedActor: string | null = null

const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(request) {
    const url = new URL(request.url)

    if (request.method === 'POST' && url.pathname === '/swirls/runs') {
      recordedActor = request.headers.get('x-swirls-actor')
      return Response.json({
        runId: 'run_timeline_42',
        url: 'https://app.swirls.ai/runs/run_timeline_42',
      })
    }

    return new Response('not found', { status: 404 })
  },
})

const savedEnv = {
  url: process.env['SWIRLS_API_URL'],
  token: process.env['SWIRLS_APP_TOKEN'],
}

const untouched = Effect.die('swirlsV2 does not touch the database')

const noStore = makeStore({
  find: () => untouched,
  count: () => untouched,
  countValues: () => untouched,
  insert: () => untouched,
  update: () => untouched,
  remove: () => untouched,
  refreshDates: () => untouched,
  lock: () => untouched,
  transaction: () => untouched,
  ping: untouched,
})

beforeAll(async () => {
  process.env['SWIRLS_API_URL'] = `http://127.0.0.1:${server.port}`
  process.env['SWIRLS_APP_TOKEN'] = 'vitamina_timeline_test_token_1234567890'

  await installStandIns({
    agents: swirlsV2().layer.pipe(
      Layer.provide(httpLayer()),
      Layer.provide(Layer.succeed(Store, noStore)),
    ),
  })
})

afterAll(async () => {
  await installLiveServices()
  await server.stop(true)

  if (savedEnv.url === undefined) {
    delete process.env['SWIRLS_API_URL']
  } else {
    process.env['SWIRLS_API_URL'] = savedEnv.url
  }

  if (savedEnv.token === undefined) {
    delete process.env['SWIRLS_APP_TOKEN']
  } else {
    process.env['SWIRLS_APP_TOKEN'] = savedEnv.token
  }

  if (!isExampleApp) {
    return
  }

  for (const id of ids) {
    await run(records.deleteRecord('contacts', id))
  }
})

exampleTest(
  'swirlsV2 workflow runs record runId, run url on the timeline, and pass actor header',
  async () => {
    const record = await run(service.createRecord('contacts', { name: `Lead ${tag}` }, user))
    ids.push(record.id)

    const result = await run(
      runTarget('workflow:enrich_contact', {
        objectKey: 'contacts',
        record,
        actor: user,
        trigger: 'action:enrich',
      }),
    )

    expect(result).toEqual({
      message: 'Started workflow "enrich_contact"',
      runId: 'run_timeline_42',
      url: 'https://app.swirls.ai/runs/run_timeline_42',
    })

    expect(JSON.parse(recordedActor ?? 'null')).toEqual({
      externalUserId: user.id,
      email: user.email,
      name: user.name,
    })

    const activities = await run(records.listActivities('contacts', record.id))
    const workflowActivity = activities.find((a) => a.kind === 'workflow')
    expect(workflowActivity?.summary).toBe('started workflow enrich_contact')
    expect(workflowActivity?.body).toBe('https://app.swirls.ai/runs/run_timeline_42')
  },
)
