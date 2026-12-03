import { z } from 'zod'

import type { PublicCrmConfig } from '../config'
import { type RecordData, relatedSchema } from './fields'

const address = z.string().min(1)

/**
 * Where "Compose email" on a record writes to: its first email field with an
 * address in it. A record with no address of its own (a deal) writes to the
 * first related record that has one (its client), as `<relation>.<field>`.
 */
export function emailTarget(
  config: PublicCrmConfig,
  objectKey: string,
  record: RecordData,
): { field: string; to: string } | undefined {
  const fields = config.objects[objectKey]?.fields ?? {}

  const own = Object.keys(fields).flatMap((key) => {
    const held = fields[key]?.type === 'email' ? address.safeParse(record[key]) : null
    return held?.success ? [{ field: key, to: held.data }] : []
  })

  return (
    own.at(0) ??
    Object.entries(fields)
      .flatMap(([key, field]) => {
        const other = field.type === 'relation' ? config.objects[field.to] : undefined
        const related = relatedSchema.safeParse(record[key]).data

        return Object.keys(other?.fields ?? {}).flatMap((name) => {
          const held =
            other?.fields[name]?.type === 'email' ? address.safeParse(related?.[name]) : null

          return held?.success ? [{ field: `${key}.${name}`, to: held.data }] : []
        })
      })
      .at(0)
  )
}
