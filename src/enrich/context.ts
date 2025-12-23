import type { MarketSnapshot } from '../polymarket/types.js';
import type { AlertEvent } from '../rules/types.js';
import type {
  AlertContext,
  PriceContext,
  VolumeContext,
  TimeContext,
  RelativeContext,
  WindowContext,
  PollStats,
  PriceDirection,
  RankBucket,
} from './types.js';
import { config } from '../config.js';

/**
 * Determine price direction from delta
 */
function getPriceDirection(delta: number): PriceDirection {
  if (delta > 0.001) return 'up';
  if (delta < -0.001) return 'down';
  return 'flat';
}

/**
 * Compute rank bucket from a value and a PRE-SORTED array (ascending)
 * Higher values = better rank (top1 means you're in the largest 1%)
 *
 * FIX: If value is smaller than all elements, default to 'rest' (worst), not 'top1'
 */
function computeRankBucket(value: number, sortedValues: number[]): RankBucket {
  if (sortedValues.length === 0) return 'rest';

  // Binary search to find position
  // We want: how many values is this >= ?
  let count = 0;
  for (const v of sortedValues) {
    if (value >= v) count++;
    else break; // sortedValues is ascending, so we can break early
  }

  // If value is smaller than everything, count = 0 → worst rank
  if (count === 0) return 'rest';

  // Percentile = position from top (higher count = better)
  // count/length gives fraction of values we're >= to
  // To get "top X%", we need (length - count + 1) / length
  const positionFromTop = sortedValues.length - count + 1;
  const percentile = (positionFromTop / sortedValues.length) * 100;

  if (percentile <= 1) return 'top1';
  if (percentile <= 5) return 'top5';
  if (percentile <= 10) return 'top10';
  if (percentile <= 25) return 'top25';
  return 'rest';
}

/**
 * Build price context from history (must be valid snapshots only)
 */
function buildPriceContext(
  current: MarketSnapshot,
  history: MarketSnapshot[]
): PriceContext {
  const windowSize = Math.min(history.length, config.contextWindowSize);
  const window = history.slice(-windowSize);

  const yesNow = current.yesPrice;
  const yesPrev = window.length >= 2 ? window[window.length - 2]?.yesPrice ?? null : null;

  const deltaYesAbs = yesPrev !== null ? yesNow - yesPrev : 0;
  const deltaYesPct = yesPrev !== null && yesPrev > 0.01 ? deltaYesAbs / yesPrev : 0;

  // Compute min/max over window
  let yesMinWindow = yesNow;
  let yesMaxWindow = yesNow;
  for (const snap of window) {
    if (snap.yesPrice < yesMinWindow) yesMinWindow = snap.yesPrice;
    if (snap.yesPrice > yesMaxWindow) yesMaxWindow = snap.yesPrice;
  }

  return {
    yesNow,
    yesPrev,
    deltaYesAbs,
    deltaYesPct,
    yesMinWindow,
    yesMaxWindow,
    yesRangeWindow: yesMaxWindow - yesMinWindow,
    priceDirectionShort: getPriceDirection(deltaYesAbs),
  };
}

/**
 * Build volume context from history (must be valid snapshots only)
 */
function buildVolumeContext(
  current: MarketSnapshot,
  history: MarketSnapshot[]
): VolumeContext {
  const windowSize = Math.min(history.length, config.contextWindowSize);
  const window = history.slice(-windowSize);
  const prev = window.length >= 2 ? window[window.length - 2] : null;
  const oldest = window[0];

  // Prefer total volume (monotonic)
  let volumeTypeUsed: 'total' | '24h' | 'none' = 'none';
  let volumeNow: number | null = null;
  let volumePrev: number | null = null;
  let volumeOldest: number | null = null;

  if (current.volumeTotal !== undefined) {
    volumeTypeUsed = 'total';
    volumeNow = current.volumeTotal;
    volumePrev = prev?.volumeTotal ?? null;
    volumeOldest = oldest?.volumeTotal ?? null;
  } else if (current.volume24h !== undefined) {
    volumeTypeUsed = '24h';
    volumeNow = current.volume24h;
    volumePrev = prev?.volume24h ?? null;
    volumeOldest = oldest?.volume24h ?? null;
  }

  const deltaVolume =
    volumeNow !== null && volumePrev !== null ? volumeNow - volumePrev : 0;
  const deltaVolumeWindow =
    volumeNow !== null && volumeOldest !== null ? volumeNow - volumeOldest : 0;

  return {
    volumeTypeUsed,
    volumeNow,
    volumePrev,
    deltaVolume,
    deltaVolumeWindow,
  };
}

/**
 * Build time context from history
 */
function buildTimeContext(
  current: MarketSnapshot,
  history: MarketSnapshot[]
): TimeContext {
  const windowSize = Math.min(history.length, config.contextWindowSize);
  const window = history.slice(-windowSize);
  const oldest = window[0];

  const marketUpdatedAgeMs =
    current.lastUpdateTs !== undefined ? Date.now() - current.lastUpdateTs : null;

  const windowSpanMs = oldest ? current.ts - oldest.ts : 0;

  return {
    marketUpdatedAgeMs,
    windowSpanMs,
    snapshotsInWindow: window.length,
  };
}

/**
 * Build relative context using poll-wide stats (pre-sorted arrays)
 */
function buildRelativeContext(
  priceContext: PriceContext,
  volumeContext: VolumeContext,
  pollStats: PollStats
): RelativeContext {
  // Use pre-sorted arrays from pollStats (O(1) per alert instead of O(n log n))
  // For price moves, use absolute value
  const priceMove = Math.abs(priceContext.deltaYesAbs);

  // For volume, only rank positive deltas (negative deltas = 'rest')
  // This prevents 24h rolldown from being ranked as "top"
  const volumeDelta = volumeContext.deltaVolume;
  const volumeRank =
    volumeDelta > 0
      ? computeRankBucket(volumeDelta, pollStats.sortedVolumeDeltas)
      : 'rest';

  return {
    volumeDeltaRank: volumeRank,
    priceMoveRank: computeRankBucket(priceMove, pollStats.sortedPriceMoves),
  };
}

/**
 * Build window context for digest enrichment
 * Captures net move, jump count, and volume over the entire window
 */
function buildWindowContext(
  current: MarketSnapshot,
  history: MarketSnapshot[]
): WindowContext {
  const windowSize = Math.min(history.length, config.contextWindowSize);
  const window = history.slice(-windowSize);

  // Default empty window
  if (window.length === 0) {
    return {
      windowYesStart: current.yesPrice,
      windowYesEnd: current.yesPrice,
      windowDeltaYesAbs: 0,
      windowDeltaYesPp: 0,
      windowVolumeStart: null,
      windowVolumeEnd: null,
      windowDeltaVolume: 0,
      windowSeconds: 0,
      jumpCount: 0,
      maxSingleJumpAbs: 0,
    };
  }

  const oldest = window[0];
  const newest = window[window.length - 1];

  // Net price move
  const windowYesStart = oldest.yesPrice;
  const windowYesEnd = newest.yesPrice;
  const windowDeltaYesAbs = windowYesEnd - windowYesStart;
  const windowDeltaYesPp = windowDeltaYesAbs * 100;

  // Volume over window (prefer total, then 24h)
  let windowVolumeStart: number | null = null;
  let windowVolumeEnd: number | null = null;

  if (oldest.volumeTotal !== undefined && newest.volumeTotal !== undefined) {
    windowVolumeStart = oldest.volumeTotal;
    windowVolumeEnd = newest.volumeTotal;
  } else if (oldest.volume24h !== undefined && newest.volume24h !== undefined) {
    windowVolumeStart = oldest.volume24h;
    windowVolumeEnd = newest.volume24h;
  }

  // Only count positive volume delta
  const windowDeltaVolume =
    windowVolumeStart !== null && windowVolumeEnd !== null
      ? Math.max(0, windowVolumeEnd - windowVolumeStart)
      : 0;

  // Time span
  const windowSeconds = Math.round((newest.ts - oldest.ts) / 1000);

  // Jump analysis: count significant price changes and find max jump
  const jumpEps = config.digestJumpEps;
  let jumpCount = 0;
  let maxSingleJumpAbs = 0;

  for (let i = 1; i < window.length; i++) {
    const delta = Math.abs(window[i].yesPrice - window[i - 1].yesPrice);
    if (delta >= jumpEps) {
      jumpCount++;
    }
    if (delta > maxSingleJumpAbs) {
      maxSingleJumpAbs = delta;
    }
  }

  return {
    windowYesStart,
    windowYesEnd,
    windowDeltaYesAbs,
    windowDeltaYesPp,
    windowVolumeStart,
    windowVolumeEnd,
    windowDeltaVolume,
    windowSeconds,
    jumpCount,
    maxSingleJumpAbs,
  };
}

/**
 * Build complete alert context
 */
export function buildAlertContext(
  alert: AlertEvent,
  history: MarketSnapshot[],
  pollStats: PollStats
): AlertContext {
  // Find current snapshot (should be latest in history)
  const current = history[history.length - 1];
  if (!current) {
    // Return empty context if no history
    return {
      price: {
        yesNow: alert.yesPrice,
        yesPrev: null,
        deltaYesAbs: 0,
        deltaYesPct: 0,
        yesMinWindow: alert.yesPrice,
        yesMaxWindow: alert.yesPrice,
        yesRangeWindow: 0,
        priceDirectionShort: 'flat',
      },
      volume: {
        volumeTypeUsed: 'none',
        volumeNow: null,
        volumePrev: null,
        deltaVolume: 0,
        deltaVolumeWindow: 0,
      },
      time: {
        marketUpdatedAgeMs: null,
        windowSpanMs: 0,
        snapshotsInWindow: 0,
      },
      relative: {
        volumeDeltaRank: 'rest',
        priceMoveRank: 'rest',
      },
      window: {
        windowYesStart: alert.yesPrice,
        windowYesEnd: alert.yesPrice,
        windowDeltaYesAbs: 0,
        windowDeltaYesPp: 0,
        windowVolumeStart: null,
        windowVolumeEnd: null,
        windowDeltaVolume: 0,
        windowSeconds: 0,
        jumpCount: 0,
        maxSingleJumpAbs: 0,
      },
    };
  }

  const priceContext = buildPriceContext(current, history);
  const volumeContext = buildVolumeContext(current, history);
  const timeContext = buildTimeContext(current, history);
  const relativeContext = buildRelativeContext(priceContext, volumeContext, pollStats);
  const windowContext = buildWindowContext(current, history);

  return {
    price: priceContext,
    volume: volumeContext,
    time: timeContext,
    relative: relativeContext,
    window: windowContext,
  };
}

/**
 * Filter snapshots to only valid ones (valid flag + prices in range)
 */
export function filterValidSnapshots(snapshots: MarketSnapshot[]): MarketSnapshot[] {
  return snapshots.filter(
    snap =>
      snap.valid &&
      snap.yesPrice >= 0 &&
      snap.yesPrice <= 1 &&
      snap.noPrice >= 0 &&
      snap.noPrice <= 1
  );
}

/**
 * Compute poll-wide statistics from all alerts in a poll cycle
 * Called once per poll before enriching individual alerts
 *
 * FIX: Pre-sort arrays here (O(n log n) once) instead of per-alert
 * FIX: Only include positive volume deltas in ranking
 */
export function computePollStats(
  alertsWithHistory: Array<{ alert: AlertEvent; history: MarketSnapshot[] }>
): PollStats {
  const volumeDeltas: number[] = [];
  const priceMoves: number[] = [];
  const alertsBySlug = new Map<string, number>();

  for (const { alert, history } of alertsWithHistory) {
    // Count alerts per slug
    const count = alertsBySlug.get(alert.slug) ?? 0;
    alertsBySlug.set(alert.slug, count + 1);

    if (history.length < 2) continue;

    const current = history[history.length - 1];
    const prev = history[history.length - 2];

    // Price move (absolute)
    priceMoves.push(Math.abs(current.yesPrice - prev.yesPrice));

    // Volume delta - only include POSITIVE deltas for ranking
    // Prefer total volume (monotonic), fall back to 24h
    if (current.volumeTotal !== undefined && prev.volumeTotal !== undefined) {
      const delta = current.volumeTotal - prev.volumeTotal;
      if (delta > 0) volumeDeltas.push(delta);
    } else if (current.volume24h !== undefined && prev.volume24h !== undefined) {
      const delta = current.volume24h - prev.volume24h;
      if (delta > 0) volumeDeltas.push(delta);
    }
  }

  // Pre-sort for O(1) rank lookups (ascending order)
  const sortedVolumeDeltas = [...volumeDeltas].sort((a, b) => a - b);
  const sortedPriceMoves = [...priceMoves].sort((a, b) => a - b);

  return {
    volumeDeltas,
    priceMoves,
    alertsBySlug,
    sortedVolumeDeltas,
    sortedPriceMoves,
  };
}

/**
 * Get snapshot from approximately N seconds ago
 */
export function getSnapshotNSecondsAgo(
  history: MarketSnapshot[],
  targetSecondsAgo: number,
  toleranceMs: number = 5000
): MarketSnapshot | null {
  if (history.length === 0) return null;

  const current = history[history.length - 1];
  const targetTs = current.ts - targetSecondsAgo * 1000;

  // Find closest snapshot to target time
  let closest: MarketSnapshot | null = null;
  let closestDiff = Infinity;

  for (const snap of history) {
    const diff = Math.abs(snap.ts - targetTs);
    if (diff < closestDiff) {
      closestDiff = diff;
      closest = snap;
    }
  }

  // Only return if within tolerance
  if (closest && closestDiff <= toleranceMs) {
    return closest;
  }

  return null;
}
