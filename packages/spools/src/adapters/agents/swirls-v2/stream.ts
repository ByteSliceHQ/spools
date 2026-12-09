import { Predicate } from 'effect'
import { z } from 'zod'

import { type Json, parseJson } from '../../../server/runtime/json'

/**
 * Pure translation between Swirls v2 chat streams/messages and the AI SDK's
 * UI message stream v1 (`x-vercel-ai-ui-message-stream: v1`), with no network
 * in it. Handles both native Swirls v2 SSE events and pre-encoded AI SDK v1
 * chunks, plus message snapshots for the non-SSE JSON polling fallback.
 */

export type Chunk =
  | { type: 'start' }
  | { type: 'start-step' }
  | { type: 'text-start' | 'text-end' | 'reasoning-start' | 'reasoning-end'; id: string }
  | { type: 'text-delta' | 'reasoning-delta'; id: string; delta: string }
  | {
      type: 'tool-input-available'
      toolCallId: string
      toolName: string
      input: Json
      dynamic: true
    }
  | { type: 'tool-output-available'; toolCallId: string; output: Json; dynamic: true }
  | { type: 'tool-output-error'; toolCallId: string; errorText: string; dynamic: true }
  | { type: 'error'; errorText: string }
  | { type: 'finish-step' }
  | { type: 'finish' }

export type UiPart =
  | { type: 'text' | 'reasoning'; text: string; state: 'done' }
  | {
      type: 'dynamic-tool'
      toolName: string
      toolCallId: string
      state: 'input-available'
      input: Json
    }
  | {
      type: 'dynamic-tool'
      toolName: string
      toolCallId: string
      state: 'output-available'
      input: Json
      output: Json
    }
  | {
      type: 'dynamic-tool'
      toolName: string
      toolCallId: string
      state: 'output-error'
      input: Json
      errorText: string
    }

export type UiMessage = {
  id: string
  role: 'user' | 'assistant'
  parts: UiPart[]
}

export type SseFrame = {
  event: string | null
  data: string
}

/** A chunk as one server-sent event line. */
export const sse = (chunk: Chunk): string => `data: ${JSON.stringify(chunk)}\n\n`

/** Terminates an AI SDK v1 UI message stream. */
export const DONE = 'data: [DONE]\n\n'

export const SSE_HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache',
  'x-vercel-ai-ui-message-stream': 'v1',
} as const

const extractSseFrame = (block: string): SseFrame | null => {
  let event: string | null = null
  const dataLines: string[] = []

  for (const rawLine of block.split(/\r?\n/)) {
    if (rawLine === '' || rawLine.startsWith(':')) {
      continue
    }

    const sep = rawLine.indexOf(':')
    const field = sep === -1 ? rawLine : rawLine.slice(0, sep)
    const value = sep === -1 ? '' : rawLine.slice(sep + 1).replace(/^ /, '')

    if (field === 'event') {
      event = value
    } else if (field === 'data') {
      dataLines.push(value)
    }
  }

  if (dataLines.length === 0) {
    return null
  }

  return { event, data: dataLines.join('\n') }
}

/**
 * Incrementally parses Server-Sent Event frames across arbitrary UTF-8 chunk
 * boundaries (`\n\n` or `\r\n\r\n`).
 */
export function createSseParser() {
  let buffer = ''

  return {
    push(chunk: string): SseFrame[] {
      buffer += chunk
      const frames: SseFrame[] = []
      const parts = buffer.split(/\r?\n\r?\n/)
      buffer = parts.pop() ?? ''

      for (const part of parts) {
        const frame = extractSseFrame(part)

        if (frame) {
          frames.push(frame)
        }
      }

      return frames
    },
    flush(): SseFrame[] {
      if (buffer.trim() === '') {
        buffer = ''
        return []
      }

      const frame = extractSseFrame(buffer)
      buffer = ''
      return frame ? [frame] : []
    },
  }
}

export const jsonValue: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ]),
)

const AI_SDK_CHUNK_TYPES = new Set([
  'start',
  'start-step',
  'text-start',
  'text-delta',
  'text-end',
  'reasoning-start',
  'reasoning-delta',
  'reasoning-end',
  'tool-input-available',
  'tool-output-available',
  'tool-output-error',
  'error',
  'finish-step',
  'finish',
])

const eventPayloadSchema = z
  .object({
    type: z.string().optional(),
    id: z.string().optional(),
    partId: z.string().optional(),
    delta: z.string().optional(),
    text: z.string().optional(),
    content: z.string().optional(),
    toolCallId: z.string().optional(),
    callId: z.string().optional(),
    toolName: z.string().optional(),
    name: z.string().optional(),
    input: jsonValue.optional(),
    args: jsonValue.optional(),
    output: jsonValue.optional(),
    result: jsonValue.optional(),
    errorText: z.string().optional(),
    error: z.union([z.string(), z.object({ message: z.string().optional() })]).optional(),
    message: z.string().optional(),
    dynamic: z.boolean().optional(),
  })
  .loose()

type EventPayload = z.infer<typeof eventPayloadSchema>

const errorTextOf = (payload: EventPayload): string => {
  if (payload.errorText) {
    return payload.errorText
  }

  if (Predicate.isString(payload.error)) {
    return payload.error
  }

  if (payload.error?.message) {
    return payload.error.message
  }

  return payload.message ?? 'The assistant could not finish its reply'
}

export type TranslatedFrame = {
  readonly chunks: Chunk[]
  readonly done: boolean
}

/**
 * Translates Swirls v2 SSE frames into AI SDK UI message stream v1 chunks.
 * If the upstream already emits AI SDK v1 chunks, they pass through cleanly.
 */
export function createStreamTranslator() {
  let started = false
  let finished = false
  let passthrough = false
  const openParts = new Map<string, 'text' | 'reasoning'>()

  const ensureStarted = (): Chunk[] => {
    if (started) {
      return []
    }

    started = true
    return [{ type: 'start' }, { type: 'start-step' }]
  }

  const openAndDelta = (partId: string, kind: 'text' | 'reasoning', delta: string): Chunk[] => {
    if (delta === '') {
      return []
    }

    const out = ensureStarted()

    if (!openParts.has(partId)) {
      openParts.set(partId, kind)
      out.push({ type: `${kind}-start`, id: partId })
    }

    out.push({ type: `${kind}-delta`, id: partId, delta })
    return out
  }

  const closePart = (partId: string): Chunk[] => {
    const kind = openParts.get(partId)

    if (!kind) {
      return []
    }

    openParts.delete(partId)
    return [{ type: `${kind}-end`, id: partId }]
  }

  const closeAll = (): Chunk[] => {
    const out: Chunk[] = []

    for (const [partId, kind] of openParts) {
      out.push({ type: `${kind}-end`, id: partId })
    }

    openParts.clear()
    return out
  }

  const parsePassThrough = (payload: EventPayload): Chunk | null => {
    const type = payload.type

    if (!type || !AI_SDK_CHUNK_TYPES.has(type)) {
      return null
    }

    if (type === 'start' || type === 'start-step' || type === 'finish-step' || type === 'finish') {
      if (type === 'start') {
        started = true
      }

      if (type === 'finish') {
        finished = true
      }

      return { type }
    }

    if (
      (type === 'text-start' ||
        type === 'text-end' ||
        type === 'reasoning-start' ||
        type === 'reasoning-end') &&
      payload.id
    ) {
      return { type, id: payload.id }
    }

    if (
      (type === 'text-delta' || type === 'reasoning-delta') &&
      payload.id &&
      payload.delta !== undefined
    ) {
      return { type, id: payload.id, delta: payload.delta }
    }

    if (type === 'tool-input-available' && payload.toolCallId && payload.toolName) {
      return {
        type,
        toolCallId: payload.toolCallId,
        toolName: payload.toolName,
        input: payload.input ?? {},
        dynamic: true,
      }
    }

    if (type === 'tool-output-available' && payload.toolCallId) {
      return {
        type,
        toolCallId: payload.toolCallId,
        output: payload.output ?? null,
        dynamic: true,
      }
    }

    if (type === 'tool-output-error' && payload.toolCallId) {
      return {
        type,
        toolCallId: payload.toolCallId,
        errorText: errorTextOf(payload),
        dynamic: true,
      }
    }

    if (type === 'error') {
      return { type, errorText: errorTextOf(payload) }
    }

    return null
  }

  return {
    push(frame: SseFrame): TranslatedFrame {
      const trimmed = frame.data.trim()

      if (trimmed === '' || trimmed === '[DONE]') {
        return { chunks: [], done: trimmed === '[DONE]' }
      }

      const raw = parseJson(trimmed)
      const parsed = eventPayloadSchema.safeParse(raw)

      if (!parsed.success) {
        return { chunks: [], done: false }
      }

      const payload = parsed.data

      // Direct AI SDK v1 chunk passthrough
      const direct = parsePassThrough(payload)

      if (direct) {
        passthrough = true
        return { chunks: [direct], done: false }
      }

      const kind = payload.type ?? frame.event ?? ''
      const partId = payload.partId ?? payload.id ?? 'text-0'

      if (
        kind === 'text.delta' ||
        kind === 'content.delta' ||
        kind === 'delta' ||
        kind === 'token'
      ) {
        const delta = payload.delta ?? payload.text ?? payload.content ?? ''
        return { chunks: openAndDelta(partId, 'text', delta), done: false }
      }

      if (kind === 'reasoning.delta' || kind === 'thinking.delta') {
        const delta = payload.delta ?? payload.text ?? ''
        return { chunks: openAndDelta(partId, 'reasoning', delta), done: false }
      }

      if (kind === 'text.completed' || kind === 'content.completed') {
        const text = payload.text ?? payload.content ?? ''
        const out = openParts.has(partId) ? [] : openAndDelta(partId, 'text', text)
        return { chunks: [...out, ...closePart(partId)], done: false }
      }

      if (kind === 'reasoning.completed') {
        return { chunks: closePart(partId), done: false }
      }

      if (kind === 'tool.call' || kind === 'tool_call' || kind === 'call.requested') {
        const toolCallId = payload.toolCallId ?? payload.callId ?? 'tool-0'
        const toolName = payload.toolName ?? payload.name ?? 'tool'
        const out = [...ensureStarted(), ...closeAll()]

        out.push({
          type: 'tool-input-available',
          toolCallId,
          toolName,
          input: payload.input ?? payload.args ?? {},
          dynamic: true,
        })

        return { chunks: out, done: false }
      }

      if (kind === 'tool.result' || kind === 'tool_result' || kind === 'call.settled') {
        const toolCallId = payload.toolCallId ?? payload.callId ?? 'tool-0'
        const out = ensureStarted()

        if (payload.error || payload.errorText) {
          out.push({
            type: 'tool-output-error',
            toolCallId,
            errorText: errorTextOf(payload),
            dynamic: true,
          })
        } else {
          out.push({
            type: 'tool-output-available',
            toolCallId,
            output: payload.output ?? payload.result ?? null,
            dynamic: true,
          })
        }

        return { chunks: out, done: false }
      }

      if (kind === 'error' || kind === 'turn.failed' || kind === 'run.failed') {
        const out = [...ensureStarted(), ...closeAll()]
        out.push({ type: 'error', errorText: errorTextOf(payload) })
        return { chunks: out, done: false }
      }

      if (
        kind === 'done' ||
        kind === 'message.completed' ||
        kind === 'turn.completed' ||
        kind === 'run.completed'
      ) {
        const text = payload.text ?? payload.content ?? ''
        const out = !started && text !== '' ? openAndDelta(partId, 'text', text) : []
        return { chunks: out, done: true }
      }

      // Unrecognized event type that still carries plain text/delta
      if (payload.delta !== undefined) {
        return { chunks: openAndDelta(partId, 'text', payload.delta), done: false }
      }

      return { chunks: [], done: false }
    },

    end(): Chunk[] {
      if (finished) {
        return []
      }

      finished = true

      if (passthrough) {
        return [{ type: 'finish-step' }, { type: 'finish' }]
      }

      return [...ensureStarted(), ...closeAll(), { type: 'finish-step' }, { type: 'finish' }]
    },
  }
}

const rawPartSchema = z
  .object({
    type: z.string(),
    text: z.string().optional(),
    toolName: z.string().optional(),
    toolCallId: z.string().optional(),
    state: z.string().optional(),
    input: jsonValue.optional(),
    output: jsonValue.optional(),
    errorText: z.string().optional(),
  })
  .loose()

const rawMessageSchema = z
  .object({
    id: z.string(),
    role: z.string(),
    text: z.string().optional(),
    content: z.string().optional(),
    parts: z.array(rawPartSchema).optional(),
  })
  .loose()

/** Normalizes Swirls v2 conversation messages into AI SDK `UIMessage` objects. */
export function toUiMessages(raw: Json): UiMessage[] {
  const list = Array.isArray(raw) ? raw : []
  const out: UiMessage[] = []

  for (const item of list) {
    const parsed = rawMessageSchema.safeParse(item)

    if (!parsed.success) {
      continue
    }

    const msg = parsed.data

    const role: 'user' | 'assistant' =
      msg.role === 'user' || msg.role === 'person' ? 'user' : 'assistant'

    const parts: UiPart[] = []

    if (msg.parts && msg.parts.length > 0) {
      for (const part of msg.parts) {
        if ((part.type === 'text' || part.type === 'reasoning') && part.text) {
          parts.push({ type: part.type, text: part.text, state: 'done' })
        } else if (part.type === 'dynamic-tool' && part.toolName && part.toolCallId) {
          if (part.state === 'output-error') {
            parts.push({
              type: 'dynamic-tool',
              toolName: part.toolName,
              toolCallId: part.toolCallId,
              state: 'output-error',
              input: part.input ?? {},
              errorText: part.errorText ?? 'Tool failed',
            })
          } else if (part.state === 'output-available') {
            parts.push({
              type: 'dynamic-tool',
              toolName: part.toolName,
              toolCallId: part.toolCallId,
              state: 'output-available',
              input: part.input ?? {},
              output: part.output ?? null,
            })
          } else {
            parts.push({
              type: 'dynamic-tool',
              toolName: part.toolName,
              toolCallId: part.toolCallId,
              state: 'input-available',
              input: part.input ?? {},
            })
          }
        }
      }
    } else {
      const text = msg.text ?? msg.content ?? ''

      if (text !== '') {
        parts.push({ type: 'text', text, state: 'done' })
      }
    }

    if (parts.length > 0) {
      out.push({ id: msg.id, role, parts })
    }
  }

  return out
}

/** Builds a complete AI SDK v1 SSE response from a single completed assistant reply (JSON fallback). */
export function singleMessageSseResponse(text: string): Response {
  const encoder = new TextEncoder()
  const chunks: Chunk[] = [{ type: 'start' }, { type: 'start-step' }]

  if (text !== '') {
    chunks.push(
      { type: 'text-start', id: 'text-0' },
      { type: 'text-delta', id: 'text-0', delta: text },
      { type: 'text-end', id: 'text-0' },
    )
  }

  chunks.push({ type: 'finish-step' }, { type: 'finish' })

  const body = `${chunks.map(sse).join('')}${DONE}`
  return new Response(encoder.encode(body), { headers: SSE_HEADERS })
}
