import type { AlertEvent } from '../rules/types.js';

/**
 * Price direction indicator
 */
export type PriceDirection = 'up' | 'down' | 'flat';

/**
 * Severity classification for alerts
 */
export type Severity = 'critical' | 'digest';

/**
 * Rank bucket for percentile-based ranking
 */
export type RankBucket = 'top1' | 'top5' | 'top10' | 'top25' | 'rest';

/**
 * Investigation links for an alert
 */
export interface InvestigationLinks {
  polymarket: string;
  googleNews: string;
  xSearch: string;
  webSearch: string;
}

/**
 * Price context derived from market history
 */
export interface PriceContext {
  yesNow: number;
  yesPrev: number | null;
  deltaYesAbs: number;
  deltaYesPct: number;
  yesMinWindow: number;
  yesMaxWindow: number;
  yesRangeWindow: number;
  priceDirectionShort: PriceDirection;
}

/**
 * Volume context derived from market history
 */
export interface VolumeContext {
  volumeTypeUsed: 'total' | '24h' | 'none';
  volumeNow: number | null;
  volumePrev: number | null;
  deltaVolume: number;
  deltaVolumeWindow: number;
}

/**
 * Time context for staleness and history span
 */
export interface TimeContext {
  marketUpdatedAgeMs: number | null;
  windowSpanMs: number;
  snapshotsInWindow: number;
}

/**
 * Relative context - cross-market ranking within a poll
 */
export interface RelativeContext {
  volumeDeltaRank: RankBucket;
  priceMoveRank: RankBucket;
}

/**
 * Complete alert context
 */
export interface AlertContext {
  price: PriceContext;
  volume: VolumeContext;
  time: TimeContext;
  relative: RelativeContext;
}

/**
 * Poll-wide statistics for relative ranking
 */
export interface PollStats {
  volumeDeltas: number[];
  priceMoves: number[];
  alertsBySlug: Map<string, number>;
  // Pre-sorted arrays for O(1) rank lookups
  sortedVolumeDeltas: number[];
  sortedPriceMoves: number[];
}

/**
 * Enriched alert with context, severity, and investigation links
 */
export interface EnrichedAlert extends AlertEvent {
  context: AlertContext;
  severity: Severity;
  investigation: InvestigationLinks;
  digestScore: number;
}

