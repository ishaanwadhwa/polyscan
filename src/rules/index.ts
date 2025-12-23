import type { MarketSnapshot } from '../polymarket/types.js';
import type { MarketHistory } from '../state.js';
import type { AlertEvent, RuleConfig } from './types.js';
import { config as appConfig } from '../config.js';

import { detectPriceJump } from './priceJump.js';
import { detectStaleMarket } from './staleMarket.js';
import { detectYesNoInconsistency } from './yesNoInconsistency.js';
import { detectVolumeSpike } from './volumeSpike.js';

export type { AlertEvent, RuleConfig } from './types.js';

/**
 * All registered rule detectors
 */
const RULES = [
  detectPriceJump,
  detectStaleMarket,
  detectYesNoInconsistency,
  detectVolumeSpike,
] as const;

/**
 * Get rule configuration from app config
 */
function getRuleConfig(): RuleConfig {
  return {
    priceJumpAbs: appConfig.priceJumpAbs,
    priceJumpPct: appConfig.priceJumpPct,
    staleMs: appConfig.staleMs,
    yesNoGap: appConfig.yesNoGap,
    volSpike: appConfig.volSpike,
    volSpikePriceMaxMove: appConfig.volSpikePriceMaxMove,
  };
}

/**
 * Validate that a snapshot has valid data for rule processing
 */
function isValidSnapshot(snapshot: MarketSnapshot): boolean {
  // Must be marked as valid (price parsing succeeded)
  if (!snapshot.valid) {
    return false;
  }

  // Prices must be in valid range [0, 1]
  if (snapshot.yesPrice < 0 || snapshot.yesPrice > 1) {
    return false;
  }
  if (snapshot.noPrice < 0 || snapshot.noPrice > 1) {
    return false;
  }

  return true;
}

/**
 * Run all rule detectors on a market history and collect alerts
 */
export function runRules(history: MarketHistory): AlertEvent[] {
  const alerts: AlertEvent[] = [];
  const snapshots = history.snapshots.toArray();
  const current = history.snapshots.latest();
  const previous = history.snapshots.previous();

  if (!current) {
    return alerts;
  }

  // Validate current snapshot before running rules
  if (!isValidSnapshot(current)) {
    return alerts;
  }

  // Filter history to only valid snapshots for rules that need it
  const validSnapshots = snapshots.filter(isValidSnapshot);

  // Get valid previous snapshot (might be different from immediate previous if that was invalid)
  const validPrevious = previous && isValidSnapshot(previous) ? previous : undefined;

  const ruleConfig = getRuleConfig();

  for (const detector of RULES) {
    try {
      const alert = detector(current, validPrevious, validSnapshots, ruleConfig);
      if (alert) {
        alerts.push(alert);
      }
    } catch (error) {
      console.error(`[Rules] Error in detector:`, error);
    }
  }

  return alerts;
}

/**
 * Run all rule detectors on multiple market histories
 */
export function runRulesOnAll(histories: MarketHistory[]): AlertEvent[] {
  const allAlerts: AlertEvent[] = [];

  for (const history of histories) {
    const alerts = runRules(history);
    allAlerts.push(...alerts);
  }

  return allAlerts;
}
