import { config } from './config.js';
import { polymarketClient } from './polymarket/client.js';
import { stateManager } from './state.js';
import { runRules, type AlertEvent } from './rules/index.js';
import { alertDeduper } from './alerts/dedupe.js';
import { digestBuffer, type DigestMessage } from './alerts/digest.js';
import { getTelegramClient } from './alerts/telegram.js';
import { loadState, saveState } from './persistence.js';
import { enrichAlerts, filterValidSnapshots, type EnrichedAlert } from './enrich/index.js';
import type { MarketSnapshot } from './polymarket/types.js';

// Prune inactive markets older than 1 hour
const PRUNE_INACTIVE_AGE_MS = 60 * 60 * 1000;
// Run cleanup every N polls
const CLEANUP_INTERVAL_POLLS = 20;

/**
 * Add jitter to avoid thundering herd
 */
function getJitteredInterval(baseMs: number): number {
  const jitter = Math.random() * baseMs * 0.1;
  return baseMs + jitter;
}

/**
 * Sleep for a given number of milliseconds
 */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * V2 Pipeline: Poll, run rules, enrich, classify, route to critical/digest
 *
 * FIX: recordSent() is now called AFTER successful delivery, not before
 */
async function pollV2(): Promise<{
  criticalAlerts: EnrichedAlert[];
  digestAlerts: EnrichedAlert[];
  totalRaw: number;
  totalAfterDedup: number;
}> {
  console.log(`[Poll] Fetching markets...`);

  const snapshots = await polymarketClient.fetchAllSnapshots({
    activeOnly: true,
    limit: 100,
    maxPages: 10,
  });

  console.log(`[Poll] Processing ${snapshots.length} active markets`);

  // Step 1-2: Update state and collect raw alerts with history
  const alertsWithHistory: Array<{ alert: AlertEvent; history: MarketSnapshot[] }> = [];

  for (const snapshot of snapshots) {
    const marketHistory = stateManager.update(snapshot);
    const alerts = runRules(marketHistory);

    // FIX: Filter to VALID snapshots only before enrichment
    // This prevents invalid snapshots (yesPrice=0) from causing fake jumps
    const validHistory = filterValidSnapshots(marketHistory.snapshots.toArray());

    // Attach filtered history to each alert for enrichment
    for (const alert of alerts) {
      alertsWithHistory.push({
        alert,
        history: validHistory,
      });
    }
  }

  const totalRaw = alertsWithHistory.length;
  console.log(`[Poll] Generated ${totalRaw} raw alerts`);

  // Step 3: Apply deduplication check BEFORE enrichment (but don't record yet!)
  const dedupedAlertsWithHistory = alertsWithHistory.filter(({ alert }) =>
    alertDeduper.shouldSend(alert)
  );

  const totalAfterDedup = dedupedAlertsWithHistory.length;
  console.log(`[Poll] After dedup: ${totalAfterDedup} alerts`);

  if (totalAfterDedup === 0) {
    return { criticalAlerts: [], digestAlerts: [], totalRaw, totalAfterDedup };
  }

  // Step 4: Enrich alerts with context, severity, investigation links
  const enrichedAlerts = enrichAlerts(dedupedAlertsWithHistory);

  // Step 5: Route by severity
  const criticalAlerts: EnrichedAlert[] = [];
  const digestAlerts: EnrichedAlert[] = [];

  for (const alert of enrichedAlerts) {
    if (alert.severity === 'critical' && config.criticalEnabled) {
      criticalAlerts.push(alert);
    } else if (config.digestEnabled) {
      digestAlerts.push(alert);
    }
  }

  console.log(
    `[Poll] Classified: ${criticalAlerts.length} critical, ${digestAlerts.length} digest`
  );

  return { criticalAlerts, digestAlerts, totalRaw, totalAfterDedup };
}

/**
 * Send critical alerts immediately
 * FIX: Record sent AFTER successful delivery
 */
async function sendCriticalAlerts(alerts: EnrichedAlert[]): Promise<void> {
  if (alerts.length === 0) return;

  const telegram = getTelegramClient();

  for (const alert of alerts) {
    const results = await telegram.sendCriticalAlert(alert);
    const success = results.every(r => r.success);

    // Only record as sent if Telegram delivery succeeded
    if (success) {
      alertDeduper.recordSent(alert);
    } else {
      console.warn(`[Telegram] Critical alert failed, NOT recording as sent: ${alert.title}`);
    }
  }
}

/**
 * Add alerts to digest buffer
 * NOTE: We record sent when digest is successfully flushed, not when buffered
 */
function bufferDigestAlerts(alerts: EnrichedAlert[]): void {
  for (const alert of alerts) {
    digestBuffer.add(alert);
  }
}

/**
 * Flush digest if window has elapsed
 */
async function maybeFlushDigest(): Promise<void> {
  const digest = digestBuffer.flushIfDue();
  if (digest) {
    await sendDigest(digest);
  }
}

/**
 * Force flush digest (for shutdown)
 */
async function forceFlushDigest(): Promise<void> {
  const digest = digestBuffer.flushNow();
  if (digest) {
    await sendDigest(digest);
  }
}

/**
 * Send a digest message
 * FIX: Record ALL digest alerts as sent AFTER successful delivery (including collapsed)
 */
async function sendDigest(digest: DigestMessage): Promise<void> {
  const telegram = getTelegramClient();
  const results = await telegram.sendDigest(digest);
  const success = results.every(r => r.success);

  // Only record digest alerts as sent if Telegram delivery succeeded
  // Use allAlerts to include collapsed alerts that weren't displayed
  if (success) {
    for (const alert of digest.allAlerts) {
      alertDeduper.recordSent(alert);
    }
  } else {
    console.warn(`[Telegram] Digest failed, NOT recording ${digest.totalAlerts} alerts as sent`);
  }
}

/**
 * Save state periodically (if enabled)
 */
let pollsSinceLastSave = 0;
const SAVE_INTERVAL_POLLS = 10;

function maybeSaveState(): void {
  if (!config.persistState) return;

  pollsSinceLastSave++;

  if (pollsSinceLastSave >= SAVE_INTERVAL_POLLS) {
    saveState(stateManager.export(), alertDeduper.export());
    pollsSinceLastSave = 0;
  }
}

/**
 * Run periodic cleanup
 */
let pollsSinceLastCleanup = 0;

function maybeCleanup(): void {
  pollsSinceLastCleanup++;

  if (pollsSinceLastCleanup >= CLEANUP_INTERVAL_POLLS) {
    const prunedMarkets = stateManager.pruneInactive(PRUNE_INACTIVE_AGE_MS);
    if (prunedMarkets > 0) {
      console.log(`[Cleanup] Pruned ${prunedMarkets} inactive markets`);
    }

    alertDeduper.pruneStale();
    pollsSinceLastCleanup = 0;
  }
}

/**
 * Load persisted state on startup
 */
function loadPersistedState(): void {
  if (!config.persistState) return;

  const state = loadState();
  if (state) {
    const marketCount = Object.keys(state.markets).length;
    const cooldownCount = Object.keys(state.alertCooldowns).length;

    if (marketCount > 5000 || cooldownCount > 10000) {
      console.warn(
        `[Persistence] Large state file (${marketCount} markets, ${cooldownCount} cooldowns)`
      );
    }

    stateManager.import(state.markets);
    alertDeduper.import(state.alertCooldowns);
  }
}

/**
 * Main entry point
 */
async function main(): Promise<void> {
  console.log('🔍 PolyScan V2 - Polymarket Scanner');
  console.log('===================================');
  console.log(`Poll interval: ${config.pollIntervalMs}ms`);
  console.log(`History size: ${config.historySize} snapshots`);
  console.log(`Alert cooldown: ${config.alertCooldownMs / 60000} minutes`);
  console.log(`Max alerts/min: ${config.maxAlertsPerMin}`);
  console.log(`Persistence: ${config.persistState ? 'enabled' : 'disabled'}`);
  console.log('');
  console.log('V2 Features:');
  console.log(`  Critical alerts: ${config.criticalEnabled ? 'enabled' : 'disabled'}`);
  console.log(`  Digest: ${config.digestEnabled ? 'enabled' : 'disabled'} (${config.digestWindowMs / 60000}min window)`);
  console.log(`  Critical thresholds: jump=${config.critPriceJumpAbs * 100}%, gap=${config.critYesNoGap * 100}%`);
  console.log('');

  // Load persisted state
  loadPersistedState();

  // Test Telegram connection
  console.log('[Startup] Verifying Telegram credentials...');
  const telegram = getTelegramClient();
  const connected = await telegram.testConnection();

  if (!connected) {
    console.error('[Startup] Failed to connect to Telegram!');
    process.exit(1);
  }

  console.log('[Startup] Telegram verified ✓');
  console.log('');

  // Main polling loop
  let pollCount = 0;

  while (true) {
    pollCount++;
    const startTime = Date.now();

    try {
      console.log(`[Loop] Poll #${pollCount} starting...`);

      // V2 Pipeline
      const { criticalAlerts, digestAlerts, totalRaw, totalAfterDedup } = await pollV2();

      // Step 6: Send critical alerts immediately (records sent on success)
      await sendCriticalAlerts(criticalAlerts);

      // Step 7: Buffer digest alerts (records sent when digest flushes)
      bufferDigestAlerts(digestAlerts);

      // Flush digest if window has elapsed (records sent on success)
      await maybeFlushDigest();

      // Step 8: Persist state and cleanup
      maybeSaveState();
      maybeCleanup();

      const elapsed = Date.now() - startTime;
      const stats = alertDeduper.getStats();
      const digestSize = digestBuffer.size();
      const digestTimeLeft = Math.round(digestBuffer.timeUntilFlush() / 1000);

      console.log(
        `[Loop] Poll #${pollCount} completed in ${elapsed}ms | ` +
        `Markets: ${stateManager.size()} | ` +
        `Alerts: ${totalRaw}→${totalAfterDedup} | ` +
        `Critical: ${criticalAlerts.length} | ` +
        `Digest buffer: ${digestSize} (flush in ${digestTimeLeft}s)`
      );
    } catch (error) {
      console.error(`[Loop] Poll #${pollCount} failed:`, error);
    }

    // Wait for next poll
    const waitTime = getJitteredInterval(config.pollIntervalMs);
    console.log(`[Loop] Waiting ${Math.round(waitTime / 1000)}s until next poll...`);
    console.log('');

    await sleep(waitTime);
  }
}

// Handle graceful shutdown
async function shutdown(signal: string): Promise<void> {
  console.log(`\n[Shutdown] Received ${signal}`);

  // Flush digest buffer
  console.log('[Shutdown] Flushing digest buffer...');
  await forceFlushDigest();

  // Save state
  if (config.persistState) {
    console.log('[Shutdown] Saving state...');
    saveState(stateManager.export(), alertDeduper.export());
  }

  console.log('[Shutdown] Goodbye!');
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Run
main().catch(error => {
  console.error('[Fatal] Unhandled error:', error);
  process.exit(1);
});
