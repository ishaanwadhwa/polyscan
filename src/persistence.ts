import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MarketSnapshot } from './polymarket/types.js';
import { config } from './config.js';

// Maximum file size to load (10MB)
const MAX_STATE_FILE_SIZE = 10 * 1024 * 1024;
// Maximum markets to load
const MAX_MARKETS = 5000;
// Maximum snapshots per market
const MAX_SNAPSHOTS_PER_MARKET = 100;
// Maximum cooldown entries
const MAX_COOLDOWNS = 10000;

export interface PersistedState {
  version: number;
  savedAt: number;
  markets: Record<string, MarketSnapshot[]>;
  alertCooldowns: Record<string, number>;
}

/**
 * Validate a market snapshot has required fields
 */
function isValidSnapshot(snap: unknown): snap is MarketSnapshot {
  if (!snap || typeof snap !== 'object') return false;
  const s = snap as Record<string, unknown>;
  return (
    typeof s.marketId === 'string' &&
    typeof s.slug === 'string' &&
    typeof s.title === 'string' &&
    typeof s.url === 'string' &&
    typeof s.ts === 'number' &&
    typeof s.yesPrice === 'number' &&
    typeof s.noPrice === 'number' &&
    typeof s.active === 'boolean' &&
    typeof s.valid === 'boolean'
  );
}

/**
 * Validate and sanitize loaded state
 * Returns null if state is invalid or too large
 */
function validateState(raw: unknown): PersistedState | null {
  if (!raw || typeof raw !== 'object') {
    console.error('[Persistence] State is not an object');
    return null;
  }

  const state = raw as Record<string, unknown>;

  // Check version
  if (state.version !== 1) {
    console.warn(`[Persistence] Unknown state version: ${state.version}, ignoring`);
    return null;
  }

  // Check savedAt
  if (typeof state.savedAt !== 'number') {
    console.error('[Persistence] Invalid savedAt timestamp');
    return null;
  }

  // Validate markets
  if (!state.markets || typeof state.markets !== 'object') {
    console.error('[Persistence] Invalid markets object');
    return null;
  }

  const markets: Record<string, MarketSnapshot[]> = {};
  const marketEntries = Object.entries(state.markets as Record<string, unknown>);

  if (marketEntries.length > MAX_MARKETS) {
    console.warn(`[Persistence] Too many markets (${marketEntries.length}), limiting to ${MAX_MARKETS}`);
  }

  let totalSnapshots = 0;
  for (const [marketId, snapshots] of marketEntries.slice(0, MAX_MARKETS)) {
    if (!Array.isArray(snapshots)) {
      continue;
    }

    // Validate and limit snapshots per market
    const validSnapshots: MarketSnapshot[] = [];
    for (const snap of snapshots.slice(0, MAX_SNAPSHOTS_PER_MARKET)) {
      if (isValidSnapshot(snap)) {
        validSnapshots.push(snap);
        totalSnapshots++;
      }
    }

    if (validSnapshots.length > 0) {
      markets[marketId] = validSnapshots;
    }
  }

  // Validate cooldowns
  if (!state.alertCooldowns || typeof state.alertCooldowns !== 'object') {
    console.error('[Persistence] Invalid alertCooldowns object');
    return null;
  }

  const alertCooldowns: Record<string, number> = {};
  const cooldownEntries = Object.entries(state.alertCooldowns as Record<string, unknown>);

  if (cooldownEntries.length > MAX_COOLDOWNS) {
    console.warn(`[Persistence] Too many cooldowns (${cooldownEntries.length}), limiting to ${MAX_COOLDOWNS}`);
  }

  for (const [key, time] of cooldownEntries.slice(0, MAX_COOLDOWNS)) {
    if (typeof time === 'number' && time > 0) {
      alertCooldowns[key] = time;
    }
  }

  console.log(
    `[Persistence] Validated state: ${Object.keys(markets).length} markets, ${totalSnapshots} snapshots, ${Object.keys(alertCooldowns).length} cooldowns`
  );

  return {
    version: 1,
    savedAt: state.savedAt,
    markets,
    alertCooldowns,
  };
}

/**
 * Save state to disk
 */
export function saveState(
  markets: Record<string, MarketSnapshot[]>,
  alertCooldowns: Record<string, number>
): void {
  const state: PersistedState = {
    version: 1,
    savedAt: Date.now(),
    markets,
    alertCooldowns,
  };

  const statePath = config.statePath;
  const dir = dirname(statePath);
  
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  writeFileSync(statePath, JSON.stringify(state, null, 2));
  console.log(`[Persistence] Saved state to ${statePath}: ${Object.keys(markets).length} markets`);
}

/**
 * Load state from disk
 */
export function loadState(): PersistedState | null {
  const statePath = config.statePath;

  if (!existsSync(statePath)) {
    console.log(`[Persistence] No saved state found at ${statePath}`);
    return null;
  }

  try {
    // Check file size before reading
    const stats = statSync(statePath);
    if (stats.size > MAX_STATE_FILE_SIZE) {
      console.error(
        `[Persistence] State file too large: ${Math.round(stats.size / 1024 / 1024)}MB (max ${MAX_STATE_FILE_SIZE / 1024 / 1024}MB)`
      );
      return null;
    }

    const data = readFileSync(statePath, 'utf-8');
    const raw = JSON.parse(data);

    // Validate and sanitize
    const state = validateState(raw);
    if (!state) {
      return null;
    }

    const age = Date.now() - state.savedAt;
    const ageMinutes = Math.round(age / 60000);
    console.log(
      `[Persistence] Loaded state from ${ageMinutes} minutes ago: ${Object.keys(state.markets).length} markets`
    );

    return state;
  } catch (error) {
    console.error('[Persistence] Failed to load state:', error);
    return null;
  }
}
