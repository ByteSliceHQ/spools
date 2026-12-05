import { Effect } from 'effect'

import { type Feature, FEATURE_LABELS, featureHint } from '../core/features'
import { Invalid } from './runtime/errors'
import { spool } from './spool'
import type { AnyTable } from './store/table'
import { systemTablesWith } from './store/tables'

/**
 * Which built-in features this Spool has (src/core/features.ts). A feature that is off is
 * asked for nowhere: its operations and routes aren't there to be called, and the code that
 * works for another feature asks here before it touches one's tables.
 */
export const hasFeature = (feature: Feature): boolean => spool().features.has(feature)

/** Fails when the feature is off, saying what switches it on. For code reached some other way than a gated operation. */
export const needFeature = (feature: Feature) =>
  hasFeature(feature)
    ? Effect.void
    : Effect.fail(
        new Invalid({
          message: `This Spool has no ${FEATURE_LABELS[feature].toLowerCase()}. ${featureHint(feature)}`,
        }),
      )

/** The system tables this Spool has. */
export const presentSystemTables = (): AnyTable[] =>
  systemTablesWith(spool().installed.flatMap((module) => module.tables))
