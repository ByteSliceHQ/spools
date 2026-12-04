import { createServerFn } from '@tanstack/react-start'

import * as assistant from './operations/assistant'
import { crmHandler } from './runtime/boundary'

/**
 * The interface's way in to the assistant's chats. What each does is an
 * operation (src/server/operations/assistant.ts), shared with the HTTP API;
 * here it is only bound to TanStack Start.
 */

export const assistantStateFn = createServerFn({ method: 'GET' })
  .validator(assistant.state.input)
  .handler(crmHandler(assistant.state.name, assistant.state.run))

export const createAssistantSessionFn = createServerFn({ method: 'POST' })
  .validator(assistant.createSession.input)
  .handler(crmHandler(assistant.createSession.name, assistant.createSession.run))

export const deleteAssistantSessionFn = createServerFn({ method: 'POST' })
  .validator(assistant.deleteSession.input)
  .handler(crmHandler(assistant.deleteSession.name, assistant.deleteSession.run))
