import { afterAll, beforeEach, describe, expect, test } from 'bun:test'

import { PGlite } from '@electric-sql/pglite'
import { readUIMessageStream, uiMessageChunkSchema, validateUIMessages } from 'ai'
import { Effect, Layer } from 'effect'
import { z } from 'zod'

import { eve, EveChat } from '../../src/adapters/agents/eve/server'
import { translator, waiting, workflowMessage } from '../../src/adapters/agents/eve/translate'
import { pglite } from '../../src/adapters/database/pglite/server'
import { Agents, type AssistantChat } from '../../src/server/runtime/agents'
import type { Session } from '../../src/server/runtime/auth'
import { httpLayer } from '../../src/server/runtime/http'
import { CurrentRequest } from '../../src/server/runtime/request'
import { schemaSql } from '../../src/server/store/schema-sql'
import { testRuntime, withEnv } from '../../src/testing/run'

// The eve adapter against a stand-in agent on this machine that speaks eve's
// HTTP API: sessions, messages and the NDJSON stream. eve's own client reads
// the stand-in, and refuses a stream that isn't the version it knows, so the
// stand-in is held to the protocol by the client itself. What the adapter
// sends a browser is read back with the AI SDK's own reader and schema.

type Call = { method: string; path: string; authorization: string | null; body: unknown }

type Fact = { type: string; scope?: Record<string, string>; data: Record<string, unknown> }
type Line = { at: string; facts: Fact[] } | { progress: Fact }

/** What the stand-in was asked, in order. */
let calls: Call[] = []
/** Each session's stream, as stored lines. */
let streams = new Map<string, Line[]>()
/** The lines the next message's turn writes, given its delivery id. */
let script: (deliveryId: string, said: string) => Line[] = () => []
let sessions = 0
let deliveries = 0

const AT = '2026-12-05T10:00:00.000Z'
const line = (...facts: Fact[]): Line => ({ at: AT, facts })
const turnScope = { turnId: 'turn_0', runId: 'run_0' }

const delta = (partId: string, text: string, kind?: string): Line => ({
  progress: {
    type: 'content.delta',
    scope: turnScope,
    data: kind ? { partId, kind, delta: text } : { partId, delta: text },
  },
})

const settled = (deliveryId: string, outcome = 'completed', extra = {}): Line =>
  line(
    {
      type: 'turn.settled',
      scope: { turnId: 'turn_0' },
      data: { turnId: 'turn_0', outcome, ...extra },
    },
    { type: 'delivery.settled', data: { deliveryId, outcome: 'handled', turnId: 'turn_0' } },
  )

/**
 * A turn recorded from a real agent on eve 1.9.0 (its mock model, one tool):
 * asked which deals are open, it calls `find_records` and answers. The lines
 * are as eve stored them, with the delivery's id put in for the recorded one.
 */
const RECORDED_DELIVERY = 'a159bdfa-dde9-4101-9479-d1a741ba304c'
const recorded = await Bun.file(new URL('../fixtures/eve/turn.ndjson', import.meta.url)).text()

const lookedUp = (deliveryId: string): Line[] =>
  recorded
    .replaceAll(RECORDED_DELIVERY, deliveryId)
    .split('\n')
    .filter((stored) => stored !== '')
    .map((stored) => JSON.parse(stored))

const json = (body: unknown, sessionId: string) =>
  Response.json(body, { status: 202, headers: { 'x-eve-session-id': sessionId } })

const ndjson = (lines: Line[], from: number) =>
  new Response(
    // A heartbeat first, as eve sends one: a record of the route's, not a stored line.
    ['{"$eve":"heartbeat"}', ...lines.slice(from).map((stored) => JSON.stringify(stored))]
      .map((sent) => `${sent}\n`)
      .join(''),
    {
      headers: {
        'content-type': 'application/x-ndjson',
        'x-eve-stream-version': '27',
        // The position of the last stored line: what a bounded read stops after.
        'x-eve-stream-tail-index': String(lines.length - 1),
      },
    },
  )

const messageBody = z.object({ message: z.string().optional() }).loose()

const answer = async (request: Request): Promise<Response> => {
  const url = new URL(request.url)
  const text = await request.text()
  const body: unknown = text ? JSON.parse(text) : null

  calls.push({
    method: request.method,
    path: url.pathname,
    authorization: request.headers.get('authorization'),
    body,
  })

  const route = /^\/eve\/v1\/session(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(url.pathname)

  if (!route) {
    return new Response('the stand-in has no such endpoint', { status: 404 })
  }

  const [, sessionId, action] = route

  if (request.method === 'POST' && !sessionId) {
    sessions += 1
    const made = `wrun_${sessions}`
    const { message } = messageBody.parse(body ?? {})
    streams.set(made, [])

    if (message === undefined) {
      return json({ ok: true, sessionId: made }, made)
    }

    deliveries += 1
    streams.get(made)?.push(...script(`d_${deliveries}`, message))
    return json({ ok: true, sessionId: made, deliveryId: `d_${deliveries}` }, made)
  }

  const stream = sessionId ? streams.get(sessionId) : undefined

  if (!sessionId || !stream) {
    return Response.json({ ok: false, code: 'session_not_found' }, { status: 404 })
  }

  if (request.method === 'GET' && action === 'stream') {
    return ndjson(stream, Number(url.searchParams.get('startIndex') ?? 0))
  }

  if (request.method === 'POST' && (action === undefined || action === 'end')) {
    deliveries += 1
    const deliveryId = `d_${deliveries}`

    if (action === undefined) {
      stream.push(...script(deliveryId, messageBody.parse(body).message ?? ''))
    }

    return json({ ok: true, sessionId, deliveryId }, sessionId)
  }

  return new Response('the stand-in has no such endpoint', { status: 404 })
}

const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: answer })
const origin = `http://127.0.0.1:${server.port}`

afterAll(() => server.stop(true))

beforeEach(() => {
  calls = []
  streams = new Map()
  script = lookedUp
  sessions = 0
  deliveries = 0
})

const ENV = { EVE_URL: origin, EVE_TOKEN: 'a-token-the-agent-accepts' }

const signedIn = (userId: string): Session => ({ userId, getToken: async () => null })

/** A runtime with the adapter on a database of its own that has the adapter's table. */
const world = async (env: Record<string, string> = ENV) => {
  const client = await PGlite.create()

  for (const statement of schemaSql([EveChat])) {
    await client.exec(statement)
  }

  const rt = testRuntime(
    Layer.mergeAll(
      eve().layer.pipe(Layer.provide(pglite({ client }).layer), Layer.provide(httpLayer())),
      withEnv(env),
    ),
  )

  const as = <A, E>(session: Session | null, program: Effect.Effect<A, E, Agents>) =>
    rt.runPromise(
      program.pipe(
        Effect.provideService(CurrentRequest, {
          headers: new Headers(),
          signal: undefined,
          session,
        }),
      ),
    )

  return {
    start: (name: string, input: Record<string, unknown>) =>
      as(
        null,
        Agents.use((agents) => agents.executeWorkflow(name, input)),
      ),
    async chatFor(userId: string | null): Promise<AssistantChat> {
      const chat = await as(
        userId === null ? null : signedIn(userId),
        Agents.use((agents) => agents.chat),
      )

      if (!chat) {
        throw new Error('there is no chat for this request')
      }

      return chat
    },
    chatOrNull: (userId: string | null) =>
      as(
        userId === null ? null : signedIn(userId),
        Agents.use((agents) => agents.chat),
      ),
    close: () => rt.dispose(),
  }
}

const post = (sessionId: string, said: string, extra: Record<string, unknown> = {}) =>
  new Request('http://spool.test/api/assistant', {
    method: 'POST',
    body: JSON.stringify({
      id: sessionId,
      trigger: 'submit-message',
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: said }] }],
      ...extra,
    }),
  })

const author = { author: { memberId: 'u_ada', displayName: 'Ada' } }

/** The chunks of a reply, each held to the AI SDK's own schema. */
const chunksOf = async (response: Response) => {
  const lines = (await response.text()).split('\n\n').filter((entry) => entry !== '')
  expect(lines.at(-1)).toBe('data: [DONE]')

  const chunks = []

  for (const entry of lines.slice(0, -1)) {
    const parsed: unknown = JSON.parse(entry.replace(/^data: /, ''))
    const checked = await uiMessageChunkSchema().validate?.(parsed)
    expect(checked?.success).toBe(true)

    if (checked?.success) {
      chunks.push(checked.value)
    }
  }

  return chunks
}

describe('workflows', () => {
  test('a workflow is a session whose first message names it and carries its input', async () => {
    const w = await world()

    try {
      const run = await w.start('new_contact', { objectKey: 'contacts', record: { id: 'r1' } })
      expect(run).toEqual({ skipped: false, executionId: 'wrun_1' })

      const [made] = calls
      expect(made?.method).toBe('POST')
      expect(made?.path).toBe('/eve/v1/session')
      expect(made?.authorization).toBe('Bearer a-token-the-agent-accepts')

      expect(made?.body).toEqual({
        message: workflowMessage('new_contact', { objectKey: 'contacts', record: { id: 'r1' } }),
      })
    } finally {
      await w.close()
    }
  })

  test('without an agent to talk to it is skipped, and nothing is asked', async () => {
    const w = await world({})

    try {
      expect(await w.start('new_contact', {})).toEqual({
        skipped: true,
        reason: 'eve is not configured (EVE_URL)',
      })

      expect(calls).toEqual([])
      expect(await w.chatOrNull('u_ada')).toBeNull()
    } finally {
      await w.close()
    }
  })

  test('an agent that refuses is a failure staff can read', async () => {
    const w = await world({ EVE_URL: `${origin}/nowhere` })

    try {
      await expect(w.start('new_contact', {})).rejects.toThrow()
    } finally {
      await w.close()
    }
  })
})

describe('the chat', () => {
  test('nobody signed in has no chat', async () => {
    const w = await world()

    try {
      expect(await w.chatOrNull(null)).toBeNull()
    } finally {
      await w.close()
    }
  })

  test("a chat is its maker's alone: listed, opened, written to and deleted by nobody else", async () => {
    const w = await world()

    try {
      const ada = await w.chatFor('u_ada')
      const bob = await w.chatFor('u_bob')
      expect(ada.shared).toBe(false)

      const { sessionId } = await ada.createSession({ title: 'Renewals' })
      const sessions = await ada.listSessions()
      expect(sessions.map((s) => [s.sessionId, s.title])).toEqual([[sessionId, 'Renewals']])
      expect(await bob.listSessions()).toEqual([])

      await (await ada.forwardSend(post(sessionId, 'Which deals are open?'), author)).text()
      expect((await ada.getMessages(sessionId)).messages.length).toBeGreaterThan(0)

      const asked = calls.length
      expect(await bob.getMessages(sessionId)).toEqual({ messages: [] })
      expect((await bob.forwardSend(post(sessionId, 'Show me'), author)).status).toBe(404)
      expect(await bob.deleteSession(sessionId)).toBe(false)
      // Refused from the Spool's own table: the agent is never asked about a chat that isn't theirs.
      expect(calls.length).toBe(asked)

      expect(await ada.deleteSession(sessionId)).toBe(true)
      expect(calls.at(-1)?.path).toBe(`/eve/v1/session/${sessionId}/end`)
      expect(await ada.listSessions()).toEqual([])
      expect(await ada.deleteSession(sessionId)).toBe(false)
    } finally {
      await w.close()
    }
  })

  test('the chat written to last is listed first', async () => {
    const w = await world()

    try {
      const ada = await w.chatFor('u_ada')
      const first = await ada.createSession()
      const second = await ada.createSession()
      await (await ada.forwardSend(post(first.sessionId, 'Hello'), author)).text()

      expect((await ada.listSessions()).map((s) => s.sessionId)).toEqual([
        first.sessionId,
        second.sessionId,
      ])

      expect((await ada.listSessions({ limit: 1 })).length).toBe(1)
    } finally {
      await w.close()
    }
  })

  test("a reply streams back as the AI SDK's chunks, and reads as one message", async () => {
    const w = await world()

    try {
      const ada = await w.chatFor('u_ada')
      const { sessionId } = await ada.createSession()
      const response = await ada.forwardSend(post(sessionId, 'Which deals are open?'), author)

      expect(response.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1')
      expect(response.headers.get('content-type')).toBe('text/event-stream')

      const sent = calls.find((call) => call.path === `/eve/v1/session/${sessionId}`)

      expect(sent?.body).toEqual({
        message: 'Which deals are open?',
        clientContext: 'This message is from Ada.',
      })

      const chunks = await chunksOf(response)

      expect(chunks.map((chunk) => chunk.type)).toEqual([
        'start',
        'start-step',
        'tool-input-available',
        'tool-output-available',
        'text-start',
        'text-delta',
        'text-end',
        'finish-step',
        'finish',
      ])

      // What `useChat` makes of it.
      let message

      for await (const read of readUIMessageStream({
        stream: new ReadableStream({
          start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(chunk)
            }

            controller.close()
          },
        }),
      })) {
        message = read
      }

      expect(message?.role).toBe('assistant')

      expect(message?.parts.filter((part) => part.type !== 'step-start')).toMatchObject([
        {
          type: 'dynamic-tool',
          toolName: 'find_records',
          toolCallId: 'mock-tool-call-2-0-1-1',
          state: 'output-available',
          input: { object: 'deals' },
          output: { count: 2 },
        },
        { type: 'text', text: 'Two deals are open.', state: 'done' },
      ])
    } finally {
      await w.close()
    }
  })

  test("a chat's history is the AI SDK's messages", async () => {
    const w = await world()

    try {
      const ada = await w.chatFor('u_ada')
      const { sessionId } = await ada.createSession()
      expect(await ada.getMessages(sessionId)).toEqual({ messages: [] })

      await (await ada.forwardSend(post(sessionId, 'Which deals are open?'), author)).text()
      const { messages } = await ada.getMessages(sessionId)

      const valid = await validateUIMessages({ messages })
      expect(valid.map((message) => message.role)).toEqual(['user', 'assistant'])

      expect(valid[0]?.parts).toEqual([
        { type: 'text', text: 'Which deals are open?', state: 'done' },
      ])

      expect(valid[1]?.parts).toEqual([
        {
          type: 'dynamic-tool',
          toolName: 'find_records',
          toolCallId: 'mock-tool-call-2-0-1-1',
          state: 'output-available',
          input: { object: 'deals' },
          output: { count: 2 },
        },
        { type: 'text', text: 'Two deals are open.', state: 'done' },
      ])
    } finally {
      await w.close()
    }
  })

  test('a turn that fails says why, and the stream still ends whole', async () => {
    script = (deliveryId) => [
      line({ type: 'delivery.admitted', data: { deliveryId } }),
      delta('part_0', 'Let me'),
      settled(deliveryId, 'failed', {
        error: { code: 'model_failed', message: 'The model is down' },
      }),
    ]

    const w = await world()

    try {
      const ada = await w.chatFor('u_ada')
      const { sessionId } = await ada.createSession()
      const chunks = await chunksOf(await ada.forwardSend(post(sessionId, 'Hello'), author))

      expect(chunks.map((chunk) => chunk.type)).toEqual([
        'start',
        'start-step',
        'text-start',
        'text-delta',
        'error',
        'text-end',
        'finish-step',
        'finish',
      ])

      expect(chunks.find((chunk) => chunk.type === 'error')).toEqual({
        type: 'error',
        errorText: 'The model is down',
      })
    } finally {
      await w.close()
    }
  })

  test('what is not a message is refused before the agent is asked', async () => {
    const w = await world()

    try {
      const ada = await w.chatFor('u_ada')
      const { sessionId } = await ada.createSession()
      const asked = calls.length

      const refused = [
        new Request('http://spool.test/api/assistant', { method: 'POST', body: 'not json' }),
        post(sessionId, '   '),
        post(sessionId, 'Again', { trigger: 'regenerate-message' }),
        post(sessionId, 'Hello', {
          messages: [{ role: 'assistant', parts: [{ type: 'text', text: 'Hi' }] }],
        }),
      ]

      for (const request of refused) {
        expect((await ada.forwardSend(request, author)).status).toBe(400)
      }

      expect(calls.length).toBe(asked)
      expect(ada.regenerate).toBe(false)
      expect((await ada.forwardResumeStream(sessionId)).status).toBe(204)
    } finally {
      await w.close()
    }
  })
})

describe('the translation', () => {
  test('a hidden call is not shown, nor the answer to it', () => {
    const turn = translator()
    const meta = { position: { line: 0, index: 0 }, at: AT }

    expect(
      turn.push({
        type: 'call.requested',
        data: {
          callId: 'c1',
          owner: { runId: 'run_0' },
          capability: { kind: 'tool', name: 'internal', hidden: true },
        },
        meta,
      }),
    ).toEqual([])

    expect(
      turn.push({ type: 'call.settled', data: { callId: 'c1', outcome: 'completed' }, meta }),
    ).toEqual([])
  })

  test('reasoning streams as reasoning, and a part that comes whole is written whole', () => {
    const turn = translator()
    const meta = { position: { line: 0, index: 0 }, at: AT }

    expect(
      turn.push({
        type: 'content.delta',
        data: { partId: 'p1', kind: 'reasoning', delta: 'Looking it up' },
        meta,
      }),
    ).toEqual([
      { type: 'reasoning-start', id: 'p1' },
      { type: 'reasoning-delta', id: 'p1', delta: 'Looking it up' },
    ])

    expect(
      turn.push({
        type: 'content.completed',
        data: { partId: 'p1', kind: 'reasoning', phase: 'narration', value: 'Looking it up' },
        meta,
      }),
    ).toEqual([{ type: 'reasoning-end', id: 'p1' }])

    expect(
      turn.push({
        type: 'content.completed',
        data: { partId: 'p2', kind: 'text', phase: 'reply', value: 'Two deals are open.' },
        meta,
      }),
    ).toEqual([
      { type: 'text-start', id: 'p2' },
      { type: 'text-delta', id: 'p2', delta: 'Two deals are open.' },
      { type: 'text-end', id: 'p2' },
    ])

    // A structured result is not text, and a part already closed is not written again.
    expect(
      turn.push({
        type: 'content.completed',
        data: { partId: 'p3', kind: 'result', phase: 'reply', value: { ok: true } },
        meta,
      }),
    ).toEqual([])

    expect(
      turn.push({ type: 'content.delta', data: { partId: 'p2', delta: 'again' }, meta }),
    ).toEqual([])
  })

  test('a question the chat cannot answer is shown as text', () => {
    const turn = translator()

    const chunks = turn.push({
      type: 'interaction.opened',
      data: {
        interactionId: 'i1',
        subject: { turnId: 'turn_0' },
        request: { kind: 'approval', prompt: 'Send the email to 40 contacts?' },
      },
      meta: { position: { line: 0, index: 0 }, at: AT },
    })

    expect(chunks).toEqual([
      { type: 'text-start', id: 'asked-1' },
      { type: 'text-delta', id: 'asked-1', delta: waiting('Send the email to 40 contacts?') },
      { type: 'text-end', id: 'asked-1' },
    ])
  })
})
