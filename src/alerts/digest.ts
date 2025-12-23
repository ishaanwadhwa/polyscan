import type { AlertEvent } from '../rules/types.js';
import type { AlertContext, EnrichedAlert, PollStats } from '../enrich/types.js';
import { config } from '../config.js';

/**
 * Digest item with scoring
 */
export interface DigestItem {
  alert: EnrichedAlert;
  score: number;
}

/**
 * Event group in a digest (grouped by slug)
 */
export interface DigestEventGroup {
  slug: string;
  title: string; // Use first market title as event title
  items: DigestItem[];
  totalItems: number;
  collapsedCount: number;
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
  private repeatCounts: Map<string, number> = new Map(); // Track repeats for scoring

  /**
   * Add an alert to the digest buffer
   */
  add(alert: EnrichedAlert): void {
    this.items.push(alert);

    // Track repeat triggers (market + rule)
    const key = `${alert.marketId}:${alert.ruleId}`;
    const count = this.repeatCounts.get(key) ?? 0;
    this.repeatCounts.set(key, count + 1);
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
    this.repeatCounts.clear();
    this.windowStartMs = now;

    return message;
  }

  /**
   * Build digest message from current buffer
   */
  private buildDigestMessage(now: number): DigestMessage {
    // Group by slug
    const groupsBySlug = new Map<string, EnrichedAlert[]>();

    for (const alert of this.items) {
      const group = groupsBySlug.get(alert.slug) ?? [];
      group.push(alert);
      groupsBySlug.set(alert.slug, group);
    }

    // Build event groups with scoring and limits
    const eventGroups: DigestEventGroup[] = [];

    for (const [slug, alerts] of groupsBySlug) {
      // Sort by digest score descending
      const sorted = [...alerts].sort((a, b) => b.digestScore - a.digestScore);

      // Take top N items
      const topItems = sorted.slice(0, config.digestMaxItemsPerEvent);
      const collapsedCount = sorted.length - topItems.length;

      // Add repeat bonus to scores
      const items: DigestItem[] = topItems.map(alert => {
        const key = `${alert.marketId}:${alert.ruleId}`;
        const repeatCount = this.repeatCounts.get(key) ?? 1;
        const repeatBonus = repeatCount > 1 ? 1 : 0;
        return {
          alert,
          score: alert.digestScore + repeatBonus,
        };
      });

      eventGroups.push({
        slug,
        title: alerts[0].title.split('?')[0].trim(), // Use first part as event title
        items,
        totalItems: sorted.length,
        collapsedCount,
      });
    }

    // Sort event groups by total score (sum of item scores)
    eventGroups.sort((a, b) => {
      const scoreA = a.items.reduce((sum, i) => sum + i.score, 0);
      const scoreB = b.items.reduce((sum, i) => sum + i.score, 0);
      return scoreB - scoreA;
    });

    // Limit total events
    const limitedGroups = eventGroups.slice(0, config.digestMaxEvents);

    return {
      windowStartMs: this.windowStartMs,
      windowEndMs: now,
      eventGroups: limitedGroups,
      totalAlerts: this.items.length,
      totalEvents: groupsBySlug.size,
      // Include all buffered alerts for proper dedup recording (including collapsed)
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

