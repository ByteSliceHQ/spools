import { Cause, Effect } from 'effect'

import type { RunContext, RunResult, RunTargetHandler } from '../core/extensions'
import { automationRuns } from '../core/sequences'
import { enroll } from './campaigns'
import { convert } from './conversions'
import { mustEdit, unrestricted } from './object-access'
import { addActivity, type SpoolRecord, valueText } from './records'
import { Agents } from './runtime/agents'
import { runServer } from './runtime/app'
import { fromHook, Invalid } from './runtime/errors'
import { grantFor, mustWrite } from './scopes'
import { spoolConfig, spool } from './spool'

export type { RunContext, RunResult } from '../core/extensions'

/** A deployed workflow of the agent engine, by name. Input: { objectKey, record, actor, trigger }. */
const startWorkflow = Effect.fn('actions.startWorkflow')(function* (name: string, ctx: RunContext) {
  const agents = yield* Agents

  // In a Spool with record scopes the workflow is handed a grant to send back with each call it
  // makes to the tool API (`x-spools-grant`). Without it those calls reach no scoped record. It
  // is made for this record and for whoever this work is for, and lasts as long as the config
  // says (`scopes.grantMinutes`): a workflow that waits on a person needs that set longer.
  const grant = yield* grantFor(ctx.objectKey, ctx.record, { trigger: ctx.trigger })

  const event = {
    objectKey: ctx.objectKey,
    record: ctx.record,
    actor: ctx.actor,
    trigger: ctx.trigger,
  }

  const res = yield* agents.executeWorkflow(name, grant === null ? event : { ...event, grant })

  const message = res.skipped
    ? `Workflow "${name}" skipped (${res.reason})`
    : `Started workflow "${name}"`

  const runUrl = res.skipped ? undefined : res.url

  yield* addActivity({
    objectKey: ctx.objectKey,
    recordId: ctx.record.id,
    kind: 'workflow',
    summary: res.skipped ? `skipped workflow ${name} (${res.reason})` : `started workflow ${name}`,
    body: runUrl,
    // The engine's own name, as the Spool's adapter gives it.
    actor: spool().agents?.label ?? 'The agent engine',
  })

  if (res.skipped) {
    return { message } satisfies RunResult
  }

  const result: RunResult = { message }

  if (res.runId) {
    result.runId = res.runId
  }

  if (runUrl) {
    result.url = runUrl
  }

  return result
})

/**
 * Run targets: what a config `"run": "<kind>:<name>"` does. Built-in kinds are
 * below; extensions add more through `runTargets` in src/app/extensions.ts.
 * Each handler is a promise (the shape an app writes); the built-in ones run
 * their Effect versions on the server's runtime.
 */
const builtIn = {
  /** A workflow of the Spool's agent engine, whichever that is. */
  workflow: { run: (name, ctx) => runServer(startWorkflow(name, ctx)) },
  /** The same, as a Spool on Swirls writes it. */
  swirls: { run: (name, ctx) => runServer(startWorkflow(name, ctx)) },

  /** Enroll the record in a campaign from `campaigns` in the config. */
  campaign: {
    validate: (name) =>
      Object.hasOwn(spoolConfig().campaigns, name) ? null : `unknown campaign "${name}"`,
    run: (name, ctx) => runServer(enroll(name, ctx.objectKey, ctx.record, ctx.actor)),
  },

  /** Make another record from this one, as `conversions` in the config says. */
  convert: {
    validate: (name) =>
      Object.hasOwn(spoolConfig().conversions, name) ? null : `unknown conversion "${name}"`,
    run: (name, ctx) => runServer(convert(name, ctx)),
  },

  /** A handler from `handlers` in src/app/extensions.ts. */
  local: {
    validate: (name) =>
      Object.hasOwn(spool().extensions.handlers ?? {}, name)
        ? null
        : `no handler "${name}" in src/app/extensions.ts`,
    run: (name, ctx) => {
      const handlers = spool().extensions.handlers ?? {}
      const handler = Object.hasOwn(handlers, name) ? handlers[name] : undefined

      if (!handler) {
        return Promise.reject(
          new Invalid({ message: `No handler "${name}" in src/app/extensions.ts` }),
        )
      }

      return handler(ctx)
    },
  },
} satisfies Record<string, RunTargetHandler>

/** The built-in kinds, then the app's own: an app's kind of the same name replaces the built-in one. */
const registry = () =>
  Object.fromEntries<RunTargetHandler>([
    ...Object.entries(builtIn),
    ...Object.entries(spool().extensions.runTargets ?? {}),
  ])

/** The handler for a `"<kind>:<name>"` target, or what is wrong with it. */
function resolve(
  target: string,
): { handler: RunTargetHandler; name: string } | { problem: string } {
  const sep = target.indexOf(':')
  const kind = target.slice(0, sep)
  const kinds = registry()
  const handler = Object.hasOwn(kinds, kind) ? kinds[kind] : undefined

  if (!handler) {
    return {
      problem: `Unknown run target kind "${kind}" in "${target}". Known kinds: ${Object.keys(kinds).join(', ')}`,
    }
  }

  return { handler, name: target.slice(sep + 1) }
}

/**
 * Run a target, for whoever may change the record it is run for (`mustWrite`): an action
 * someone pressed, an automation their change set off, the app's own call. Its handler's
 * failure is an `ExtensionError` with the handler's own words.
 */
export const runTarget = Effect.fn('actions.runTarget')(function* (
  target: string,
  ctx: RunContext,
) {
  const found = resolve(target)

  if ('problem' in found) {
    return yield* new Invalid({ message: found.problem })
  }

  // A target changes things: it starts a workflow, sends email, runs the app's own code. So it
  // runs only for someone who may change the record, and is refused before anything is started,
  // not when the first write comes back refused with the work already under way. By role access
  // too: someone who may only read these records starts nothing for one (automations run
  // `unrestricted`, after a change that was let through).
  yield* mustEdit(ctx.objectKey)
  yield* mustWrite(ctx.objectKey, ctx.record)

  const { handler, name } = found
  return yield* fromHook(`run target ${target}`, () => handler.run(name, ctx))
})

/**
 * Check that every `run` in the config resolves to a known kind and name.
 * Returns human-readable problems; empty means valid. Run by gen and at start-up.
 */
export function validateRunTargets(): string[] {
  const problems: string[] = []

  const check = (where: string, target: string) => {
    const found = resolve(target)
    const problem = 'problem' in found ? found.problem : found.handler.validate?.(found.name)

    if (problem) {
      problems.push(`${where}: ${problem}`)
    }
  }

  for (const [objectKey, obj] of Object.entries(spoolConfig().objects)) {
    for (const action of obj.actions) {
      check(`objects.${objectKey}.actions.${action.id}`, action.run)
    }
  }

  for (const [i, automation] of spoolConfig().automations.entries()) {
    check(`automations[${i}]`, automation.run)
  }

  return problems
}

/** A record's fields as text, to compare with the values an automation's `when` names. */
const asText = (record: SpoolRecord) =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]) => [
      key,
      // An empty field is no text: `valueText` would write it as "null".
      value === null || value === undefined ? '' : valueText(value),
    ]),
  )

/**
 * Fire automations for a record event. `previous` is the record before an
 * update: an automation with a `when` runs only when the record comes to hold
 * what it asks. Failures are logged, never passed to the caller.
 */
export const fireAutomations = Effect.fn('actions.fireAutomations')(
  function* (
    event: 'created' | 'updated' | 'deleted',
    ctx: Omit<RunContext, 'trigger'>,
    previous?: SpoolRecord,
  ) {
    const on = `${ctx.objectKey}.${event}`
    const now = asText(ctx.record)
    const before = event === 'updated' && previous ? asText(previous) : undefined

    const matches = spoolConfig().automations.filter(
      (a) => a.on === on && automationRuns(a.when, now, before),
    )

    yield* Effect.forEach(
      matches,
      (a) =>
        runTarget(a.run, { ...ctx, trigger: on }).pipe(
          // Being interrupted is not a failure to log: it goes on to the caller.
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logError(`[automation] ${on} -> ${a.run} failed`, Cause.pretty(cause)),
          ),
        ),
      { concurrency: 'unbounded', discard: true },
    )
  },
  // Automations are the config's own work, done after a change was let through: what they
  // read is not narrowed by the role of whoever made the change (object-access.ts).
  unrestricted,
)
