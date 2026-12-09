import { afterAll, beforeEach, describe, expect, test } from 'bun:test'

import { readUIMessageStream, uiMessageChunkSchema } from 'ai'
import { Effect, Layer } from 'effect'

import {
  buildActorHeader,
  normalizeWorkflowName,
  swirlsV2,
} from '../../src/adapters/agents/swirls-v2/server'
import {
  createSseParser,
  createStreamTranslator,
  toUiMessages,
} from '../../src/adapters/agents/swirls-v2/stream'
import { Agents, type AssistantChat } from '../../src/server/runtime/agents'
import type { Session } from '../../src/server/runtime/auth'
import { cronAuthorized, toolAuthorized } from '../../src/server/runtime/boundary'
import { httpLayer } from '../../src/server/runtime/http'
import { CurrentRequest } from '../../src/server/runtime/request'
import { makeStore, Store } from '../../src/server/store/store'
import { runWithEnv, testRuntime, withEnv } from '../../src/testing/run'

type RecordedCall = {
  method: string
  path: string
  query: string
  authorization: string | null
  actor: string | null
  actorToken: string | null
  body: string
}

let calls: RecordedCall[] = []
let failRuns = false
let chatMode: 'sse' | 'sse-aisdk' | 'json-direct' | 'json-poll' = 'sse'
let resumeActive = false
let pollReadCount = 0
let storedMessages: Array<{ id: string; role: string; text: string }> = []
let deletedIds = new Set<string>()
let renamedTitles = new Map<string, string>()

const sseStream = (lines: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder()

      for (const line of lines) {
        controller.enqueue(encoder.encode(line))
      }

      controller.close()
    },
  })

const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(request) {
    const url = new URL(request.url)
    const body = await request.text()

    calls.push({
      method: request.method,
      path: url.pathname,
      query: url.search,
      authorization: request.headers.get('authorization'),
      actor: request.headers.get('x-swirls-actor'),
      actorToken: request.headers.get('x-swirls-actor-token'),
      body,
    })

    if (request.method === 'POST' && url.pathname === '/oauth2/token') {
      const params = new URLSearchParams(body)
      const subject = params.get('subject_token') ?? 'unknown'
      return Response.json({ access_token: `exchanged:${subject}`, expires_in: 900 })
    }

    if (request.method === 'POST' && url.pathname === '/swirls/runs') {
      if (failRuns) {
        return Response.json({ message: 'Engine exploded' }, { status: 500 })
      }

      const parsed = JSON.parse(body) as { workflow: string; businessId?: string }
      return Response.json({
        runId: `run_${parsed.workflow}_1`,
        url: `https://app.swirls.ai/runs/run_${parsed.workflow}_1`,
      })
    }

    if (request.method === 'GET' && url.pathname === '/agents/conversations') {
      return Response.json({
        conversations: [
          { id: 'conv_1', title: 'Pipeline check', updatedAt: '2026-12-09T10:00:00.000Z' },
        ],
      })
    }

    if (request.method === 'POST' && url.pathname === '/agents/conversations') {
      return Response.json({ id: 'conv_new' })
    }

    const convMatch = /^\/agents\/conversations\/([^/]+)$/.exec(url.pathname)

    if (convMatch) {
      const id = decodeURIComponent(convMatch[1] ?? '')

      if (request.method === 'PATCH') {
        if (id === 'missing') {
          return new Response('Not found', { status: 404 })
        }

        const parsed = JSON.parse(body) as { title: string }
        renamedTitles.set(id, parsed.title)
        return Response.json({ id, title: parsed.title })
      }

      if (request.method === 'DELETE') {
        if (id === 'missing') {
          return new Response('Not found', { status: 404 })
        }

        deletedIds.add(id)
        return Response.json({ deleted: true })
      }
    }

    const msgMatch = /^\/agents\/conversations\/([^/]+)\/messages$/.exec(url.pathname)

    if (msgMatch) {
      if (request.method === 'GET') {
        pollReadCount += 1

        if (chatMode === 'json-poll' && pollReadCount >= 2) {
          return Response.json({
            messages: [
              ...storedMessages,
              { id: 'm_poll', role: 'assistant', text: 'Polled answer from v2' },
            ],
          })
        }

        return Response.json({ messages: storedMessages })
      }

      if (request.method === 'POST') {
        if (chatMode === 'sse') {
          return new Response(
            sseStream([
              'event: tool.call\ndata: {"toolCallId":"tc_1","toolName":"spool_search","input":{"objectKey":"deals"}}\n\n',
              'event: tool.result\ndata: {"toolCallId":"tc_1","output":{"rows":[{"name":"Acme"}]}}\n\n',
              'event: text.delta\ndata: {"partId":"p1","delta":"Found "}\n\n',
              'event: text.delta\ndata: {"partId":"p1","delta":"1 deal."}\n\n',
              'event: done\ndata: {"type":"done"}\n\n',
            ]),
            { headers: { 'content-type': 'text/event-stream' } },
          )
        }

        if (chatMode === 'sse-aisdk') {
          return new Response(
            sseStream([
              'data: {"type":"start"}\n\n',
              'data: {"type":"start-step"}\n\n',
              'data: {"type":"text-start","id":"t1"}\n\n',
              'data: {"type":"text-delta","id":"t1","delta":"Direct chunk"}\n\n',
              'data: {"type":"text-end","id":"t1"}\n\n',
              'data: {"type":"finish-step"}\n\n',
              'data: {"type":"finish"}\n\n',
              'data: [DONE]\n\n',
            ]),
            { headers: { 'content-type': 'text/event-stream' } },
          )
        }

        if (chatMode === 'json-direct') {
          return Response.json({
            message: { id: 'm2', role: 'assistant', text: 'Direct JSON reply' },
          })
        }

        return Response.json({ status: 'pending', messageId: 'm_pending' }, { status: 202 })
      }
    }

    const streamMatch = /^\/agents\/conversations\/([^/]+)\/stream$/.exec(url.pathname)

    if (streamMatch && request.method === 'GET') {
      if (!resumeActive) {
        return new Response(null, { status: 204 })
      }

      return new Response(
        sseStream([
          'data: {"type":"text.delta","delta":"Resumed "}\n\n',
          'data: {"type":"text.delta","delta":"reply"}\n\n',
          'data: [DONE]\n\n',
        ]),
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }

    return new Response('not found', { status: 404 })
  },
})

const origin = `http://127.0.0.1:${server.port}`

afterAll(async () => {
  await server.stop(true)
})

beforeEach(() => {
  calls = []
  failRuns = false
  chatMode = 'sse'
  resumeActive = false
  pollReadCount = 0
  storedMessages = [{ id: 'm1', role: 'user', text: 'Hi' }]
  deletedIds = new Set()
  renamedTitles = new Map()
})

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

const makeRuntime = (
  env: Record<string, string>,
  session: Session | null = null,
  headers: Record<string, string> = {},
  options: Parameters<typeof swirlsV2>[0] = {},
) => {
  const adapter = swirlsV2({ pollIntervalMs: 10, pollTimeoutMs: 500, ...options })

  const base = adapter.layer.pipe(
    Layer.provide(httpLayer()),
    Layer.provide(Layer.succeed(Store, noStore)),
    Layer.provideMerge(withEnv(env)),
  )

  const reqLayer = Layer.succeed(CurrentRequest, {
    headers: new Headers(headers),
    signal: undefined,
    session,
  })

  return testRuntime(Layer.merge(base, reqLayer))
}

const staffSession = (overrides: Partial<Session> = {}): Session => ({
  userId: 'user_ana',
  email: 'ana@acme.com',
  name: 'Ana Ortiz',
  getToken: async () => 'user-fabric-token',
  ...overrides,
})

const readSseChunks = async (response: Response) => {
  const text = await response.text()

  const lines = text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => block.slice(6))

  const chunks = []

  for (const line of lines) {
    if (line === '[DONE]') {
      continue
    }

    const checked = await uiMessageChunkSchema().validate?.(JSON.parse(line))
    expect(checked?.success).toBe(true)

    if (checked?.success) {
      chunks.push(checked.value)
    }
  }

  return { chunks, hasDone: lines.includes('[DONE]') }
}

describe('swirlsV2 helpers', () => {
  test('normalizes workflow: and swirls: prefixes', () => {
    expect(normalizeWorkflowName('workflow:enrich_contact')).toBe('enrich_contact')
    expect(normalizeWorkflowName('swirls:new_contact')).toBe('new_contact')
    expect(normalizeWorkflowName('site_profile')).toBe('site_profile')
  })

  test('builds X-Swirls-Actor from workflow input or falls back to session', () => {
    expect(
      buildActorHeader({ actor: { id: 'u1', email: 'a@b.com', name: 'Ada' } }, staffSession()),
    ).toEqual({
      externalUserId: 'u1',
      email: 'a@b.com',
      name: 'Ada',
    })

    expect(buildActorHeader(null, staffSession())).toEqual({
      externalUserId: 'user_ana',
      email: 'ana@acme.com',
      name: 'Ana Ortiz',
    })

    expect(buildActorHeader(null, null)).toBeNull()
  })

  test('parses SSE frames split across chunk boundaries and translates messages', () => {
    const parser = createSseParser()
    expect(parser.push('event: text.delta\nda')).toEqual([])

    expect(parser.push('ta: {"delta":"hi"}\n\n')).toEqual([
      { event: 'text.delta', data: '{"delta":"hi"}' },
    ])

    const translator = createStreamTranslator()
    const first = translator.push({ event: 'text.delta', data: '{"delta":"hi"}' })

    expect(first.chunks.map((c) => c.type)).toEqual([
      'start',
      'start-step',
      'text-start',
      'text-delta',
    ])

    expect(translator.end().map((c) => c.type)).toEqual(['text-end', 'finish-step', 'finish'])

    expect(
      toUiMessages([
        { id: '1', role: 'person', text: 'Hello' },
        { id: '2', role: 'agent', content: 'World' },
      ]),
    ).toEqual([
      { id: '1', role: 'user', parts: [{ type: 'text', text: 'Hello', state: 'done' }] },
      { id: '2', role: 'assistant', parts: [{ type: 'text', text: 'World', state: 'done' }] },
    ])
  })
})

describe('swirlsV2 auth resolution priority & workflow execution', () => {
  test('1. SWIRLS_APP_TOKEN wins over Vercel OIDC, SWIRLS_API_KEY, and session token', async () => {
    const rt = makeRuntime(
      {
        SWIRLS_API_URL: origin,
        SWIRLS_BUSINESS_ID: 'biz_1',
        SWIRLS_APP_TOKEN: 'vitamina_macaroon_123',
        VERCEL_OIDC_TOKEN: 'vercel_jwt',
        SWIRLS_API_KEY: 'sk_static',
      },
      staffSession(),
      { 'x-vercel-oidc-token': 'header_vercel_jwt' },
    )

    const res = await rt.runPromise(
      Agents.use((a) =>
        a.executeWorkflow('workflow:enrich_contact', {
          objectKey: 'contacts',
          record: { id: 'c1' },
          actor: { id: 'user_ana', email: 'ana@acme.com', name: 'Ana Ortiz' },
          trigger: 'action:enrich',
        }),
      ),
    )

    expect(res).toEqual({
      skipped: false,
      executionId: 'run_enrich_contact_1',
      runId: 'run_enrich_contact_1',
      url: 'https://app.swirls.ai/runs/run_enrich_contact_1',
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.authorization).toBe('Bearer vitamina_macaroon_123')
    expect(calls[0]?.actorToken).toBe('user-fabric-token')

    expect(JSON.parse(calls[0]?.actor ?? 'null')).toEqual({
      externalUserId: 'user_ana',
      email: 'ana@acme.com',
      name: 'Ana Ortiz',
    })

    expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({
      workflow: 'enrich_contact',
      businessId: 'biz_1',
    })

    await rt.dispose()
  })

  test('2. Vercel OIDC token is exchanged via Fabric federation, cached, and beats SWIRLS_API_KEY', async () => {
    const rt = makeRuntime(
      {
        SWIRLS_API_URL: origin,
        SWIRLS_BUSINESS_ID: 'biz_1',
        SWIRLS_FEDERATION_TOKEN_URL: `${origin}/oauth2/token`,
        SWIRLS_API_KEY: 'sk_static',
      },
      staffSession(),
      { 'x-vercel-oidc-token': 'vercel_oidc_header_jwt' },
    )

    await rt.runPromise(Agents.use((a) => a.executeWorkflow('swirls:new_contact', {})))
    await rt.runPromise(Agents.use((a) => a.executeWorkflow('swirls:new_contact', {})))

    const exchanges = calls.filter((c) => c.path === '/oauth2/token')
    const runs = calls.filter((c) => c.path === '/swirls/runs')

    // Second call uses cached exchanged token.
    expect(exchanges).toHaveLength(1)
    expect(runs).toHaveLength(2)
    expect(runs[0]?.authorization).toBe('Bearer exchanged:vercel_oidc_header_jwt')
    expect(runs[1]?.authorization).toBe('Bearer exchanged:vercel_oidc_header_jwt')
    await rt.dispose()
  })

  test('3. SWIRLS_API_KEY beats per-user session token when workload and Vercel OIDC are unset', async () => {
    const rt = makeRuntime(
      { SWIRLS_API_URL: origin, SWIRLS_PROJECT_ID: 'proj_legacy', SWIRLS_API_KEY: 'sk_static' },
      staffSession(),
    )

    await rt.runPromise(Agents.use((a) => a.executeWorkflow('new_contact', {})))
    expect(calls[0]?.authorization).toBe('Bearer sk_static')
    expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({ businessId: 'proj_legacy' })
    await rt.dispose()
  })

  test('4. falls back to per-user Fabric token from session.getToken()', async () => {
    const rt = makeRuntime({ SWIRLS_API_URL: origin }, staffSession())
    await rt.runPromise(Agents.use((a) => a.executeWorkflow('new_contact', {})))
    expect(calls[0]?.authorization).toBe('Bearer user-fabric-token')
    expect(calls[0]?.actorToken).toBeNull()
    await rt.dispose()
  })

  test('skips cleanly when unconfigured or no credential is available, and never retries a failed run', async () => {
    const unconfigured = makeRuntime({})
    expect(await unconfigured.runPromise(Agents.use((a) => a.configured))).toBe(false)

    expect(
      await unconfigured.runPromise(Agents.use((a) => a.executeWorkflow('new_contact', {}))),
    ).toMatchObject({
      skipped: true,
    })

    await unconfigured.dispose()

    const noCreds = makeRuntime({ SWIRLS_API_URL: origin }, null)

    expect(
      await noCreds.runPromise(Agents.use((a) => a.executeWorkflow('new_contact', {}))),
    ).toMatchObject({
      skipped: true,
    })

    await noCreds.dispose()

    failRuns = true
    const failing = makeRuntime({ SWIRLS_API_URL: origin, SWIRLS_APP_TOKEN: 'tok_1' })

    const err = await failing.runPromise(
      Effect.flip(Agents.use((a) => a.executeWorkflow('new_contact', {}))),
    )

    expect(err.message).toBe('Engine exploded')
    expect(calls.filter((c) => c.path === '/swirls/runs')).toHaveLength(1)
    await failing.dispose()
  })
})

describe('swirlsV2 assistant chat (CRUD, SSE streaming, resume, polling fallback)', () => {
  const openChat = async (rt: ReturnType<typeof makeRuntime>): Promise<AssistantChat> => {
    const chat = await rt.runPromise(Agents.use((a) => a.chat))
    expect(chat).not.toBeNull()
    return chat!
  }

  test('conversation CRUD is owner-scoped and sends X-Swirls-Actor', async () => {
    const rt = makeRuntime(
      { SWIRLS_API_URL: origin, SWIRLS_BUSINESS_ID: 'biz_1', SWIRLS_APP_TOKEN: 'tok_app' },
      staffSession(),
    )

    const chat = await openChat(rt)
    expect(chat.shared).toBe(false)

    const sessions = await chat.listSessions({ limit: 10 })
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.sessionId).toBe('conv_1')
    expect(calls[0]?.query).toContain('owner=user_ana')
    expect(calls[0]?.query).toContain('agent=spool_assistant')
    expect(JSON.parse(calls[0]?.actor ?? 'null')).toMatchObject({ externalUserId: 'user_ana' })

    const created = await chat.createSession({ title: 'Q4 deals' })
    expect(created).toEqual({ sessionId: 'conv_new' })

    expect(await chat.renameSession?.('conv_1', 'Renamed')).toBe(true)
    expect(renamedTitles.get('conv_1')).toBe('Renamed')
    expect(await chat.renameSession?.('missing', 'Nope')).toBe(false)

    expect(await chat.deleteSession('conv_1')).toBe(true)
    expect(deletedIds.has('conv_1')).toBe(true)
    expect(await chat.deleteSession('missing')).toBe(false)

    const history = await chat.getMessages('conv_1')
    expect(history.messages).toHaveLength(1)

    await rt.dispose()
  })

  test('streams Swirls v2 SSE events as valid AI SDK v1 UI messages', async () => {
    const rt = makeRuntime({ SWIRLS_API_URL: origin, SWIRLS_APP_TOKEN: 'tok_app' }, staffSession())

    const chat = await openChat(rt)

    const req = new Request('http://app.test/api/assistant', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'conv_1',
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'List deals' }] }],
      }),
    })

    const res = await chat.forwardSend(req, {
      author: { memberId: 'user_ana', displayName: 'Ana Ortiz' },
    })

    expect(res.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1')
    const { chunks, hasDone } = await readSseChunks(res)
    expect(hasDone).toBe(true)

    const messages = []

    for await (const msg of readUIMessageStream({
      stream: new ReadableStream({
        start(c) {
          for (const chunk of chunks) {
            c.enqueue(chunk)
          }

          c.close()
        },
      }),
    })) {
      messages.push(msg)
    }

    const final = messages.at(-1)
    expect(final?.parts.some((p) => p.type === 'text' && p.text === 'Found 1 deal.')).toBe(true)
    expect(final?.parts.some((p) => p.type === 'dynamic-tool')).toBe(true)

    const sendCall = calls.find((c) => c.path === '/agents/conversations/conv_1/messages')

    expect(JSON.parse(sendCall?.actor ?? 'null')).toEqual({
      externalUserId: 'user_ana',
      name: 'Ana Ortiz',
      email: 'ana@acme.com',
    })

    await rt.dispose()
  })

  test('passes through AI SDK v1 chunks, supports resume stream, and falls back to JSON/polling', async () => {
    const rt = makeRuntime({ SWIRLS_API_URL: origin, SWIRLS_APP_TOKEN: 'tok_app' }, staffSession())

    const chat = await openChat(rt)

    const makeSendReq = () =>
      new Request('http://app.test/api/assistant', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'conv_1',
          messages: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        }),
      })

    // AI SDK v1 passthrough
    chatMode = 'sse-aisdk'

    const directRes = await chat.forwardSend(makeSendReq(), {
      author: { memberId: 'user_ana', displayName: 'Ana Ortiz' },
    })

    const directChunks = await readSseChunks(directRes)

    expect(
      directChunks.chunks.some((c) => c.type === 'text-delta' && c.delta === 'Direct chunk'),
    ).toBe(true)

    // Direct non-SSE JSON reply fallback
    chatMode = 'json-direct'

    const jsonRes = await chat.forwardSend(makeSendReq(), {
      author: { memberId: 'user_ana', displayName: 'Ana Ortiz' },
    })

    const jsonChunks = await readSseChunks(jsonRes)

    expect(
      jsonChunks.chunks.some((c) => c.type === 'text-delta' && c.delta === 'Direct JSON reply'),
    ).toBe(true)

    // Async pending JSON reply polling fallback
    chatMode = 'json-poll'

    const pollRes = await chat.forwardSend(makeSendReq(), {
      author: { memberId: 'user_ana', displayName: 'Ana Ortiz' },
    })

    const pollChunks = await readSseChunks(pollRes)

    expect(
      pollChunks.chunks.some((c) => c.type === 'text-delta' && c.delta === 'Polled answer from v2'),
    ).toBe(true)

    // Resume stream: 204 when inactive, SSE when active
    resumeActive = false
    expect((await chat.forwardResumeStream('conv_1')).status).toBe(204)

    resumeActive = true
    const resumed = await chat.forwardResumeStream('conv_1')
    expect(resumed.status).toBe(200)
    const resumedChunks = await readSseChunks(resumed)

    expect(
      resumedChunks.chunks
        .filter((c) => c.type === 'text-delta')
        .map((c) => c.delta)
        .join(''),
    ).toBe('Resumed reply')

    await rt.dispose()
  })
})

describe('v2 callback & cron secrets in boundary', () => {
  test('toolAuthorized accepts SWIRLS_APP_CALLBACK_SECRET and falls back to SWIRLS_APP_TOKEN', async () => {
    const secret = 'callback-secret-at-least-32-characters-long'
    const headers = new Headers({ authorization: `Bearer ${secret}` })

    expect(await runWithEnv({ SWIRLS_APP_CALLBACK_SECRET: secret }, toolAuthorized(headers))).toBe(
      true,
    )

    expect(
      await runWithEnv(
        {
          SWIRLS_APP_CALLBACK_SECRET: secret,
          SWIRLS_APP_TOKEN: 'other-workload-token-32-chars-long',
        },
        toolAuthorized(new Headers({ authorization: 'Bearer other-workload-token-32-chars-long' })),
      ),
    ).toBe(false)

    expect(await runWithEnv({ SWIRLS_APP_TOKEN: secret }, toolAuthorized(headers))).toBe(true)
  })

  test('cronAuthorized accepts SWIRLS_CRON_SECRET and falls back to CRON_SECRET', async () => {
    const secret = 'swirls-cron-secret-24ch'
    const headers = new Headers({ authorization: `Bearer ${secret}` })

    expect(await runWithEnv({ SWIRLS_CRON_SECRET: secret }, cronAuthorized(headers))).toBe(true)
    expect(await runWithEnv({ CRON_SECRET: secret }, cronAuthorized(headers))).toBe(true)
  })
})
