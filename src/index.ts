import { config } from './config.js';
import { polymarketClient } from './polymarket/client.js';
import { stateManager } from './state.js';
import { runRules, type AlertEvent } from './rules/index.js';
import { alertDeduper } from './alerts/dedupe.js';
import { getTelegramClient } from './alerts/telegram.js';
import { loadState, saveState } from './persistence.js';

// Prune inactive markets older than 1 hour
const PRUNE_INACTIVE_AGE_MS = 60 * 60 * 1000;
// Run cleanup every N polls
const CLEANUP_INTERVAL_POLLS = 20;

/**
 * Add jitter to avoid thundering herd
 */
function getJitteredInterval(baseMs: number): number {
  // Add up to 10% jitter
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
 * Main polling loop
 */
async function poll(): Promise<AlertEvent[]> {
  console.log(`[Poll] Fetching markets...`);

  const snapshots = await polymarketClient.fetchAllSnapshots({
    activeOnly: true,
    limit: 100,
    maxPages: 10,
  });

  console.log(`[Poll] Processing ${snapshots.length} active markets`);

  // Update state and collect alerts
  const allAlerts: AlertEvent[] = [];

  for (const snapshot of snapshots) {
    const history = stateManager.update(snapshot);
    const alerts = runRules(history);
    allAlerts.push(...alerts);
  }

  console.log(`[Poll] Generated ${allAlerts.length} raw alerts`);

  // Apply deduplication and rate limiting
  const filteredAlerts = alertDeduper.filter(allAlerts);
  console.log(`[Poll] After dedup: ${filteredAlerts.length} alerts to send`);

  return filteredAlerts;
}

/**
 * Send alerts via Telegram
 */
async function sendAlerts(alerts: AlertEvent[]): Promise<void> {
  if (alerts.length === 0) {
    return;
  }

  const telegram = getTelegramClient();
  await telegram.sendAlerts(alerts);
}

/**
 * Save state periodically (if enabled)
 */
let pollsSinceLastSave = 0;
const SAVE_INTERVAL_POLLS = 10; // Save every 10 polls

function maybeSaveState(): void {
  if (!config.persistState) {
    return;
  }

  pollsSinceLastSave++;

  if (pollsSinceLastSave >= SAVE_INTERVAL_POLLS) {
    saveState(stateManager.export(), alertDeduper.export());
    pollsSinceLastSave = 0;
  }
}

/**
 * Run periodic cleanup of stale data
 */
let pollsSinceLastCleanup = 0;

function maybeCleanup(): void {
  pollsSinceLastCleanup++;

  if (pollsSinceLastCleanup >= CLEANUP_INTERVAL_POLLS) {
    // Prune inactive markets from state
    const prunedMarkets = stateManager.pruneInactive(PRUNE_INACTIVE_AGE_MS);
    if (prunedMarkets > 0) {
      console.log(`[Cleanup] Pruned ${prunedMarkets} inactive markets from state`);
    }

    // Prune stale cooldown entries
    alertDeduper.pruneStale();

    pollsSinceLastCleanup = 0;
  }
}

/**
 * Load persisted state on startup
 */
function loadPersistedState(): void {
  if (!config.persistState) {
    return;
  }

  const state = loadState();
  if (state) {
    // Validate state size before importing
    const marketCount = Object.keys(state.markets).length;
    const cooldownCount = Object.keys(state.alertCooldowns).length;

    if (marketCount > 5000 || cooldownCount > 10000) {
      console.warn(
        `[Persistence] State file is very large (${marketCount} markets, ${cooldownCount} cooldowns), may impact performance`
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
  console.log('🔍 PolyScan - Polymarket Scanner');
  console.log('================================');
  console.log(`Poll interval: ${config.pollIntervalMs}ms`);
  console.log(`History size: ${config.historySize} snapshots`);
  console.log(`Alert cooldown: ${config.alertCooldownMs / 60000} minutes`);
  console.log(`Max alerts/min: ${config.maxAlertsPerMin}`);
  console.log(`Persistence: ${config.persistState ? 'enabled' : 'disabled'}`);
  console.log('');

  // Load persisted state
  loadPersistedState();

  // Test Telegram connection (no message sent)
  console.log('[Startup] Verifying Telegram credentials...');
  const telegram = getTelegramClient();
  const connected = await telegram.testConnection();

  if (!connected) {
    console.error('[Startup] Failed to connect to Telegram! Check your TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID');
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

      const alerts = await poll();
      await sendAlerts(alerts);
      maybeSaveState();
      maybeCleanup();

      const elapsed = Date.now() - startTime;
      const stats = alertDeduper.getStats();
      console.log(
        `[Loop] Poll #${pollCount} completed in ${elapsed}ms, tracking ${stateManager.size()} markets, ${stats.trackedMarkets} cooldowns`
      );
    } catch (error) {
      console.error(`[Loop] Poll #${pollCount} failed:`, error);
    }

    // Wait for next poll with jitter
    const waitTime = getJitteredInterval(config.pollIntervalMs);
    console.log(`[Loop] Waiting ${Math.round(waitTime / 1000)}s until next poll...`);
    console.log('');

    await sleep(waitTime);
  }
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n[Shutdown] Received SIGINT, saving state...');
  if (config.persistState) {
    saveState(stateManager.export(), alertDeduper.export());
  }
  console.log('[Shutdown] Goodbye!');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n[Shutdown] Received SIGTERM, saving state...');
  if (config.persistState) {
    saveState(stateManager.export(), alertDeduper.export());
  }
  console.log('[Shutdown] Goodbye!');
  process.exit(0);
});

// Run
main().catch(error => {
  console.error('[Fatal] Unhandled error:', error);
  process.exit(1);
});
