import type { MarketSnapshot } from '../polymarket/types.js';
import type { AlertEvent, RuleConfig } from './types.js';

const RULE_ID = 'price_jump';
const RULE_NAME = 'Price Jump';

/**
 * Detect significant price jumps between consecutive snapshots
 * 
 * Triggers when:
 * - Absolute price change >= PRICE_JUMP_ABS (default 0.07) OR
 * - Percentage price change >= PRICE_JUMP_PCT (default 35%)
 */
export function detectPriceJump(
  current: MarketSnapshot,
  previous: MarketSnapshot | undefined,
  _history: MarketSnapshot[],
  config: RuleConfig
): AlertEvent | null {
  if (!previous) {
    return null;
  }

  const priceDiff = current.yesPrice - previous.yesPrice;
  const absDiff = Math.abs(priceDiff);
  
  // Avoid division by zero, use minimum baseline of 0.01
  const baseline = Math.max(previous.yesPrice, 0.01);
  const pctChange = absDiff / baseline;

  const absTriggered = absDiff >= config.priceJumpAbs;
  const pctTriggered = pctChange >= config.priceJumpPct;

  if (!absTriggered && !pctTriggered) {
    return null;
  }

  const direction = priceDiff > 0 ? '📈' : '📉';
  const pctDisplay = (pctChange * 100).toFixed(1);
  const trigger = absTriggered && pctTriggered 
    ? 'abs + pct' 
    : absTriggered 
      ? 'absolute' 
      : 'percentage';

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
    message: `${direction} YES price moved from ${(previous.yesPrice * 100).toFixed(1)}% to ${(current.yesPrice * 100).toFixed(1)}% (${priceDiff > 0 ? '+' : ''}${pctDisplay}%, trigger: ${trigger})`,
    details: {
      previousYesPrice: previous.yesPrice,
      currentYesPrice: current.yesPrice,
      absoluteDiff: absDiff,
      percentageChange: pctChange,
      absTriggered,
      pctTriggered,
    },
  };
}

