import { Predicate } from 'effect'
import type { EveMessage, SessionStreamEvent } from 'eve/client'

import type { Agents } from '../../../server/runtime/agents'

/**
 * eve speaks its own events and messages; the port promises a front end the AI
 * SDK's (runtime/agents.ts). This is the whole translation, with no network in
 * it: a turn's events become the chunks `useChat` reads, and a session's
 * messages become `UIMessage`s.
 *
 * What a chat on a Spool can't do yet is answer the agent: an approval, a
 * question or a sign-in is shown as text, and the turn waits. An agent behind a
 * Spool should be set up to ask for none.
 */

/** The chunks of the AI SDK's UI message stream that this adapter writes. */
export type Chunk =
  | { type: 'start' }
  | { type: 'start-step' }
  | { type: 'text-start' | 'text-end' | 'reasoning-start' | 'reasoning-end'; id: string }
  | { type: 'text-delta' | 'reasoning-delta'; id: string; delta: string }
  | {
      type: 'tool-input-available'
      toolCallId: string
      toolName: string
      input: unknown
      dynamic: true
    }
  | { type: 'tool-output-available'; toolCallId: string; output: unknown; dynamic: true }
  | { type: 'tool-output-error'; toolCallId: string; errorText: string; dynamic: true }
  | { type: 'error'; errorText: string }
  | { type: 'finish-step' }
  | { type: 'finish' }

type Written = 'text' | 'reasoning'

const written = (kind: string | undefined): Written | null => {
  if (kind === undefined || kind === 'text') {
    return 'text'
  }

  return kind === 'reasoning' ? 'reasoning' : null
}

/** What a chat shows when the agent asks for something only a person can give. */
export const waiting = (prompt: string) =>
  `The assistant is waiting for an answer this chat can't give yet: ${prompt}`

/**
 * One turn's events as chunks. `push` is given each event as it comes and
 * `end` closes whatever is still open, so the stream a browser reads is whole
 * even when the turn is cut short.
 */
export const translator = () => {
  const open = new Map<string, Written>()
  const closed = new Set<string>()
  const calls = new Set<string>()
  let asked = 0

  const close = (id: string, kind: Written): Chunk => {
    open.delete(id)
    closed.add(id)
    return { type: `${kind}-end`, id }
  }

  const write = (id: string, kind: Written, delta: string): Chunk[] => {
    const chunks: Chunk[] = []

    if (!open.has(id)) {
      open.set(id, kind)
      chunks.push({ type: `${kind}-start`, id })
    }

    chunks.push({ type: `${kind}-delta`, id, delta })
    return chunks
  }

  return {
    begin: (): Chunk[] => [{ type: 'start' }, { type: 'start-step' }],

    push(event: SessionStreamEvent): Chunk[] {
      if (event.type === 'content.delta') {
        const kind = written(event.data.kind)
        const id = event.data.partId
        return kind && !closed.has(id) ? write(id, kind, event.data.delta) : []
      }

      if (event.type === 'content.completed') {
        const kind = written(event.data.kind)
        const id = event.data.partId

        if (!kind || closed.has(id)) {
          return []
        }

        const { value } = event.data
        // A part that came whole, with no deltas before it.
        const whole = !open.has(id) && Predicate.isString(value) && value !== ''
        return whole ? [...write(id, kind, value), close(id, kind)] : [close(id, kind)]
      }

      if (event.type === 'call.requested') {
        const { callId, capability, input } = event.data

        if (capability.hidden) {
          return []
        }

        calls.add(callId)
        return [
          {
            type: 'tool-input-available',
            toolCallId: callId,
            toolName: capability.name,
            input: input ?? {},
            dynamic: true,
          },
        ]
      }

      if (event.type === 'call.settled') {
        const { callId, outcome, output, error, reason } = event.data

        if (!calls.delete(callId)) {
          return []
        }

        return outcome === 'completed'
          ? [
              {
                type: 'tool-output-available',
                toolCallId: callId,
                output: output ?? null,
                dynamic: true,
              },
            ]
          : [
              {
                type: 'tool-output-error',
                toolCallId: callId,
                errorText: error?.message ?? reason ?? `The call was ${outcome}`,
                dynamic: true,
              },
            ]
      }

      if (event.type === 'interaction.opened') {
        asked += 1
        const id = `asked-${asked}`
        return [...write(id, 'text', waiting(event.data.request.prompt)), close(id, 'text')]
      }

      if (event.type === 'turn.settled' && event.data.outcome === 'failed') {
        return [
          {
            type: 'error',
            errorText: event.data.error?.message ?? 'The assistant could not finish its reply',
          },
        ]
      }

      return []
    },

    end(): Chunk[] {
      const chunks = [...open].map(([id, kind]) => close(id, kind))
      return [...chunks, { type: 'finish-step' }, { type: 'finish' }]
    },
  }
}

/** A part of a `UIMessage`, as far as this adapter makes them. */
export type Part =
  | { type: 'text' | 'reasoning'; text: string; state: 'done' }
  | { type: 'file'; mediaType: string; url: string; filename?: string }
  | {
      type: 'dynamic-tool'
      toolName: string
      toolCallId: string
      state: 'input-available'
      input: unknown
    }
  | {
      type: 'dynamic-tool'
      toolName: string
      toolCallId: string
      state: 'output-available'
      input: unknown
      output: unknown
    }
  | {
      type: 'dynamic-tool'
      toolName: string
      toolCallId: string
      state: 'output-error'
      input: unknown
      errorText: string
    }

export type Message = { id: string; role: 'user' | 'assistant'; parts: Part[] }

const partOf = (part: EveMessage['parts'][number]): Part | null => {
  if (part.type === 'text' || part.type === 'reasoning') {
    return part.text === '' ? null : { type: part.type, text: part.text, state: 'done' }
  }

  if (part.type === 'file') {
    if (!part.url) {
      return null
    }

    const file: Part = { type: 'file', mediaType: part.mediaType, url: part.url }
    return part.filename ? { ...file, filename: part.filename } : file
  }

  if (part.type === 'interaction') {
    return { type: 'text', text: waiting(part.request.prompt), state: 'done' }
  }

  // A call still being written has no input to show yet.
  if (part.hidden || part.state === 'streaming') {
    return null
  }

  const call = { type: 'dynamic-tool' as const, toolName: part.name, toolCallId: part.callId }
  const input = part.input ?? {}

  if (part.state === 'completed') {
    return { ...call, state: 'output-available', input, output: part.output ?? null }
  }

  if (part.state === 'failed' || part.state === 'rejected' || part.state === 'cancelled') {
    return {
      ...call,
      state: 'output-error',
      input,
      errorText: part.error?.message ?? `The call was ${part.state}`,
    }
  }

  return { ...call, state: 'input-available', input }
}

/** A session's messages as the AI SDK's. An assistant message with nothing to show is left out. */
export const messagesOf = (messages: readonly EveMessage[]): Message[] =>
  messages
    .map((message) => ({
      id: message.id,
      role: message.role,
      parts: message.parts.map(partOf).filter((part) => part !== null),
    }))
    .filter((message) => message.parts.length > 0)

/** A chunk as one server-sent event. */
export const sse = (chunk: Chunk) => `data: ${JSON.stringify(chunk)}\n\n`

/** What ends the stream. */
export const DONE = 'data: [DONE]\n\n'

/** A workflow started by name: what the agent is told. Its instructions or a skill of that name say what to do. */
export const workflowMessage = (
  name: string,
  input: Parameters<typeof Agents.Service.executeWorkflow>[1],
) => `Run the workflow "${name}" with this input.\n\n${JSON.stringify(input, null, 2)}`
