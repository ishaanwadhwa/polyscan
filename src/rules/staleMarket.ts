import type { MarketSnapshot } from '../polymarket/types.js';
import type { AlertEvent, RuleConfig } from './types.js';

const RULE_ID = 'stale_market';
const RULE_NAME = 'Stale Market';

// Epsilon for floating point price comparison (0.1% tolerance)
const PRICE_EPSILON = 0.001;

/**
 * Detect markets that haven't been updated in a while
 *
 * Triggers when:
 * - now - lastUpdateTs >= STALE_MS (default 30 minutes) OR
 * - If lastUpdateTs unavailable: price variance within epsilon for STALE_MS while still active
 */
export function detectStaleMarket(
  current: MarketSnapshot,
  _previous: MarketSnapshot | undefined,
  history: MarketSnapshot[],
  config: RuleConfig
): AlertEvent | null {
  // Only check active markets
  if (!current.active) {
    return null;
  }

  const now = Date.now();

  // Method 1: Check lastUpdateTs if available (use !== undefined to handle 0 edge case)
  if (current.lastUpdateTs !== undefined) {
    const staleDuration = now - current.lastUpdateTs;

    if (staleDuration >= config.staleMs) {
      const staleMinutes = Math.round(staleDuration / 60000);

      return {
        ruleId: RULE_ID,
        ruleName: RULE_NAME,
        marketId: current.marketId,
        title: current.title,
        slug: current.slug,
        url: current.url,
        ts: current.ts,
        yesPrice: current.yesPrice,
        noPrice: current.noPrice,
        message: `⏰ Market appears stale - no updates for ${staleMinutes} minutes`,
        details: {
          lastUpdateTs: current.lastUpdateTs,
          staleDurationMs: staleDuration,
          staleMinutes,
          method: 'lastUpdateTs',
        },
      };
    }

    return null;
  }

  // Method 2: Fallback - check if price hasn't changed over the stale window
  if (history.length < 2) {
    return null;
  }

  // Find the oldest snapshot within our history
  const oldest = history[0];
  const historySpan = current.ts - oldest.ts;

  // Only trigger if we have enough history to cover the stale period
  if (historySpan < config.staleMs) {
    return null;
  }

  // Calculate min/max prices across history
  let minYes = current.yesPrice;
  let maxYes = current.yesPrice;
  let minNo = current.noPrice;
  let maxNo = current.noPrice;

  for (const snap of history) {
    minYes = Math.min(minYes, snap.yesPrice);
    maxYes = Math.max(maxYes, snap.yesPrice);
    minNo = Math.min(minNo, snap.noPrice);
    maxNo = Math.max(maxNo, snap.noPrice);
  }

  // Check if price variance is within epsilon (effectively unchanged)
  const yesUnchanged = (maxYes - minYes) <= PRICE_EPSILON;
  const noUnchanged = (maxNo - minNo) <= PRICE_EPSILON;

  if (yesUnchanged && noUnchanged) {
    const staleMinutes = Math.round(historySpan / 60000);

    return {
      ruleId: RULE_ID,
      ruleName: RULE_NAME,
      marketId: current.marketId,
      title: current.title,
      slug: current.slug,
      url: current.url,
      ts: current.ts,
      yesPrice: current.yesPrice,
      noPrice: current.noPrice,
      message: `⏰ Market appears stale - price unchanged for ${staleMinutes} minutes`,
      details: {
        historySpanMs: historySpan,
        staleMinutes,
        method: 'price_unchanged',
        snapshotCount: history.length,
        priceVariance: {
          yes: maxYes - minYes,
          no: maxNo - minNo,
        },
      },
    };
  }

  return null;
}
