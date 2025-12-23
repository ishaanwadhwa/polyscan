import type { MarketSnapshot } from '../polymarket/types.js';
import type { AlertEvent, RuleConfig } from './types.js';

const RULE_ID = 'volume_spike';
const RULE_NAME = 'Volume Spike';

/**
 * Get volume values with consistent source selection
 * Prefers total volume (monotonic) over 24h volume (can roll down)
 */
function getVolumeValues(
  current: MarketSnapshot,
  previous: MarketSnapshot
): { currentVolume: number; previousVolume: number; volumeType: string } | null {
  // First try total volume (monotonic - always increases)
  if (current.volumeTotal !== undefined && previous.volumeTotal !== undefined) {
    return {
      currentVolume: current.volumeTotal,
      previousVolume: previous.volumeTotal,
      volumeType: 'total',
    };
  }

  // Fall back to 24h volume if total not available
  if (current.volume24h !== undefined && previous.volume24h !== undefined) {
    return {
      currentVolume: current.volume24h,
      previousVolume: previous.volume24h,
      volumeType: '24h',
    };
  }

  // Can't compare if sources are inconsistent or missing
  return null;
}

/**
 * Detect significant volume increases without corresponding price movement
 *
 * Triggers when:
 * - deltaVolume >= VOL_SPIKE (default $10k) AND
 * - abs(deltaYesPrice) <= VOL_SPIKE_PRICE_MAX_MOVE (default 0.01)
 *
 * This can indicate:
 * - Large orders being absorbed by the market
 * - Market makers adjusting positions
 * - Potential accumulation/distribution
 */
export function detectVolumeSpike(
  current: MarketSnapshot,
  previous: MarketSnapshot | undefined,
  _history: MarketSnapshot[],
  config: RuleConfig
): AlertEvent | null {
  if (!previous) {
    return null;
  }

  // Get consistent volume values
  const volumes = getVolumeValues(current, previous);
  if (!volumes) {
    return null;
  }

  const { currentVolume, previousVolume, volumeType } = volumes;

  // Calculate volume delta
  const volumeDelta = currentVolume - previousVolume;

  // Skip if volume decreased or unchanged
  // For total volume this shouldn't happen, but for 24h it can
  if (volumeDelta <= 0) {
    return null;
  }

  // Check if volume spike threshold met
  if (volumeDelta < config.volSpike) {
    return null;
  }

  // Check if price movement is minimal
  const priceDelta = Math.abs(current.yesPrice - previous.yesPrice);

  if (priceDelta > config.volSpikePriceMaxMove) {
    return null;
  }

  const volumeDisplay =
    volumeDelta >= 1000 ? `$${(volumeDelta / 1000).toFixed(1)}k` : `$${volumeDelta.toFixed(0)}`;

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
    message: `📊 Volume spike of ${volumeDisplay} with minimal price movement (±${(priceDelta * 100).toFixed(2)}%)`,
    details: {
      volumeDelta,
      previousVolume,
      currentVolume,
      priceDelta,
      previousYesPrice: previous.yesPrice,
      currentYesPrice: current.yesPrice,
      volumeType,
    },
  };
}
