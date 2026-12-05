/**
 * The Spool's rules for a front end, as plain functions with no React and no
 * server: what a list's address means, what a form holds and sends, and what
 * whoever is signed in may change. The hooks in `@swirls/spools/react` hold
 * the first two as state; a front end on anything else calls these.
 */
export { heldState, linksChange, type LinksFormChange } from './core/links-form'
export * from './core/list-state'
export { type PageReach, pageReach } from './core/reach'
export * from './core/record-state'
export {
  checkPost,
  clickRate,
  costPer,
  POST_SPECS,
  postLength,
  postText,
  type Snippet,
  type TagRow,
  type TagStatus,
  tagReport,
  tagSnippets,
  withUtm,
} from './core/marketing'
export * from './core/search'
