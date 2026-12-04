import { createServerFn } from '@tanstack/react-start'

import * as workspace from './operations/workspace'
import { crmHandler } from './runtime/boundary'

/**
 * The interface's way in to views, tasks, notes, favourites, reports, CSV and
 * one-to-one email. What each does is an operation
 * (src/server/operations/workspace.ts), shared with the HTTP API; here it is
 * only bound to TanStack Start. Each checks the CRM session first (`crmHandler`).
 */

export const getListFn = createServerFn({ method: 'GET' })
  .validator(workspace.getList.input)
  .handler(crmHandler(workspace.getList.name, workspace.getList.run))

export const saveViewFn = createServerFn({ method: 'POST' })
  .validator(workspace.saveView.input)
  .handler(crmHandler(workspace.saveView.name, workspace.saveView.run))

export const createViewFn = createServerFn({ method: 'POST' })
  .validator(workspace.createView.input)
  .handler(crmHandler(workspace.createView.name, workspace.createView.run))

export const deleteViewFn = createServerFn({ method: 'POST' })
  .validator(workspace.deleteView.input)
  .handler(crmHandler(workspace.deleteView.name, workspace.deleteView.run))

export const exportCsvFn = createServerFn({ method: 'GET' })
  .validator(workspace.exportCsv.input)
  .handler(crmHandler(workspace.exportCsv.name, workspace.exportCsv.run))

export const matchRelationTitlesFn = createServerFn({ method: 'POST' })
  .validator(workspace.matchRelationTitles.input)
  .handler(crmHandler(workspace.matchRelationTitles.name, workspace.matchRelationTitles.run))

export const importRecordsFn = createServerFn({ method: 'POST' })
  .validator(workspace.importRecords.input)
  .handler(crmHandler(workspace.importRecords.name, workspace.importRecords.run))

export const listTasksFn = createServerFn({ method: 'GET' })
  .validator(workspace.listTasks.input)
  .handler(crmHandler(workspace.listTasks.name, workspace.listTasks.run))

export const createTaskFn = createServerFn({ method: 'POST' })
  .validator(workspace.createTask.input)
  .handler(crmHandler(workspace.createTask.name, workspace.createTask.run))

export const updateTaskFn = createServerFn({ method: 'POST' })
  .validator(workspace.updateTask.input)
  .handler(crmHandler(workspace.updateTask.name, workspace.updateTask.run))

export const deleteTaskFn = createServerFn({ method: 'POST' })
  .validator(workspace.deleteTask.input)
  .handler(crmHandler(workspace.deleteTask.name, workspace.deleteTask.run))

export const listNotesFn = createServerFn({ method: 'GET' })
  .validator(workspace.listNotes.input)
  .handler(crmHandler(workspace.listNotes.name, workspace.listNotes.run))

export const saveNoteFn = createServerFn({ method: 'POST' })
  .validator(workspace.saveNote.input)
  .handler(crmHandler(workspace.saveNote.name, workspace.saveNote.run))

export const deleteNoteFn = createServerFn({ method: 'POST' })
  .validator(workspace.deleteNote.input)
  .handler(crmHandler(workspace.deleteNote.name, workspace.deleteNote.run))

export const toggleFavoriteFn = createServerFn({ method: 'POST' })
  .validator(workspace.toggleFavorite.input)
  .handler(crmHandler(workspace.toggleFavorite.name, workspace.toggleFavorite.run))

export const reportsFn = createServerFn({ method: 'GET' }).handler(
  crmHandler(workspace.reports.name, workspace.reports.run),
)

export const logActivityFn = createServerFn({ method: 'POST' })
  .validator(workspace.logActivity.input)
  .handler(crmHandler(workspace.logActivity.name, workspace.logActivity.run))

export const activityReportFn = createServerFn({ method: 'GET' })
  .validator(workspace.activityReport.input)
  .handler(crmHandler(workspace.activityReport.name, workspace.activityReport.run))

export const activityReportCsvFn = createServerFn({ method: 'GET' })
  .validator(workspace.activityReportCsv.input)
  .handler(crmHandler(workspace.activityReportCsv.name, workspace.activityReportCsv.run))

export const sendEmailFn = createServerFn({ method: 'POST' })
  .validator(workspace.sendEmail.input)
  .handler(crmHandler(workspace.sendEmail.name, workspace.sendEmail.run))

export const workflowsFn = createServerFn({ method: 'GET' }).handler(
  crmHandler(workspace.workflows.name, workspace.workflows.run),
)
