import { Effect } from 'effect'
import { z } from 'zod'

import { TITLE_MAX } from '../../core/assistant'
import { assistantChat } from '../assistant-chat'
import { type AssistantChat, CHATS_LISTED } from '../runtime/agents'
import { AgentsError, Invalid, messageOf, NotConfigured } from '../runtime/errors'
import { policies, withPolicy } from '../runtime/policies'
import { spool } from '../spool'
import { staff } from './define'

/**
 * Sessions for the assistant. The agent engine keeps them
 * (runtime/agents.ts), so nothing here touches the database. Each is defined
 * once here (operations/define.ts) and reached by the HTTP API and the server's own code alike.
 */

/** What staff are told when there is no assistant: how to connect this Spool's engine, when its adapter says. */
const notConfigured = () =>
  new NotConfigured({
    feature: 'assistant',
    message:
      spool().agents?.setup ?? 'The assistant is not configured: this Spool has no agent engine',
  })

/** The assistant's chat for this person, or `NotConfigured`. */
const chatOrRefuse = assistantChat.pipe(Effect.filterOrFail((chat) => chat !== null, notConfigured))

/** A chat as the assistant's list shows it. */
type SessionSummary = { sessionId: string; title: string | null; updatedAt: string }

/** One call to the chat, with the engine's time limit. */
const ask = <A>(name: string, work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) => new AgentsError({ message: messageOf(cause) }),
  }).pipe(
    withPolicy(policies.agentsRun, () => false),
    Effect.catchTag('Timeout', (timeout) =>
      Effect.fail(new AgentsError({ message: timeout.message })),
    ),
    Effect.withSpan(`assistant.${name}`),
  )

export const state = staff('assistant.state', {
  kind: 'read',
  summary:
    "Whether the assistant is set up, the signed-in person's chats, and the messages of one chat when given its id.",
  input: z.object({ sessionId: z.string().max(200).optional() }),
  run: ({ data }) =>
    Effect.gen(function* () {
      const chat: AssistantChat | null = yield* assistantChat

      if (!chat) {
        const none: SessionSummary[] = []
        return {
          configured: false as const,
          canRegenerate: false,
          sessions: none,
          messagesJson: '[]',
        }
      }

      const { sessionId } = data

      const [sessions, history] = yield* Effect.all(
        [
          ask('listSessions', () => chat.listSessions({ limit: CHATS_LISTED })),
          sessionId
            ? ask('getMessages', () => chat.getMessages(sessionId))
            : Effect.succeed({ messages: [] }),
        ],
        { concurrency: 2 },
      )

      return {
        configured: true as const,
        canRegenerate: chat.regenerate,
        sessions: sessions.map((s) => ({
          sessionId: s.sessionId,
          title: s.title,
          updatedAt: s.updatedAt.toISOString(),
        })),
        // UIMessage carries `unknown` metadata, which Start cannot type-check as serializable.
        messagesJson: JSON.stringify(history.messages),
      }
    }),
})

export const createSession = staff('assistant.createSession', {
  kind: 'write',
  summary: 'Start a new chat with the assistant, titled if a title is given.',
  // A chat is titled from its first message (`titleFrom`); a longer title is one that was not made by the page.
  input: z.object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(TITLE_MAX + 1)
      .optional(),
  }),
  run: ({ data }) =>
    Effect.flatMap(chatOrRefuse, (chat) =>
      ask('createSession', () => chat.createSession({ title: data.title ?? null })),
    ),
})

export const deleteSession = staff('assistant.deleteSession', {
  kind: 'write',
  summary: "Delete one of the signed-in person's chats with the assistant.",
  input: z.object({ sessionId: z.string().min(1).max(200) }),
  run: ({ data }) =>
    Effect.gen(function* () {
      const chat = yield* chatOrRefuse
      // Only a chat this person is shown may be deleted by them: the id alone is not enough.
      const listed = yield* ask('listSessions', () => chat.listSessions({ limit: CHATS_LISTED }))

      if (!listed.some((s) => s.sessionId === data.sessionId)) {
        return yield* new Invalid({ message: 'That chat is not in your list' })
      }

      const deleted = yield* ask('deleteSession', () => chat.deleteSession(data.sessionId))
      return { deleted }
    }),
})
