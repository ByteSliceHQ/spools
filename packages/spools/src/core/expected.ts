import { z } from 'zod'

// Validate before serialization too. JSON drops undefined and turns NaN into null.
export const expectedFields = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
  .refine((fields) => Object.keys(fields).length > 0, 'Supply at least one expected field.')
