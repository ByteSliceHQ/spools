import { Effect } from 'effect'
import { z } from 'zod'

import { toPublicConfig } from '../../core/config'
import { type Feature, FEATURES } from '../../core/features'
import { runTarget } from '../actions'
import { hasFeature } from '../features'
import { accessOfPerson, mustEdit, withObjectAccess } from '../object-access'
import * as records from '../records'
import * as roles from '../roles'
import { CurrentRequest } from '../runtime/app'
import { signedInUser, wanted as wantedIn } from '../runtime/boundary'
import { Invalid, NotFound } from '../runtime/errors'
import { asUser, scopeSession } from '../scopes'
import * as search from '../search'
import * as service from '../service'
import { changedSinceFor, changedSinceInput } from '../signals'
import { spoolConfig, getObject, spool } from '../spool'
import { Users } from '../users'
import * as workspace from '../workspace'
import { answers } from './answers'
import { neverStore, nothing, open, staff } from './define'

/**
 * Records, search and the session: what every page of a Spool starts from.
 * Each is defined once here (operations/define.ts) and reached by the HTTP API and the server's own code alike.
 */

const objectKey = z
  .string()
  .refine((k) => Object.hasOwn(spoolConfig().objects, k), 'Unknown object')

const recordRef = z.object({ objectKey, id: z.string().uuid() })

/** Whether anyone is signed in, allowed in or not. */
const signedInSession = Effect.map(
  Effect.serviceOption(CurrentRequest),
  (request) => request._tag === 'Some' && request.value.session !== null,
)

export const session = open('session.get', {
  kind: 'read',
  summary:
    'Who is asking, and what they start from: the config, the team, favourites and what their roles and scopes allow.',
  input: nothing,
  run: () =>
    Effect.gen(function* () {
      const user = yield* signedInUser

      // The team list feeds owner/assignee pickers; skip asking for it when no object has a `user` field.
      const hasUserFields = Object.values(spoolConfig().objects).some((o) =>
        Object.values(o.fields).some((f) => f.type === 'user'),
      )

      const noRoles: string[] = []
      const noFeatures: Feature[] = []
      const signedInAs = (yield* signedInSession) || user !== null

      if (!user) {
        return {
          signedIn: signedInAs,
          user,
          config: null,
          features: noFeatures,
          users: [],
          favorites: [],
          dueTasks: 0,
          scopes: null,
          roles: { held: noRoles, admin: false },
          access: null,
        }
      }

      // A session answers signed-out pages too, so the boundary gave it no scope: it takes its own.
      const request = yield* CurrentRequest
      const wanted = wantedIn(request.session, request.headers)

      const access = yield* accessOfPerson(user)

      const [users, favorites, dueTasks] = yield* asUser(
        user,
        wanted,
      )(
        withObjectAccess(access)(
          Effect.all(
            [
              // The team list feeds owner/assignee pickers; skip asking for it when no object has a `user` field.
              hasUserFields ? Effect.flatMap(Users, (all) => all.team) : Effect.succeed([]),
              workspace.listFavorites(user.id),
              workspace.dueTaskCount(user.id),
            ],
            { concurrency: 'unbounded' },
          ),
        ),
      )

      return {
        signedIn: signedInAs,
        user,
        config: toPublicConfig(spoolConfig()),
        // The built-in features this Spool has, so a front end offers no page for one it lacks.
        features: FEATURES.filter((feature) => hasFeature(feature)),
        users,
        favorites,
        dueTasks,
        // The scopes this person may switch between, in a Spool that has them.
        scopes: yield* scopeSession(user, wanted),
        // What they do, and whether they set what others do, in a Spool with roles.
        roles: yield* roles.roleSession(user),
        // The objects their roles keep from them, and the ones they only read (docs/roles.md#access).
        access,
      }
    }),
})

/** What a front end needs, signed in or not: the business's name, and which auth provider signs people in. */
export const brand = open('brand.get', {
  kind: 'read',
  summary: "The business's name, and which auth provider signs people in.",
  input: nothing,
  answer: answers.brand,
  run: () => Effect.sync(() => ({ name: spoolConfig().app.name, auth: spool().auth.id })),
})

/**
 * What the search box matches in the browser: every record's title, summary
 * line and unencrypted searchable fields. With `since`, only what changed after it.
 */
export const searchIndex = staff('search.index', {
  kind: 'read',
  summary:
    "Every record's title and unencrypted searchable fields, as one JSON string. With `since`, only what changed after it.",
  input: z.object({ since: z.string().datetime().optional() }),
  headers: neverStore,
  run: ({ data, user }) =>
    Effect.gen(function* () {
      // As one JSON string: thousands of small arrays cost far more to carry as a structured value.
      return JSON.stringify(
        yield* search.quickIndex(data.since ? new Date(data.since) : undefined, user.id),
      )
    }),
})

/** Matches the browser can't find itself: other fields, and the text of notes, emails, calls and tasks. */
export const searchDeep = staff('search.deep', {
  kind: 'read',
  summary: 'Records, notes, emails, calls and tasks whose text matches.',
  input: z.object({ q: z.string().trim().min(1).max(200) }),
  headers: neverStore,
  run: ({ data }) => search.deepSearch(data.q),
})

/**
 * Whether what a page shows changed since it last asked (src/server/signals.ts):
 * a front end's lists and record pages ask this to refresh behind the scenes. A key the person can't read says nothing.
 */
export const changedSince = staff('changes.since', {
  kind: 'read',
  summary: 'Which of up to ten objects or records changed since the token a previous answer gave.',
  input: changedSinceInput,
  headers: neverStore,
  run: ({ data }) => changedSinceFor(data),
})

/** Values of an object's text fields that contain what was typed, to offer as filters. */
export const suggestValues = staff('search.suggest', {
  kind: 'read',
  summary: "Values of an object's text fields that contain what was typed.",
  input: z.object({ objectKey, q: z.string().trim().min(1).max(100) }),
  headers: neverStore,
  run: ({ data }) => search.suggestValues(data.objectKey, data.q),
})

export const deleteRecords = staff('records.deleteMany', {
  kind: 'write',
  summary: 'Deletes up to 200 records of one object, and says how many it deleted.',
  input: z.object({ objectKey, ids: z.array(z.string().uuid()).min(1).max(200) }),
  answer: answers.deleted,
  run: ({ data, user }) =>
    Effect.gen(function* () {
      let deleted = 0

      for (const id of data.ids) {
        if (yield* service.deleteRecord(data.objectKey, id, user)) {
          deleted++
        }
      }

      return { deleted }
    }),
})

export const getRecord = staff('records.get', {
  kind: 'read',
  summary: 'A record with its timeline, related records, tasks and notes.',
  input: recordRef,
  answer: answers.record,
  run: ({ data, user }) =>
    Effect.gen(function* () {
      const [record, activities, related, tasks, notes, favorite] = yield* Effect.all(
        [
          records.getRecord(data.objectKey, data.id),
          records.listActivities(data.objectKey, data.id),
          records.relatedRecords(data.objectKey, data.id),
          workspace.listTasks({ objectKey: data.objectKey, recordId: data.id }),
          workspace.listNotes({ objectKey: data.objectKey, recordId: data.id }),
          workspace.isFavorite(user.id, data.objectKey, data.id),
        ],
        { concurrency: 'unbounded' },
      )

      return { record, activities, related, tasks, notes, favorite }
    }),
})

/** One page of an object's titles for a relation picker, narrowed by what has been typed. */
export const searchRelation = staff('records.searchTitles', {
  kind: 'read',
  summary: "One page of an object's record titles, narrowed by what was typed.",
  input: z.object({ objectKey, q: z.string().max(200).default('') }),
  answer: answers.titlePage,
  run: ({ data }) => records.searchTitles(data.objectKey, data.q),
})

/** The titles of records a page holds only the ids of (a preset value, a saved filter). */
export const relationTitles = staff('records.titles', {
  kind: 'read',
  summary: 'The titles of up to 100 records, by id.',
  input: z.object({ objectKey, ids: z.array(z.string().uuid()).min(1).max(100) }),
  answer: answers.titles,
  run: ({ data }) =>
    Effect.gen(function* () {
      const titles = yield* records.recordTitlesOf(data.objectKey, data.ids)
      return [...titles].map(([id, title]) => ({ id, title }))
    }),
})

/**
 * Which of the records a picker lists a record holds in a relations field. The
 * page has the first of a record's links only, so for one that holds more it
 * asks about the ones it is about to show ticked or unticked.
 */
export const heldLinks = staff('records.heldLinks', {
  kind: 'read',
  summary: 'Which of up to 100 records a record holds in one of its relations fields.',
  input: recordRef.extend({
    field: z.string().max(200),
    ids: z.array(z.string().uuid()).min(1).max(100),
  }),
  run: ({ data }) => records.linkedAmong(data.objectKey, data.id, data.field, data.ids),
})

export const createRecord = staff('records.create', {
  kind: 'write',
  summary: 'Creates a record: runs hooks, writes the timeline and fires automations.',
  input: z.object({ objectKey, values: z.record(z.string(), z.unknown()) }),
  answer: answers.made,
  run: ({ data, user }) =>
    Effect.gen(function* () {
      const record = yield* service.createRecord(data.objectKey, data.values, user)
      return { id: record.id }
    }),
})

export const updateRecord = staff('records.update', {
  kind: 'write',
  summary:
    'Changes the fields given of a record: runs hooks, writes the timeline and fires automations.',
  input: recordRef.extend({
    values: z.record(z.string(), z.unknown()),
    expected: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .optional(),
  }),
  answer: answers.made,
  run: ({ data, user }) =>
    Effect.gen(function* () {
      const record = yield* service.updateRecord(
        data.objectKey,
        data.id,
        data.values,
        user,
        data.expected,
      )

      if (!record) {
        return yield* new NotFound({ what: 'Record' })
      }

      return { id: record.id }
    }),
})

export const deleteRecord = staff('records.delete', {
  kind: 'write',
  summary: 'Deletes a record.',
  input: recordRef,
  answer: answers.done,
  run: ({ data, user }) =>
    Effect.gen(function* () {
      yield* service.deleteRecord(data.objectKey, data.id, user)
      return { ok: true }
    }),
})

export const runAction = staff('records.runAction', {
  kind: 'write',
  summary: "Runs one of an object's actions on a record.",
  input: recordRef.extend({ actionId: z.string() }),
  run: ({ data, user }) =>
    Effect.gen(function* () {
      const action = getObject(data.objectKey).actions.find((a) => a.id === data.actionId)

      if (!action) {
        return yield* new Invalid({ message: 'Unknown action' })
      }

      const record = yield* records.getRecord(data.objectKey, data.id)

      if (!record) {
        return yield* new NotFound({ what: 'Record' })
      }

      // An action changes things, or sends them: someone who may only read these records can't start one.
      yield* mustEdit(data.objectKey)

      return yield* runTarget(action.run, {
        objectKey: data.objectKey,
        record,
        actor: user,
        trigger: `action:${action.id}`,
      })
    }),
})

export const dashboard = staff('home.dashboard', {
  kind: 'read',
  summary: 'Record counts, recent activity, open tasks and the pipeline summary of whoever asks.',
  input: nothing,
  run: ({ user }) =>
    Effect.gen(function* () {
      const [counts, activities, tasks, pipeline] = yield* Effect.all(
        [
          records.countRecords(),
          records.recentActivities(12),
          workspace.listTasks({ assigneeId: user.id }),
          Effect.flatMap(roles.rolesOf(user), (held) => workspace.pipelineSummary(user.id, held)),
        ],
        { concurrency: 'unbounded' },
      )

      return {
        counts,
        activities,
        tasks: tasks.filter((t) => !t.completedAt).slice(0, 8),
        pipeline,
      }
    }),
})
