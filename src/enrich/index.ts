import type { AlertEvent } from '../rules/types.js';
import type { MarketSnapshot } from '../polymarket/types.js';
import type { EnrichedAlert, PollStats } from './types.js';
import { buildAlertContext, computePollStats } from './context.js';
import { classifySeverity } from './severity.js';
import { buildInvestigationLinks } from './investigation.js';
import { computeDigestScore } from '../alerts/digest.js';

export type { EnrichedAlert, PollStats, AlertContext, Severity } from './types.js';
export { computePollStats, getSnapshotNSecondsAgo, filterValidSnapshots } from './context.js';
export { buildInvestigationLinks, formatInvestigationLinksHtml } from './investigation.js';

/**
 * Enrich a single alert with context, severity, and investigation links
 */
export function enrichAlert(
  alert: AlertEvent,
  history: MarketSnapshot[],
  pollStats: PollStats
): EnrichedAlert {
  // Build context from history
  const context = buildAlertContext(alert, history, pollStats);

  // Classify severity
  const { severity, criticalReasons } = classifySeverity(
    alert,
    context,
    history,
    pollStats
  );

  // Build investigation links
  const investigation = buildInvestigationLinks(alert.title, alert.slug, alert.url);

  // Compute digest score
  const digestScore = computeDigestScore(alert, context, pollStats);

  // Create enriched alert
  const enriched: EnrichedAlert = {
    ...alert,
    context,
    severity,
    investigation,
    digestScore,
    // Add critical reasons to details
    details: {
      ...alert.details,
      criticalReasons,
    },
  };

  return enriched;
}

/**
 * Enrich multiple alerts with poll-wide statistics
 */
export function enrichAlerts(
  alertsWithHistory: Array<{ alert: AlertEvent; history: MarketSnapshot[] }>
): EnrichedAlert[] {
  // First compute poll-wide stats
  const pollStats = computePollStats(alertsWithHistory);

  // Then enrich each alert
  return alertsWithHistory.map(({ alert, history }) =>
    enrichAlert(alert, history, pollStats)
  );
}

