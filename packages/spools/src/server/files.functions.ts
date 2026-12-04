import { createServerFn } from '@tanstack/react-start'

import * as files from './operations/files'
import { crmHandler } from './runtime/boundary'

/**
 * The interface's way in to the file browser (the Files page and a record's
 * Files tab). What each does is an operation (src/server/operations/files.ts),
 * shared with the HTTP API; here it is only bound to TanStack Start.
 */

/** A folder's contents; `folderId: null` is the store's top level. `problems` says why files can't be used yet. */
export const listFolderFn = createServerFn({ method: 'GET' })
  .validator(files.listFolder.input)
  .handler(crmHandler(files.listFolder.name, files.listFolder.run))

/** A record's own folder, made on first use. `null` when the store isn't set up. */
export const recordFolderFn = createServerFn({ method: 'POST' })
  .validator(files.recordFolder.input)
  .handler(crmHandler(files.recordFolder.name, files.recordFolder.run))

export const searchFilesFn = createServerFn({ method: 'GET' })
  .validator(files.searchFiles.input)
  .handler(crmHandler(files.searchFiles.name, files.searchFiles.run))

export const createFolderFn = createServerFn({ method: 'POST' })
  .validator(files.createFolder.input)
  .handler(crmHandler(files.createFolder.name, files.createFolder.run))

export const renameItemFn = createServerFn({ method: 'POST' })
  .validator(files.renameItem.input)
  .handler(crmHandler(files.renameItem.name, files.renameItem.run))

/** Move a file or a folder into `to` (`null` for the store's top level). */
export const moveItemFn = createServerFn({ method: 'POST' })
  .validator(files.moveItem.input)
  .handler(crmHandler(files.moveItem.name, files.moveItem.run))

export const deleteItemFn = createServerFn({ method: 'POST' })
  .validator(files.deleteItem.input)
  .handler(crmHandler(files.deleteItem.name, files.deleteItem.run))

export const startUploadFn = createServerFn({ method: 'POST' })
  .validator(files.startUpload.input)
  .handler(crmHandler(files.startUpload.name, files.startUpload.run))

/** `value` is the file once the store has it, or `null` while the store is still working: ask again. */
export const finishUploadFn = createServerFn({ method: 'POST' })
  .validator(files.finishUpload.input)
  .handler(crmHandler(files.finishUpload.name, files.finishUpload.run))
