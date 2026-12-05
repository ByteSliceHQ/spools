import { Effect, Layer } from 'effect'
import { Client, type ClientAuth, ClientError, conversationOf } from 'eve/client'
import { z } from 'zod'

import {
  Agents,
  type AgentsAdapter,
  type AssistantChat,
  CHATS_LISTED,
  type Run,
} from '../../../server/runtime/agents'
import * as config from '../../../server/runtime/config'
import { AgentsError, messageOf, type Timeout } from '../../../server/runtime/errors'
import { policies, withPolicy } from '../../../server/runtime/policies'
import { currentSession } from '../../../server/runtime/session'
import { Store } from '../../../server/store/store'
import {
  createdAt,
  defineTable,
  id,
  optional,
  text,
  timestamp,
  updatedAt,
} from '../../../server/store/table'
import { DONE, messagesOf, sse, translator, workflowMessage } from './translate'

/**
 * eve (https://eve.dev): Vercel's open source agent framework. The agent is an
 * app of your own, deployed on Vercel or run anywhere with `eve start`, and
 * this adapter talks to it over its HTTP API. The only code that uses eve's
 * client.
 *
 *   EVE_URL    where the agent is served, e.g. https://agent.example.com
 *   EVE_TOKEN  optional: a bearer token the agent's route accepts
 *
 * A workflow (`"run": "workflow:new_contact"`) starts a session with the
 * workflow's name and input as its first message; the agent's instructions, or
 * a skill of that name, say what to do with it. The assistant's chat is a
 * session too.
 *
 * eve keeps a session's messages and has no list of whose each is, so this
 * adapter keeps that itself, in `eve_chats`: a person sees, opens and deletes
 * only the chats that are theirs. See docs/eve.md.
 */

export type EveOptions = {
  /**
   * How the Spool proves itself to the agent, when a bearer token in EVE_TOKEN
   * is not it: Vercel OIDC, or a name and password.
   */
  auth?: ClientAuth
}

export const EveChat = defineTable({
  model: 'EveChat',
  name: 'eve_chats',
  doc: 'A chat with the assistant on eve (src/adapters/agents/eve): whose it is. eve keeps the messages.',
  columns: {
    id: id(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    userId: text(),
    sessionId: text({ doc: "The eve session's id." }),
    title: optional(text()),
    lastMessageAt: timestamp({
      doc: 'When the chat was made or last written to: what the list is ordered by.',
    }),
  },
  unique: [['sessionId']],
  indexes: [['userId', 'lastMessageAt']],
})

const SETUP =
  'The assistant is not connected. Set EVE_URL to where your eve agent is served, and EVE_TOKEN if its route asks for a token.'

const call = <A>(name: string, work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) => new AgentsError({ message: messageOf(cause) }),
  }).pipe(Effect.withSpan(name))

const timedOut = (timeout: Timeout) => Effect.fail(new AgentsError({ message: timeout.message }))

/** What the browser's `useChat` posts: the chat's id and its messages, of which the last is the new one. */
const sent = z.object({
  id: z.string().min(1).max(200),
  trigger: z.string().optional(),
  messages: z
    .array(
      z.object({
        role: z.string(),
        parts: z.array(z.object({ type: z.string(), text: z.string().optional() })),
      }),
    )
    .min(1),
})

const refusal = (status: number, error: string) => Response.json({ error }, { status })

/** The text of the message being sent, or null when the last message isn't a person's or has none. */
const textOf = (messages: z.infer<typeof sent>['messages']) => {
  const last = messages.at(-1)

  if (last?.role !== 'user') {
    return null
  }

  const said = last.parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('\n')
    .trim()

  return said === '' ? null : said
}

/** A session eve doesn't have yet, or any longer: nothing to show, which is not a failure. */
const missing = (cause: unknown) => cause instanceof ClientError && cause.status === 404

const layer = (options: EveOptions) =>
  Layer.effect(
    Agents,
    Effect.gen(function* () {
      const store = yield* Store

      const configured = Effect.map(config.variable('EVE_URL'), (url) => !!url)

      /** A client for the agent, or null when there is no agent to talk to. */
      const connected = Effect.gen(function* () {
        const baseUrl = yield* config.variable('EVE_URL')

        if (!baseUrl) {
          return null
        }

        const token = yield* config.variable('EVE_TOKEN')
        const auth = options.auth ?? (token ? { bearer: token } : undefined)
        return new Client(auth ? { baseUrl, auth } : { baseUrl })
      })

      const executeWorkflow = Effect.fn('Eve.executeWorkflow')(function* (
        name: string,
        input: Parameters<typeof Agents.Service.executeWorkflow>[1],
      ) {
        const client = yield* connected

        if (!client) {
          const reason = 'eve is not configured (EVE_URL)'
          yield* Effect.logWarning(`[eve] skipped workflow "${name}": ${reason}`)
          return { skipped: true, reason } satisfies Run
        }

        const { session } = yield* call('Eve.startSession', () =>
          client.sessions.create({ message: workflowMessage(name, input) }),
        ).pipe(
          withPolicy({ ...policies.agentsRun, service: 'eve' }),
          Effect.catchTag('Timeout', timedOut),
        )

        return { skipped: false, executionId: session.id } satisfies Run
      })

      const chat = Effect.gen(function* () {
        const client = yield* connected
        const who = yield* currentSession

        if (!client || !who) {
          return null
        }

        // The chat's methods are promises, called after this Effect has ended: they run with what
        // this request's fiber had, so the store sees the same request it would have here.
        const run = Effect.runPromiseWith(yield* Effect.context())
        const userId = who.userId

        const mine = (sessionId: string) =>
          run(store.first(EveChat, { where: { userId, sessionId }, select: ['id'] }))

        const own: AssistantChat = {
          regenerate: false,
          // Each chat is one person's: the table says whose.
          shared: false,

          async listSessions(listed) {
            const rows = await run(
              store.find(EveChat, {
                where: { userId },
                select: ['sessionId', 'title', 'lastMessageAt'],
                order: [{ by: 'lastMessageAt', dir: 'desc' }],
                limit: listed?.limit ?? CHATS_LISTED,
              }),
            )

            return rows.map((row) => ({
              sessionId: row.sessionId,
              title: row.title,
              updatedAt: row.lastMessageAt,
            }))
          },

          async createSession(made) {
            const { session } = await client.sessions.create()

            await run(
              store.insert(EveChat, {
                userId,
                sessionId: session.id,
                title: made?.title ?? null,
                lastMessageAt: new Date(),
              }),
            )

            return { sessionId: session.id }
          },

          async getMessages(sessionId) {
            if (!(await mine(sessionId))) {
              return { messages: [] }
            }

            try {
              const snapshot = await client.sessions.attach(sessionId).snapshot()
              return { messages: messagesOf(conversationOf(snapshot.events).messages) }
            } catch (cause) {
              if (missing(cause)) {
                return { messages: [] }
              }

              throw cause
            }
          },

          async forwardSend(request, { author }) {
            const body = sent.safeParse(await request.json().catch(() => null))

            if (!body.success) {
              return refusal(400, 'Not a chat message')
            }

            if (body.data.trigger === 'regenerate-message') {
              return refusal(400, 'A reply from this assistant cannot be asked for again')
            }

            const said = textOf(body.data.messages)

            if (said === null) {
              return refusal(400, 'The message has no text')
            }

            const row = await mine(body.data.id)

            if (!row) {
              return refusal(404, 'That chat is not in your list')
            }

            const delivery = await client.sessions.attach(body.data.id).send(said, {
              // Seen by the model for this turn only, and not kept in the session.
              clientContext: `This message is from ${author.displayName}.`,
            })

            await run(
              store.update(EveChat, { where: { id: row.id } }, { lastMessageAt: new Date() }),
            )

            const gone = new AbortController()
            const turn = translator()
            const encoder = new TextEncoder()

            const stream = new ReadableStream<Uint8Array>({
              async start(controller) {
                const put = (line: string) => controller.enqueue(encoder.encode(line))

                for (const chunk of turn.begin()) {
                  put(sse(chunk))
                }

                try {
                  for await (const event of delivery.stream({ signal: gone.signal })) {
                    for (const chunk of turn.push(event)) {
                      put(sse(chunk))
                    }
                  }
                } catch (cause) {
                  // The browser left: there is nobody to tell.
                  if (gone.signal.aborted) {
                    return
                  }

                  put(sse({ type: 'error', errorText: messageOf(cause) }))
                }

                for (const chunk of turn.end()) {
                  put(sse(chunk))
                }

                put(DONE)
                controller.close()
              },
              // Stops the reading only. The agent goes on with the turn, and the reply is there on the next load.
              cancel() {
                gone.abort()
              },
            })

            return new Response(stream, {
              headers: {
                'content-type': 'text/event-stream',
                'cache-control': 'no-cache',
                'x-vercel-ai-ui-message-stream': 'v1',
              },
            })
          },

          // A reply still being written when the page is opened again is not rejoined: it is in the
          // chat's messages once it is done.
          forwardResumeStream: () => Promise.resolve(new Response(null, { status: 204 })),

          async deleteSession(sessionId) {
            if (!(await mine(sessionId))) {
              return false
            }

            // eve retires a session and keeps what was said in it; a session already ended is not a failure.
            await client.sessions
              .attach(sessionId)
              .end({ reason: 'Deleted by its owner' })
              .catch(() => null)

            return (await run(store.remove(EveChat, { where: { userId, sessionId } }))) > 0
          },
        }

        return own
      })

      return Agents.of({ configured, executeWorkflow, chat })
    }),
  )

export const eve = (options: EveOptions = {}): AgentsAdapter => ({
  id: 'eve',
  label: 'eve',
  layer: layer(options),
  setup: SETUP,
  tables: [EveChat],
  features: [{ name: 'eve workflows + assistant', vars: ['EVE_URL'] }],
})
