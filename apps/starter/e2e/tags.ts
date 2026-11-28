/**
 * Many-to-many relations for the browser tests. The starter's config has none,
 * so the harness adds them to it (e2e/spool.server.ts, when `E2E_TAGS=on`) and
 * seeds them (e2e/seed.ts). The starter's own config, schema and migrations
 * are left as they are:
 *
 *   contacts.tags    a contact has many tags, and a tag lists its contacts back
 *                    (`tags.contacts`, the inverse)
 *   companies.tags   a company has many tags, with no field on the tag: a tag's
 *                    page lists its companies under a tab of their own
 */
import type starter from '../crm.config.json'

/** The starter's config with a Tags object, and tags on contacts and companies. */
export function withTags(crm: typeof starter) {
  const { contacts, companies } = crm.objects

  return {
    ...crm,
    objects: {
      ...crm.objects,
      contacts: {
        ...contacts,
        fields: { ...contacts.fields, tags: { type: 'relations', to: 'tags' } },
        // On the list every test of contacts opens, after the columns it had.
        views: contacts.views.map((view) =>
          view.id === 'all' ? { ...view, columns: [...(view.columns ?? []), 'tags'] } : view,
        ),
      },
      companies: {
        ...companies,
        fields: { ...companies.fields, tags: { type: 'relations', to: 'tags' } },
      },
      tags: {
        label: 'Tag',
        labelPlural: 'Tags',
        icon: 'ticket',
        titleField: 'name',
        fields: {
          name: { type: 'text', required: true, searchable: true },
          contacts: { type: 'relations', to: 'contacts', inverse: 'tags' },
        },
        views: [{ id: 'all', label: 'All tags', type: 'table', columns: ['name', 'contacts'] }],
      },
    },
  }
}

/** What e2e/seed.ts adds, for the tests to name. */
export const SEEDED_TAGS = {
  /** Tags a few seeded records hold: Ada has VIP and Partner, Grace has VIP, Initech has Partner. */
  vip: 'VIP',
  partner: 'Partner',
  /** A tag nothing holds. */
  newsletter: 'Newsletter',
  /** A contact who holds more tags than a page shows: `Topic 001` to `Topic 102`. */
  crowded: 'Katherine Johnson',
  /** How many of them a read brings back (`LINKS_READ`). The two linked last are beyond it. */
  shown: 100,
  topics: 102,
} as const

/** The name of one of the crowded contact's tags. */
export const topic = (n: number) => `Topic ${String(n).padStart(3, '0')}`
