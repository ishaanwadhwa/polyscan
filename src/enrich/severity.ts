import type { AlertEvent } from '../rules/types.js';
import type { MarketSnapshot } from '../polymarket/types.js';
import type { AlertContext, PollStats, Severity } from './types.js';
import { config } from '../config.js';
import { getSnapshotNSecondsAgo } from './context.js';

/**
 * Check C1: Huge price jump (>= 15% absolute)
 */
function checkHugeJump(context: AlertContext): boolean {
  return Math.abs(context.price.deltaYesAbs) >= config.critPriceJumpAbs;
}

/**
 * Check C2: Jump + Volume (>= 7% AND >= $25k volume)
 */
function checkJumpWithVolume(context: AlertContext): boolean {
  const priceOk = Math.abs(context.price.deltaYesAbs) >= config.critJumpWithVolPriceAbs;
  const volumeOk = context.volume.deltaVolume >= config.critJumpWithVolMinVol;
  return priceOk && volumeOk;
}

/**
 * Check C3: Extreme YES+NO gap with liquidity
 */
function checkExtremeGap(alert: AlertEvent, context: AlertContext): boolean {
  // Check if this is a YES+NO inconsistency alert
  if (alert.ruleId !== 'yesno_inconsistency') return false;

  const gap = Math.abs(alert.yesPrice + alert.noPrice - 1);
  const gapOk = gap >= config.critYesNoGap;

  // Check volume
  const volumeOk =
    context.volume.volumeNow !== null &&
    context.volume.volumeNow >= config.critYesNoMinTotalVol;

  return gapOk && volumeOk;
}

/**
 * Check C4: Event shock (multiple markets in same slug triggering)
 */
function checkEventShock(alert: AlertEvent, pollStats: PollStats): boolean {
  const alertsInSlug = pollStats.alertsBySlug.get(alert.slug) ?? 0;
  return alertsInSlug >= config.critEventShockCount;
}

/**
 * Check C5: Sustained move over ~60 seconds
 */
function checkSustainedMove(
  alert: AlertEvent,
  history: MarketSnapshot[]
): boolean {
  // Get snapshot from ~60 seconds ago (4 polls at 15s)
  const snapshot60sAgo = getSnapshotNSecondsAgo(history, 60, 10000);
  if (!snapshot60sAgo) return false;

  const current = history[history.length - 1];
  if (!current) return false;

  const move = Math.abs(current.yesPrice - snapshot60sAgo.yesPrice);
  return move >= config.critSustainedMoveAbs60s;
}

/**
 * Classify alert severity as critical or digest
 *
 * Critical triggers (any one is sufficient):
 * - C1: Huge jump (>= 15% absolute)
 * - C2: Jump + volume (>= 7% AND >= $25k)
 * - C3: Extreme YES+NO gap (>= 8%) with liquidity (>= $5k volume)
 * - C4: Event shock (>= 2 markets in same slug)
 * - C5: Sustained move (>= 10% over 60s)
 */
export function classifySeverity(
  alert: AlertEvent,
  context: AlertContext,
  history: MarketSnapshot[],
  pollStats: PollStats
): { severity: Severity; criticalReasons: string[] } {
  const criticalReasons: string[] = [];

  // C1: Huge jump
  if (checkHugeJump(context)) {
    criticalReasons.push(
      `C1: Huge price jump (${(Math.abs(context.price.deltaYesAbs) * 100).toFixed(1)}%)`
    );
  }

  // C2: Jump + Volume
  if (checkJumpWithVolume(context)) {
    criticalReasons.push(
      `C2: Price jump + volume ($${Math.round(context.volume.deltaVolume).toLocaleString()})`
    );
  }

  // C3: Extreme gap
  if (checkExtremeGap(alert, context)) {
    const gap = Math.abs(alert.yesPrice + alert.noPrice - 1);
    criticalReasons.push(`C3: Extreme gap (${(gap * 100).toFixed(1)}%)`);
  }

  // C4: Event shock
  if (checkEventShock(alert, pollStats)) {
    const count = pollStats.alertsBySlug.get(alert.slug) ?? 0;
    criticalReasons.push(`C4: Event shock (${count} markets)`);
  }

  // C5: Sustained move
  if (checkSustainedMove(alert, history)) {
    criticalReasons.push(`C5: Sustained move over 60s`);
  }

  const severity: Severity = criticalReasons.length > 0 ? 'critical' : 'digest';

  return { severity, criticalReasons };
}

