import { Effect } from 'effect'
import { z } from 'zod'

import { clickRate, costPer, tagReport, tagSnippets } from '../../core/marketing'
import * as marketing from '../marketing'
import { Agents } from '../runtime/agents'
import * as config from '../runtime/config'
import { nothing, staff } from './define'

/**
 * A front end's marketing page. Any teammate may use these: the page is the business's,
 * not one person's. What goes out is still a person's decision, since
 * scheduling and publishing are only here, never in the tool API. Each is
 * defined once here (operations/define.ts) and reached by the HTTP API and the server's own code alike.
 */

const postId = z.object({ id: z.string().uuid() })

/** Everything the page shows, or `null` when the config has no `marketing`. */
export const getMarketing = staff('marketing.get', {
  feature: 'marketing',
  kind: 'read',
  summary:
    "The website's tags and profile, the posts, the ad results and each channel's state, or null when marketing is not set up.",
  input: nothing,
  run: () =>
    Effect.gen(function* () {
      const settings = yield* marketing.current()

      if (!settings) {
        return null
      }

      const [site, posts, ads, reach, engine, key] = yield* Effect.all(
        [
          marketing.site(),
          marketing.listPosts(),
          marketing.listAds(),
          marketing.reach(),
          (yield* Agents).configured,
          config.variable('SWIRLS_API_KEY'),
        ],
        { concurrency: 'unbounded' },
      )

      return {
        // Written out field by field, so the page's type names nothing from inside the package.
        site: {
          website: site.website,
          scanError: site.scanError,
          tags: site.tags && {
            gtm: site.tags.gtm,
            ga4: site.tags.ga4,
            googleAds: site.tags.googleAds,
            metaPixel: site.tags.metaPixel,
            linkedinInsight: site.tags.linkedinInsight,
          },
          /**
           * Each tag the config names or the site carries: what the last scan found against what
           * the config says, and the vendor's install code for one the config names.
           */
          report: tagReport(settings.tags ?? {}, site.tags).map((row) => ({
            ...row,
            snippets: row.id === null ? [] : tagSnippets(row.kind, row.id),
          })),
          profile: site.profile && {
            summary: site.profile.summary,
            audience: site.profile.audience,
            voice: site.profile.voice,
            offers: site.profile.offers,
          },
          scannedAt: site.scannedAt?.toISOString() ?? null,
          profiledAt: site.profiledAt?.toISOString() ?? null,
          profileRequestedAt: site.profileRequestedAt?.toISOString() ?? null,
        },
        posts: posts.map((post) => ({
          ...post,
          scheduledAt: post.scheduledAt?.toISOString() ?? null,
          publishedAt: post.publishedAt?.toISOString() ?? null,
          createdAt: post.createdAt.toISOString(),
        })),
        ads: ads.map((ad) => ({
          id: ad.id,
          account: ad.account,
          name: ad.name,
          status: ad.status,
          currency: ad.currency ?? null,
          spend: ad.spend,
          impressions: ad.impressions,
          clicks: ad.clicks,
          conversions: ad.conversions,
          /** Clicks for every hundred impressions, and what each click and conversion cost: null with nothing to divide by. */
          clickRate: clickRate(ad.clicks, ad.impressions),
          costPerClick: costPer(ad.spend, ad.clicks),
          costPerConversion: costPer(ad.spend, ad.conversions),
          dailyBudget: ad.dailyBudget ?? null,
          periodDays: ad.periodDays,
          syncedAt: ad.syncedAt.toISOString(),
        })),
        /** Each channel and ad account: its network, how it is reached, and what stands in the way. */
        channels: reach.channels,
        accounts: reach.ads,
        /** Whether an agent engine is set up: the website profile needs one, and so does anything reached through it. */
        engine,
        /** Whether the engine can run with nobody signed in, which a scheduled post needs. */
        unattended: !!key,
      }
    }),
})

export const scanSite = staff('marketing.scanSite', {
  feature: 'marketing',
  kind: 'write',
  summary: "Read the business's website again for its tracking tags.",
  input: nothing,
  run: () => marketing.scanSite().pipe(Effect.as({ ok: true })),
})

export const profileSite = staff('marketing.profileSite', {
  feature: 'marketing',
  kind: 'write',
  summary:
    'Ask the agent engine to read the website and say what the business is, who it serves and how it speaks.',
  input: nothing,
  run: ({ user }) => marketing.profileSite(user),
})

export const draftPost = staff('marketing.draftPost', {
  feature: 'marketing',
  kind: 'write',
  summary: 'Save a social post as a draft, or change a draft when given its id.',
  input: marketing.draftInput.extend({ id: z.string().uuid().optional() }),
  run: ({ data: { id, ...draft }, user }) =>
    id
      ? marketing.editPost(id, draft).pipe(Effect.as({ id }))
      : marketing
          .draftPost(draft, { id: user.id, name: user.name })
          .pipe(Effect.map((post) => ({ id: post.id }))),
})

export const schedulePost = staff('marketing.schedulePost', {
  feature: 'marketing',
  kind: 'write',
  summary: 'Schedule a post to be published at a given time.',
  input: postId.extend({ at: z.iso.datetime() }),
  run: ({ data, user }) => marketing.schedulePost(data.id, new Date(data.at), user),
})

export const unschedulePost = staff('marketing.unschedulePost', {
  feature: 'marketing',
  kind: 'write',
  summary: 'Take a scheduled post back to a draft.',
  input: postId,
  run: ({ data }) => marketing.unschedulePost(data.id),
})

export const publishPost = staff('marketing.publishPost', {
  feature: 'marketing',
  kind: 'write',
  summary: 'Publish a post to its channel now.',
  input: postId,
  run: ({ data, user }) => marketing.publishPost(data.id, user),
})

export const releasePost = staff('marketing.releasePost', {
  feature: 'marketing',
  kind: 'write',
  summary:
    'Mark a post whose publish never got an answer as not sent, so it can be published again.',
  input: postId,
  run: ({ data }) => marketing.releasePost(data.id),
})

export const deletePost = staff('marketing.deletePost', {
  feature: 'marketing',
  kind: 'write',
  summary: 'Delete a post.',
  input: postId,
  run: ({ data }) => marketing.deletePost(data.id),
})

export const syncAds = staff('marketing.syncAds', {
  feature: 'marketing',
  kind: 'write',
  summary: "Read every configured ad account's latest results now.",
  input: nothing,
  run: ({ user }) => marketing.syncAds(user),
})
