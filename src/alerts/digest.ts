import type { AlertEvent } from '../rules/types.js';
import type { AlertContext, EnrichedAlert, PollStats } from '../enrich/types.js';
import { config } from '../config.js';

/**
 * Aggregated alerts per rule within an event
 * Collapses duplicate alerts for the same rule into a single line
 */
export interface DigestRuleAggregate {
  ruleId: string;
  ruleName: string;
  count: number; // Number of alerts for this rule in the window
  best: EnrichedAlert; // Highest scoring alert (used for display/link)
  score: number; // Aggregate score
}

/**
 * Event group in a digest (grouped by slug)
 * Items are now rule aggregates, not individual alerts
 */
export interface DigestEventGroup {
  slug: string;
  title: string;
  items: DigestRuleAggregate[]; // Aggregated by ruleId
  totalRules: number; // Total unique rules
  collapsedRuleCount: number; // Rules not shown due to limit
  totalAlertCount: number; // Total alerts in this event
}

/**
 * Complete digest message ready for formatting
 */
export interface DigestMessage {
  windowStartMs: number;
  windowEndMs: number;
  eventGroups: DigestEventGroup[];
  totalAlerts: number;
  totalEvents: number;
  // All alerts that were in the buffer (for recording as sent, including collapsed)
  allAlerts: EnrichedAlert[];
}

/**
 * Compute digest score for an alert
 * Higher score = more important in digest
 */
export function computeDigestScore(
  alert: AlertEvent,
  context: AlertContext,
  pollStats: PollStats
): number {
  let score = 0;

  // +3 for price jump rule
  if (alert.ruleId === 'price_jump') {
    score += 3;
  }

  // +2 for volume spike
  if (alert.ruleId === 'volume_spike') {
    score += 2;
  }

  // +2 for YES+NO inconsistency
  if (alert.ruleId === 'yesno_inconsistency') {
    score += 2;
  }

  // +1 for stale market
  if (alert.ruleId === 'stale_market') {
    score += 1;
  }

  // +1 if volume delta is top 5%
  if (context.relative.volumeDeltaRank === 'top1' || context.relative.volumeDeltaRank === 'top5') {
    score += 1;
  }

  // +1 if price move is top 5%
  if (context.relative.priceMoveRank === 'top1' || context.relative.priceMoveRank === 'top5') {
    score += 1;
  }

  // Bonus for larger price moves (scaled)
  const priceMove = Math.abs(context.price.deltaYesAbs);
  if (priceMove >= 0.10) score += 2;
  else if (priceMove >= 0.05) score += 1;

  return score;
}

/**
 * In-memory digest buffer
 */
export class DigestBuffer {
  private items: EnrichedAlert[] = [];
  private windowStartMs: number = Date.now();

  /**
   * Add an alert to the digest buffer
   */
  add(alert: EnrichedAlert): void {
    this.items.push(alert);
  }

  /**
   * Get number of items in buffer
   */
  size(): number {
    return this.items.length;
  }

  /**
   * Check if digest window has elapsed and should be flushed
   */
  isDue(now: number = Date.now()): boolean {
    return now - this.windowStartMs >= config.digestWindowMs;
  }

  /**
   * Flush the buffer if window has elapsed
   * Returns digest message or null if not due yet
   */
  flushIfDue(now: number = Date.now()): DigestMessage | null {
    if (!this.isDue(now)) {
      return null;
    }
    return this.flushNow(now);
  }

  /**
   * Force flush the buffer immediately
   * Returns digest message or null if empty
   */
  flushNow(now: number = Date.now()): DigestMessage | null {
    if (this.items.length === 0) {
      // Reset window even if empty
      this.windowStartMs = now;
      return null;
    }

    const message = this.buildDigestMessage(now);

    // Reset buffer
    this.items = [];
    this.windowStartMs = now;

    return message;
  }

  /**
   * Build digest message from current buffer
   * V2.1: Aggregate by (slug, ruleId) to collapse duplicates
   */
  private buildDigestMessage(now: number): DigestMessage {
    // Group by slug first
    const groupsBySlug = new Map<string, EnrichedAlert[]>();

    for (const alert of this.items) {
      const group = groupsBySlug.get(alert.slug) ?? [];
      group.push(alert);
      groupsBySlug.set(alert.slug, group);
    }

    // Build event groups with rule aggregation
    const eventGroups: DigestEventGroup[] = [];

    for (const [slug, alerts] of groupsBySlug) {
      // Aggregate by ruleId within this event
      const byRule = new Map<string, EnrichedAlert[]>();

      for (const alert of alerts) {
        const ruleAlerts = byRule.get(alert.ruleId) ?? [];
        ruleAlerts.push(alert);
        byRule.set(alert.ruleId, ruleAlerts);
      }

      // Build rule aggregates
      const aggregates: DigestRuleAggregate[] = [];

      for (const [ruleId, ruleAlerts] of byRule) {
        // Find best alert (highest digest score)
        const sorted = [...ruleAlerts].sort((a, b) => b.digestScore - a.digestScore);
        const best = sorted[0];

        // Aggregate score: best score + bonus for count
        const countBonus = ruleAlerts.length > 1 ? Math.min(ruleAlerts.length - 1, 3) : 0;
        const score = best.digestScore + countBonus;

        aggregates.push({
          ruleId,
          ruleName: best.ruleName,
          count: ruleAlerts.length,
          best,
          score,
        });
      }

      // Sort aggregates by score descending, tie-break by count
      aggregates.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return b.count - a.count;
      });

      // Apply limit (to aggregates, not individual alerts)
      const topAggregates = aggregates.slice(0, config.digestMaxItemsPerEvent);
      const collapsedRuleCount = aggregates.length - topAggregates.length;

      // Determine event title (prefer the best scoring alert's title)
      const bestOverall = alerts.reduce((a, b) => (b.digestScore > a.digestScore ? b : a));
      const title = bestOverall.title.split('?')[0].trim();

      eventGroups.push({
        slug,
        title,
        items: topAggregates,
        totalRules: aggregates.length,
        collapsedRuleCount,
        totalAlertCount: alerts.length,
      });
    }

    // Sort event groups by weighted score: max*2 + sum
    // This ensures "one huge move" wins over many medium items
    eventGroups.sort((a, b) => {
      const maxA = Math.max(...a.items.map(i => i.score), 0);
      const sumA = a.items.reduce((sum, i) => sum + i.score, 0);
      const maxB = Math.max(...b.items.map(i => i.score), 0);
      const sumB = b.items.reduce((sum, i) => sum + i.score, 0);
      const weightedA = maxA * 2 + sumA;
      const weightedB = maxB * 2 + sumB;
      return weightedB - weightedA;
    });

    // Limit total events
    const limitedGroups = eventGroups.slice(0, config.digestMaxEvents);

    return {
      windowStartMs: this.windowStartMs,
      windowEndMs: now,
      eventGroups: limitedGroups,
      totalAlerts: this.items.length,
      totalEvents: groupsBySlug.size,
      // Include ALL buffered alerts for proper dedup recording
      allAlerts: [...this.items],
    };
  }

  /**
   * Get time until next flush (ms)
   */
  timeUntilFlush(now: number = Date.now()): number {
    const elapsed = now - this.windowStartMs;
    return Math.max(0, config.digestWindowMs - elapsed);
  }
}

// Singleton instance
export const digestBuffer = new DigestBuffer();
