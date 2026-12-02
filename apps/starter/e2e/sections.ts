/**
 * Record page sections for the browser tests (e2e/tests/sections.e2e.ts). The
 * starter's config has none, so the harness lays them over the Tags object the
 * harness adds (e2e/tags.ts), with one role that sees that page its own way:
 *
 *   tags.colour, tags.notes   two fields more on a tag
 *   Style                     colour, open
 *   People                    contacts, open
 *   More details              notes, built in and collapsed
 *
 *   tagger                    opens Style and leaves People off. Tess Teammate
 *                             holds it (e2e/extensions.ts); the person everyone
 *                             is signed in as holds no role and sees the config's
 *                             defaults.
 *
 * A role that says nothing of what anyone may reach changes nothing else on a
 * page: the rest of the browser tests run as before.
 */

/** The role Tess holds, and who she is (e2e/spool.server.ts). */
export const TAGGER = 'tagger'

export const TESS = 'user_teammate'

/** A config with the harness's Tags object (e2e/tags.ts). */
type Tagged = {
  objects: { tags: { fields: object } }
}

/** The config with the Tags record page in sections, and the role that sees it its own way. */
export function withSections<C extends Tagged>(crm: C) {
  const { tags } = crm.objects

  return {
    ...crm,
    roles: {
      [TAGGER]: {
        label: 'Tagger',
        record: { tags: { open: ['style'], hide: ['people'] } },
      },
    },
    objects: {
      ...crm.objects,
      tags: {
        ...tags,
        fields: {
          ...tags.fields,
          colour: { type: 'text' as const },
          notes: { type: 'text' as const },
        },
        sections: [
          { key: 'style', label: 'Style', fields: ['colour'] },
          { key: 'people', label: 'People', fields: ['contacts'] },
        ],
      },
    },
  }
}
