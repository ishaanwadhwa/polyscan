import type { MarketSnapshot } from '../polymarket/types.js';
import type { AlertEvent, RuleConfig } from './types.js';

const RULE_ID = 'yesno_inconsistency';
const RULE_NAME = 'YES+NO Inconsistency';

/**
 * Detect when YES + NO prices don't sum to approximately 1
 *
 * Triggers when:
 * - Market is active AND
 * - abs((yesPrice + noPrice) - 1) >= YESNO_GAP (default 0.03)
 *
 * This can indicate:
 * - Arbitrage opportunities
 * - Fee/rounding anomalies
 * - Market inefficiencies
 */
export function detectYesNoInconsistency(
  current: MarketSnapshot,
  _previous: MarketSnapshot | undefined,
  _history: MarketSnapshot[],
  config: RuleConfig
): AlertEvent | null {
  // Only check active markets - inactive markets may have stale/locked prices
  if (!current.active) {
    return null;
  }

  const sum = current.yesPrice + current.noPrice;
  const gap = Math.abs(sum - 1);

  if (gap < config.yesNoGap) {
    return null;
  }

  const isOverpriced = sum > 1;
  const emoji = isOverpriced ? '⚠️' : '💰';
  const type = isOverpriced ? 'overpriced' : 'underpriced';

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
    message: `${emoji} YES (${(current.yesPrice * 100).toFixed(1)}%) + NO (${(current.noPrice * 100).toFixed(1)}%) = ${(sum * 100).toFixed(1)}% (${type} by ${(gap * 100).toFixed(2)}%)`,
    details: {
      yesPrice: current.yesPrice,
      noPrice: current.noPrice,
      sum,
      gap,
      isOverpriced,
    },
  };
}
