import type { DevPerson, DevScopes } from '@swirls/spools/auth/dev'

import type starter from '../crm.config.json'

/**
 * The starter with record scopes, for the browser tests that are about them
 * (e2e/tests/scopes.e2e.ts). The starter's own crm.config.json has no `scopes`
 * and stays that way: this lays them over it for one server, the one started
 * with `E2E_SCOPES=1` (e2e/playwright.config.ts).
 *
 * The business has two branches, North and South. Companies, contacts and
 * deals each belong to one, by a `branch` field this adds to them. It also has
 * a Marketing page, which the starter's config leaves out.
 *
 *   Hana   head office: every branch. Whoever the server signs everyone in as.
 *   Nora   holds North, and may write
 *   Ned    holds North, read-only
 *   Sam    holds South, and may write
 *   Otto   on the access list, and holds nothing
 *
 * A test is one of the others by setting the `e2e_as` cookie to their id
 * (e2e/spool.server.ts).
 */

/** A config scopes can be laid over: the starter's own, or that with the harness's tags (e2e/tags.ts). */
type Scopable = { objects: Record<keyof (typeof starter)['objects'], { fields: object }> }

export const SCOPED = process.env['E2E_SCOPES'] === '1'

export const branches = [
  { key: 'north', label: 'North' },
  { key: 'south', label: 'South' },
]

export const HANA = 'hana@example.com'

export const people: DevPerson[] = [
  { id: 'user_nora', name: 'Nora North', email: 'nora@example.com' },
  { id: 'user_ned', name: 'Ned Northview', email: 'ned@example.com' },
  { id: 'user_sam', name: 'Sam South', email: 'sam@example.com' },
  { id: 'user_otto', name: 'Otto Outside', email: 'otto@example.com' },
]

export const scopes: DevScopes = {
  list: branches,
  grants: {
    [HANA]: [{ scope: '*', role: 'headOffice' }],
    'nora@example.com': [{ scope: 'north', role: 'member' }],
    'ned@example.com': [{ scope: 'north', role: 'viewer' }],
    'sam@example.com': [{ scope: 'south', role: 'member' }],
  },
}

const SCOPED_OBJECTS = ['companies', 'contacts', 'deals']

/** The config with `scopes`, and a `branch` field on each object that is scoped. */
export function scoped<C extends Scopable>(crm: C) {
  const branch = {
    type: 'select' as const,
    label: 'Branch',
    options: branches.map(({ key, label }) => ({ value: key, label })),
  }

  return {
    ...crm,
    // The Marketing page, to see what someone who can change nothing is shown on it. The channel
    // is reached through the agent engine, which the browser tests don't have: nothing is sent.
    marketing: {
      website: 'https://acme.example',
      channels: {
        page: {
          label: 'Company page',
          network: 'linkedin',
          account: 'urn:li:organization:1',
          via: 'swirls',
        },
      },
    },
    scopes: {
      label: 'Branch',
      labelPlural: 'Branches',
      objects: Object.fromEntries(SCOPED_OBJECTS.map((key) => [key, 'branch'])),
      roles: {
        member: { write: true },
        viewer: {},
        headOffice: { write: true, all: true },
      },
    },
    objects: Object.fromEntries(
      Object.entries(crm.objects).map(([key, object]) => [
        key,
        SCOPED_OBJECTS.includes(key) ? { ...object, fields: { ...object.fields, branch } } : object,
      ]),
    ),
  }
}
