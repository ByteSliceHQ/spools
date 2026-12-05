import { Effect } from 'effect'
import { z } from 'zod'

import { columnOf, convertedValues } from '../core/conversions'
import type { RunContext, RunResult } from '../core/extensions'
import { addActivity, getRecord, valueText } from './records'
import { Invalid } from './runtime/errors'
import * as service from './service'
import { spoolConfig, getObject } from './spool'

/**
 * `"run": "convert:<key>"`: makes the record a conversion describes
 * (`conversions` in spool.config.json, src/core/conversions.ts) from the one the
 * action or automation ran for. The new record is made as any other is, by
 * whoever ran it: role access, record scopes, required fields, hooks and
 * automations all apply to it.
 */
/** A relation's value when it holds a record. */
const recordId = z.string().min(1)

export const convert = Effect.fn('conversions.convert')(function* (name: string, ctx: RunContext) {
  const conversions = spoolConfig().conversions
  const conversion = Object.hasOwn(conversions, name) ? conversions[name] : undefined

  if (!conversion) {
    return yield* new Invalid({ message: `Unknown conversion "${name}"` })
  }

  if (conversion.from !== ctx.objectKey) {
    return yield* new Invalid({
      message: `Conversion "${name}" is of ${conversion.from}, not ${ctx.objectKey}`,
    })
  }

  const from = getObject(conversion.from)
  const to = getObject(conversion.to)
  const made = to.label.toLowerCase()
  // As it is now, not as it was when the button was drawn: two presses make one record.
  const source = (yield* getRecord(conversion.from, ctx.record.id)) ?? ctx.record
  const link = conversion.link === undefined ? null : columnOf(from.fields, conversion.link)

  const linked = link === null ? null : (recordId.safeParse(source[link]).data ?? null)

  if (linked !== null) {
    return {
      message: `This ${from.label.toLowerCase()} already has a ${made}`,
      open: `/${conversion.to}/${linked}`,
    } satisfies RunResult
  }

  const values = convertedValues(spoolConfig().objects, conversion, source, {
    today: new Date().toISOString().slice(0, 10),
    me: ctx.actor?.id ?? null,
  })

  const record = yield* service.createRecord(conversion.to, values, ctx.actor)
  const after = { ...conversion.set, ...(link === null ? null : { [link]: record.id }) }

  if (Object.keys(after).length > 0) {
    yield* service.updateRecord(conversion.from, source.id, after, ctx.actor)
  }

  const title = valueText(record[to.titleField] ?? '').trim()
  const called = title === '' ? `a ${made}` : `the ${made} "${title}"`

  yield* addActivity({
    objectKey: conversion.from,
    recordId: source.id,
    kind: 'system',
    summary: `made ${called} from this ${from.label.toLowerCase()}`,
    actor: ctx.actor?.name ?? ctx.actor?.email ?? 'System',
    actorId: ctx.actor?.id ?? null,
  })

  return {
    message: title === '' ? `Made a ${made}` : `Made the ${made} "${title}"`,
    open: `/${conversion.to}/${record.id}`,
  } satisfies RunResult
})
