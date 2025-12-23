import type { AlertEvent } from '../rules/types.js';
import { config } from '../config.js';

/**
 * Key for deduplication: marketId + ruleId
 */
function getDedupeKey(alert: AlertEvent): string {
  return `${alert.marketId}:${alert.ruleId}`;
}

/**
 * Simple token bucket for global rate limiting
 */
class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private readonly maxTokens: number;
  private readonly refillRate: number; // tokens per ms

  constructor(maxTokens: number, refillRatePerMinute: number) {
    this.maxTokens = maxTokens;
    this.tokens = maxTokens;
    this.lastRefill = Date.now();
    this.refillRate = refillRatePerMinute / 60000;
  }

  /**
   * Try to consume a token. Returns true if successful.
   */
  tryConsume(): boolean {
    this.refill();

    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }

    return false;
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    const newTokens = elapsed * this.refillRate;

    this.tokens = Math.min(this.maxTokens, this.tokens + newTokens);
    this.lastRefill = now;
  }

  /**
   * Get current token count (for debugging)
   */
  getTokens(): number {
    this.refill();
    return this.tokens;
  }
}

// Minimum TTL: 2 hours
const MIN_COOLDOWN_TTL_MS = 2 * 60 * 60 * 1000;
// Max entries to prevent unbounded growth
const MAX_COOLDOWN_ENTRIES = 10000;

/**
 * Calculate TTL that's always >= cooldown to prevent premature entry deletion
 */
function calculateTTL(cooldownMs: number): number {
  // TTL should be at least 2x the cooldown to ensure entries aren't pruned
  // before the cooldown expires, with a minimum of 2 hours
  return Math.max(MIN_COOLDOWN_TTL_MS, cooldownMs * 2);
}

/**
 * Alert deduplication and rate limiting manager
 */
export class AlertDeduper {
  private lastAlertTime: Map<string, number> = new Map();
  private rateLimiter: TokenBucket;
  private readonly cooldownMs: number;
  private readonly ttlMs: number;

  constructor(
    cooldownMs: number = config.alertCooldownMs,
    maxAlertsPerMin: number = config.maxAlertsPerMin
  ) {
    this.cooldownMs = cooldownMs;
    this.rateLimiter = new TokenBucket(maxAlertsPerMin, maxAlertsPerMin);
    // TTL is dynamically calculated to always be >= cooldown
    this.ttlMs = calculateTTL(cooldownMs);
  }

  /**
   * Check if an alert should be sent (passes cooldown and rate limit)
   */
  shouldSend(alert: AlertEvent): boolean {
    const key = getDedupeKey(alert);
    const now = Date.now();

    // Check per-market per-rule cooldown
    const lastTime = this.lastAlertTime.get(key);
    if (lastTime && now - lastTime < this.cooldownMs) {
      return false;
    }

    // Check global rate limit
    if (!this.rateLimiter.tryConsume()) {
      console.warn(`[Dedupe] Rate limit hit, dropping alert for ${alert.title}`);
      return false;
    }

    return true;
  }

  /**
   * Record that an alert was sent
   */
  recordSent(alert: AlertEvent): void {
    const key = getDedupeKey(alert);
    this.lastAlertTime.set(key, Date.now());
  }

  /**
   * Filter alerts through deduplication and rate limiting
   */
  filter(alerts: AlertEvent[]): AlertEvent[] {
    const passed: AlertEvent[] = [];

    for (const alert of alerts) {
      if (this.shouldSend(alert)) {
        passed.push(alert);
        this.recordSent(alert);
      }
    }

    return passed;
  }

  /**
   * Remove stale cooldown entries that are older than TTL
   * Returns number of entries removed
   */
  pruneStale(): number {
    const now = Date.now();
    let pruned = 0;

    for (const [key, time] of this.lastAlertTime.entries()) {
      if (now - time > this.ttlMs) {
        this.lastAlertTime.delete(key);
        pruned++;
      }
    }

    if (pruned > 0) {
      console.log(`[Dedupe] Pruned ${pruned} stale cooldown entries`);
    }

    return pruned;
  }

  /**
   * Get stats for debugging
   */
  getStats(): { trackedMarkets: number; availableTokens: number } {
    return {
      trackedMarkets: this.lastAlertTime.size,
      availableTokens: this.rateLimiter.getTokens(),
    };
  }

  /**
   * Clear all cooldown state
   */
  clear(): void {
    this.lastAlertTime.clear();
  }

  /**
   * Export cooldown state for persistence
   */
  export(): Record<string, number> {
    const result: Record<string, number> = {};
    for (const [key, time] of this.lastAlertTime.entries()) {
      result[key] = time;
    }
    return result;
  }

  /**
   * Import cooldown state from persistence
   * Validates size and filters out stale entries
   */
  import(data: Record<string, number>): void {
    const now = Date.now();
    const entries = Object.entries(data);

    // Warn if importing too many entries
    if (entries.length > MAX_COOLDOWN_ENTRIES) {
      console.warn(
        `[Dedupe] Imported state has ${entries.length} entries, limiting to ${MAX_COOLDOWN_ENTRIES}`
      );
    }

    let imported = 0;
    let skipped = 0;

    for (const [key, time] of entries) {
      // Skip if we've hit the limit
      if (imported >= MAX_COOLDOWN_ENTRIES) {
        skipped++;
        continue;
      }

      // Skip stale entries (older than TTL)
      if (now - time > this.ttlMs) {
        skipped++;
        continue;
      }

      this.lastAlertTime.set(key, time);
      imported++;
    }

    if (skipped > 0) {
      console.log(`[Dedupe] Imported ${imported} cooldowns, skipped ${skipped} stale/excess`);
    }
  }
}

// Singleton instance
export const alertDeduper = new AlertDeduper();
