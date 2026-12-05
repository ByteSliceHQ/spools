import { Effect } from 'effect'
import { z } from 'zod'

import * as library from '../files'
import type { FilesError, StaffError } from '../runtime/errors'
import { spoolConfig } from '../spool'
import { staff } from './define'

/**
 * The file browser (a front end's file browser). Anyone who may
 * use the Spool may see and change what is in the file store, except what record
 * scopes and role access keep from them (files.ts checks every folder and file
 * it is asked about): a record's folder is changed only by whoever may change
 * the record. The store's key stays on the server: the browser only ever gets a
 * transfer URL for the one file it is sending. Each is defined once here
 * (operations/define.ts) and reached by the HTTP API and the server's own code alike.
 */

const id = z.string().uuid()
const folderId = id.nullable()

const objectKey = z
  .string()
  .refine((k) => Object.hasOwn(spoolConfig().objects, k), 'Unknown object')

const recordRef = z.object({ objectKey, recordId: id })
const name = z.string().min(1).max(400)

/** Errors a teammate can act on travel as data, so the browser can show them where they happened. */
const told = <A, E extends StaffError, R>(program: Effect.Effect<A, E, R>) =>
  program.pipe(
    Effect.map((value) => ({ ok: true as const, value })),
    Effect.catchIf(
      (error): error is Extract<E, FilesError> => error._tag === 'FilesError',
      (error) => Effect.succeed({ ok: false as const, error: error.message }),
    ),
  )

/** A folder's contents; `folderId: null` is the store's top level. `problems` says why files can't be used yet. */
export const listFolder = staff('files.list', {
  kind: 'read',
  summary:
    "A folder's contents, or the store's top level, with any reasons files can't be used yet.",
  input: z.object({ folderId }),
  run: ({ data }) =>
    Effect.gen(function* () {
      const problems = yield* library.setupProblems

      if (problems.length > 0) {
        return { problems, listing: null, error: null }
      }

      const res = yield* told(library.listFolder(data.folderId))
      return { problems, listing: res.ok ? res.value : null, error: res.ok ? null : res.error }
    }),
})

/** A record's own folder, made on first use. `null` when the store isn't set up. */
export const recordFolder = staff('files.recordFolder', {
  kind: 'write',
  summary: "A record's own folder, made the first time it is asked for.",
  input: recordRef,
  run: ({ data }) =>
    Effect.gen(function* () {
      if ((yield* library.setupProblems).length > 0) {
        return { ok: true as const, value: null }
      }

      return yield* told(library.recordFolder(data.objectKey, data.recordId))
    }),
})

export const searchFiles = staff('files.search', {
  kind: 'read',
  summary: 'Files and folders whose names match the search text.',
  input: z.object({ q: z.string().max(200) }),
  run: ({ data }) => told(library.searchFiles(data.q)),
})

export const createFolder = staff('files.createFolder', {
  kind: 'write',
  summary: 'Make a folder inside another folder, or at the top level.',
  input: z.object({ parentId: folderId, name }),
  run: ({ data }) => told(library.createFolder(data.parentId, data.name)),
})

/** `from`: for a file, the folder it is in (`null` for the top level). A Spool with record scopes needs it. */
const item = z.object({ kind: z.enum(['folder', 'file']), id, from: folderId.optional() })

export const renameItem = staff('files.rename', {
  kind: 'write',
  summary: 'Rename a file or a folder.',
  input: item.extend({ name }),
  run: ({ data }) =>
    told(
      data.kind === 'folder'
        ? library.changeFolder(data.id, { name: data.name })
        : library.changeFile(data.id, { name: data.name }, data.from),
    ),
})

/** Move a file or a folder into `to` (`null` for the store's top level). */
export const moveItem = staff('files.move', {
  kind: 'write',
  summary: 'Move a file or a folder into another folder, or to the top level.',
  input: item.extend({ to: folderId }),
  run: ({ data }) =>
    told(
      data.kind === 'folder'
        ? library.changeFolder(data.id, { parentId: data.to })
        : library.changeFile(data.id, { folderId: data.to }, data.from),
    ),
})

export const deleteItem = staff('files.delete', {
  kind: 'write',
  summary: 'Delete a file or a folder.',
  input: item,
  run: ({ data }) =>
    told(
      data.kind === 'folder'
        ? library.deleteFolder(data.id)
        : library.deleteFile(data.id, data.from),
    ),
})

export const startUpload = staff('files.startUpload', {
  kind: 'write',
  summary: 'Start sending a file to a folder, and get the URL to send its bytes to.',
  input: z.object({
    folderId,
    name,
    sizeBytes: z.number().int().positive(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    /** The file's media type as the uploader has it ("application/pdf"), passed to the file store. */
    contentType: z
      .string()
      .max(255)
      .regex(/^[\w.+-]+\/[\w.+-]+(;.*)?$/)
      .optional(),
    /** The record this is added to, for its timeline. */
    record: recordRef.nullish(),
  }),
  run: ({ data, user }) => told(library.startUpload(data, user)),
})

/** `value` is the file once the store has it, or `null` while the store is still working: ask again. */
export const finishUpload = staff('files.finishUpload', {
  kind: 'write',
  summary:
    'Finish an upload once its bytes are sent; asked again while the store is still working.',
  input: z.object({ id }),
  run: ({ data, user }) => told(library.finishUpload(data.id, user)),
})
