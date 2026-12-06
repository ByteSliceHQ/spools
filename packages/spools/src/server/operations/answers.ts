import { z } from 'zod'

/**
 * What the operations a front end is built on answer, for the API's own
 * description (the OpenAPI document of src/server/http.ts), so a client in any
 * language can be generated from it. An answer is never parsed with these as it
 * is sent: they say what is always there, and are open to the rest, which
 * `packages/spools/tests/integration/http.test.ts` holds each real answer to.
 * A TypeScript client needs none of this: `createClient` knows every answer's
 * type from the operation itself.
 */

/** A moment, as JSON carries one: ISO 8601 text. */
const moment = z.string().describe('A moment, as ISO 8601 text.')

/** A record of any object: what every record has, and its own fields beside them. */
export const record = z
  .looseObject({
    id: z.string(),
    createdAt: moment,
    updatedAt: moment,
    createdBy: z.string().nullish(),
    lastActivityAt: moment.nullish(),
    lastContactedAt: moment.nullish(),
    nextTaskDue: moment.nullish(),
  })
  .describe("A record: what every record has, and its object's own fields by key.")

/** A record in a list: its id always, and the fields asked for. */
const listed = z
  .looseObject({ id: z.string() })
  .describe(
    'A record in a list: its id, and the fields asked for (all of them unless the request named some).',
  )

/** A record by its title, for a picker. */
export const titleOption = z.object({ id: z.string(), title: z.string() })

/** Something hung off a record (a timeline entry, a task, a note): its id, and what it holds. */
const hung = z.looseObject({ id: z.string() })

const view = z
  .looseObject({ id: z.string() })
  .describe('A view of an object: saved or from the config.')

export const answers = {
  made: z.object({ id: z.string() }).describe('The id of the record.'),
  done: z.object({ ok: z.boolean() }),
  deleted: z.object({ deleted: z.number().int() }).describe('How many records were deleted.'),
  titles: z.array(titleOption),
  titlePage: z.object({
    options: z.array(titleOption),
    more: z.boolean().describe('Whether more records match than this page holds.'),
  }),
  brand: z.object({
    name: z.string().describe("The business's name."),
    auth: z.string().describe('Which auth provider signs people in.'),
  }),
  record: z.looseObject({
    record: record.nullable().describe('The record, or null when there is none to see.'),
    activities: z.array(hung).describe('Its timeline, newest first.'),
    tasks: z.array(hung),
    notes: z.array(hung),
    favorite: z.boolean().describe('Whether whoever asks has it as a favourite.'),
  }),
  list: z.looseObject({
    rows: z.array(listed),
    total: z.number().int().describe('How many records match, on every page together.'),
    hasMore: z.boolean(),
    views: z.array(view),
    view: view
      .nullable()
      .describe(
        'The view the page was read through: the one the request named, or null when it named none.',
      ),
    active: z
      .looseObject({})
      .describe("The filters and sort in force: the view's, or the ones the request carried."),
    dropped: z
      .array(z.object({ field: z.string(), op: z.string(), reason: z.string() }))
      .describe(
        "The conditions of the request's filters that were not applied, each with why: an unknown field, an operator its field doesn't take, a value of the wrong shape. Empty when all of them were.",
      ),
    titles: z
      .record(z.string(), z.array(titleOption))
      .describe('By object, the titles of the records the filters name.'),
  }),
}
