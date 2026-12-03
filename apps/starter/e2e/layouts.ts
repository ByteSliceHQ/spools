/**
 * Layouts for the browser tests (e2e/tests/layouts.e2e.ts). The starter's
 * config has none, so the harness lays these over it:
 *
 *   /pages/pipeline   a page of the Spool's own: the deals, searched and counted
 *   deals             a record page laid out as the deal's story, for the
 *                     `tagger` role only (e2e/sections.ts). Tess Teammate holds
 *                     it; the person everyone is signed in as holds no role and
 *                     keeps the classic page, so the rest of the tests run as before.
 */
import { TAGGER } from './sections'

export const PIPELINE_PAGE = [
  'root = Page([stats, Row([Input("q", "Search deals", "search", $q), NewRecord("deals")], "between"), Card([Records("deals", deals.rows, ["value", "stage", "closeDate"], "No deals match.")], "Deals")], "wide")',
  '$q = ""',
  'deals = Query("records", {object: "deals", q: $q, sort: {field: "closeDate", dir: "asc"}}, {rows: [], total: 0})',
  'won = Query("records", {object: "deals", where: {stage: "won"}, limit: 1}, {rows: [], total: 0})',
  'stats = Row([Stat("Deals", deals.total), Stat("Won", won.total), DealCount(deals.total)])',
]

export const DEAL_STORY = [
  'root = Page([header, Stages(deal.record, "stage"), Columns([main, side], "2:1")], "wide")',
  'deal = Query("record", {object: "deals", id: $id}, {record: {}, activities: [], tasks: [], notes: [], related: {}})',
  'header = RecordHeader(deal.record, ["value", "owner"])',
  'main = Stack([Card([Fields(deal.record, ["title", "value", "closeDate", "company", "contact", "owner"], 2)], "Deal"), Card([Timeline(deal.activities, 8)], "What has happened")])',
  'side = Stack([RecordActions(deal.record), Card([Tasks(deal.tasks, deal.record)], "To do"), Card([Notes(deal.notes, deal.record)], "Notes")])',
]

/** The config with a page of its own and the deal's story for one role. */
export function withLayouts<C extends object>(crm: C) {
  return {
    ...crm,
    ui: {
      pages: {
        pipeline: { label: 'Pipeline', icon: 'handshake', layout: PIPELINE_PAGE },
      },
      records: { deals: { roles: [TAGGER], layout: DEAL_STORY } },
      // The page right under Home, before the CRM's own pages.
      nav: { order: ['home', 'pages.pipeline'] },
    },
  }
}
