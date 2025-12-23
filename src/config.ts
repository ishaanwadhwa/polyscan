import 'dotenv/config';
import { resolve } from 'node:path';

export interface Config {
  // Telegram
  telegramBotToken: string;
  telegramChatIds: string[]; // Supports multiple chat IDs (comma-separated in env)

  // Polling
  pollIntervalMs: number;

  // Price Jump Detection (V1)
  priceJumpAbs: number;
  priceJumpPct: number;

  // Stale Market Detection
  staleMs: number;

  // YES+NO Inconsistency
  yesNoGap: number;

  // Volume Spike Detection
  volSpike: number;
  volSpikePriceMaxMove: number;

  // Alert Cooldown and Rate Limiting
  alertCooldownMs: number;
  maxAlertsPerMin: number;

  // State Persistence
  persistState: boolean;
  statePath: string;

  // History Buffer Size
  historySize: number;

  // === V2 Config ===

  // Digest Settings
  digestEnabled: boolean;
  digestWindowMs: number;
  digestMaxItemsPerEvent: number;
  digestMaxEvents: number;

  // Critical Alert Settings
  criticalEnabled: boolean;

  // Critical Thresholds
  critPriceJumpAbs: number; // C1: Huge jump
  critJumpWithVolPriceAbs: number; // C2: Jump + volume (price threshold)
  critJumpWithVolMinVol: number; // C2: Jump + volume (volume threshold)
  critYesNoGap: number; // C3: Extreme gap
  critYesNoMinTotalVol: number; // C3: Min volume for gap alert
  critEventShockCount: number; // C4: Markets in same slug triggering
  critSustainedMoveAbs60s: number; // C5: Sustained move over ~60s

  // Context window size
  contextWindowSize: number;

  // Digest jump epsilon (min price change to count as a "jump")
  digestJumpEps: number;
}

class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function getEnvString(key: string, defaultValue?: string): string {
  const value = process.env[key];
  if (value === undefined) {
    if (defaultValue !== undefined) {
      return defaultValue;
    }
    throw new ConfigError(`Missing required environment variable: ${key}`);
  }
  return value;
}

/**
 * Parse an integer from environment variable
 * Rejects non-integer values like "15s" or "1.5"
 */
function getEnvInt(key: string, defaultValue: number): number {
  const value = process.env[key];
  if (value === undefined) {
    return defaultValue;
  }

  // Strict integer parsing - reject floats and suffixes
  if (!/^-?\d+$/.test(value.trim())) {
    throw new ConfigError(
      `Invalid integer for ${key}: "${value}". Must be a whole number without suffixes.`
    );
  }

  const parsed = parseInt(value, 10);
  if (isNaN(parsed)) {
    throw new ConfigError(`Invalid integer for ${key}: "${value}"`);
  }
  return parsed;
}

/**
 * Parse a float from environment variable
 * Rejects values with suffixes like "0.07%"
 */
function getEnvFloat(key: string, defaultValue: number): number {
  const value = process.env[key];
  if (value === undefined) {
    return defaultValue;
  }

  // Strict float parsing - reject suffixes
  if (!/^-?\d+(\.\d+)?$/.test(value.trim())) {
    throw new ConfigError(
      `Invalid number for ${key}: "${value}". Must be a number without suffixes.`
    );
  }

  const parsed = parseFloat(value);
  if (isNaN(parsed)) {
    throw new ConfigError(`Invalid number for ${key}: "${value}"`);
  }
  return parsed;
}

function getEnvBoolean(key: string, defaultValue: boolean): boolean {
  const value = process.env[key];
  if (value === undefined) {
    return defaultValue;
  }
  const lower = value.toLowerCase();
  if (lower === 'true' || value === '1') {
    return true;
  }
  if (lower === 'false' || value === '0') {
    return false;
  }
  throw new ConfigError(
    `Invalid boolean for ${key}: "${value}". Must be true/false or 1/0.`
  );
}

/**
 * Validate a number is within a range
 */
function validateRange(
  key: string,
  value: number,
  min: number,
  max: number = Infinity
): number {
  if (value < min) {
    throw new ConfigError(`${key} must be >= ${min}, got ${value}`);
  }
  if (value > max) {
    throw new ConfigError(`${key} must be <= ${max}, got ${value}`);
  }
  return value;
}

export function loadConfig(): Config {
  // === V1 Config ===
  const pollIntervalMs = getEnvInt('POLL_INTERVAL_MS', 15000);
  const priceJumpAbs = getEnvFloat('PRICE_JUMP_ABS', 0.07);
  const priceJumpPct = getEnvFloat('PRICE_JUMP_PCT', 0.35);
  const staleMs = getEnvInt('STALE_MS', 30 * 60 * 1000);
  const yesNoGap = getEnvFloat('YESNO_GAP', 0.03);
  const volSpike = getEnvFloat('VOL_SPIKE', 10000);
  const volSpikePriceMaxMove = getEnvFloat('VOL_SPIKE_PRICE_MAX_MOVE', 0.01);
  const alertCooldownMs = getEnvInt('ALERT_COOLDOWN_MS', 30 * 60 * 1000);
  const maxAlertsPerMin = getEnvInt('MAX_ALERTS_PER_MIN', 20);
  const historySize = getEnvInt('HISTORY_SIZE', 20);
  const persistState = getEnvBoolean('PERSIST_STATE', false);
  const statePathRaw = getEnvString('STATE_PATH', './data/last_state.json');
  const statePath = resolve(process.cwd(), statePathRaw);

  // === V2 Config ===
  const digestEnabled = getEnvBoolean('DIGEST_ENABLED', true);
  const digestWindowMs = getEnvInt('DIGEST_WINDOW_MS', 5 * 60 * 1000); // 5 minutes
  const digestMaxItemsPerEvent = getEnvInt('DIGEST_MAX_ITEMS_PER_EVENT', 5);
  const digestMaxEvents = getEnvInt('DIGEST_MAX_EVENTS', 10);
  const criticalEnabled = getEnvBoolean('CRITICAL_ENABLED', true);

  // Critical thresholds
  const critPriceJumpAbs = getEnvFloat('CRIT_PRICE_JUMP_ABS', 0.15);
  const critJumpWithVolPriceAbs = getEnvFloat('CRIT_JUMP_WITH_VOL_PRICE_ABS', 0.07);
  const critJumpWithVolMinVol = getEnvFloat('CRIT_JUMP_WITH_VOL_MIN_VOL', 25000);
  const critYesNoGap = getEnvFloat('CRIT_YESNO_GAP', 0.08);
  const critYesNoMinTotalVol = getEnvFloat('CRIT_YESNO_MIN_TOTAL_VOL', 5000);
  const critEventShockCount = getEnvInt('CRIT_EVENT_SHOCK_COUNT', 2);
  const critSustainedMoveAbs60s = getEnvFloat('CRIT_SUSTAINED_MOVE_ABS_60S', 0.10);

  const contextWindowSize = getEnvInt('CONTEXT_WINDOW_SIZE', 20);

  // Digest jump epsilon: default = max(0.005, priceJumpAbs / 3)
  const digestJumpEpsDefault = Math.max(0.005, priceJumpAbs / 3);
  const digestJumpEps = getEnvFloat('DIGEST_JUMP_EPS', digestJumpEpsDefault);

  // === Validate V1 ranges ===
  validateRange('POLL_INTERVAL_MS', pollIntervalMs, 1000);
  validateRange('PRICE_JUMP_ABS', priceJumpAbs, 0, 1);
  validateRange('PRICE_JUMP_PCT', priceJumpPct, 0, 10);
  validateRange('STALE_MS', staleMs, 60000);
  validateRange('YESNO_GAP', yesNoGap, 0, 1);
  validateRange('VOL_SPIKE', volSpike, 0);
  validateRange('VOL_SPIKE_PRICE_MAX_MOVE', volSpikePriceMaxMove, 0, 1);
  validateRange('ALERT_COOLDOWN_MS', alertCooldownMs, 0);
  validateRange('MAX_ALERTS_PER_MIN', maxAlertsPerMin, 1, 1000);
  validateRange('HISTORY_SIZE', historySize, 2, 1000);

  // === Validate V2 ranges ===
  validateRange('DIGEST_WINDOW_MS', digestWindowMs, 60000); // Min 1 minute
  validateRange('DIGEST_MAX_ITEMS_PER_EVENT', digestMaxItemsPerEvent, 1, 50);
  validateRange('DIGEST_MAX_EVENTS', digestMaxEvents, 1, 100);
  validateRange('CRIT_PRICE_JUMP_ABS', critPriceJumpAbs, 0, 1);
  validateRange('CRIT_JUMP_WITH_VOL_PRICE_ABS', critJumpWithVolPriceAbs, 0, 1);
  validateRange('CRIT_JUMP_WITH_VOL_MIN_VOL', critJumpWithVolMinVol, 0);
  validateRange('CRIT_YESNO_GAP', critYesNoGap, 0, 1);
  validateRange('CRIT_YESNO_MIN_TOTAL_VOL', critYesNoMinTotalVol, 0);
  validateRange('CRIT_EVENT_SHOCK_COUNT', critEventShockCount, 1, 100);
  validateRange('CRIT_SUSTAINED_MOVE_ABS_60S', critSustainedMoveAbs60s, 0, 1);
  validateRange('CONTEXT_WINDOW_SIZE', contextWindowSize, 2, 1000);
  validateRange('DIGEST_JUMP_EPS', digestJumpEps, 0, 1);

  // Parse comma-separated chat IDs
  const chatIdsRaw = getEnvString('TELEGRAM_CHAT_ID');
  const telegramChatIds = chatIdsRaw
    .split(',')
    .map(id => id.trim())
    .filter(id => id.length > 0);

  if (telegramChatIds.length === 0) {
    throw new ConfigError('TELEGRAM_CHAT_ID must contain at least one chat ID');
  }

  return {
    // Telegram
    telegramBotToken: getEnvString('TELEGRAM_BOT_TOKEN'),
    telegramChatIds,

    // Polling
    pollIntervalMs,

    // Price Jump Detection (V1)
    priceJumpAbs,
    priceJumpPct,

    // Stale Market Detection
    staleMs,

    // YES+NO Inconsistency
    yesNoGap,

    // Volume Spike Detection
    volSpike,
    volSpikePriceMaxMove,

    // Alert Cooldown and Rate Limiting
    alertCooldownMs,
    maxAlertsPerMin,

    // State Persistence
    persistState,
    statePath,

    // History Buffer Size
    historySize,

    // === V2 ===
    digestEnabled,
    digestWindowMs,
    digestMaxItemsPerEvent,
    digestMaxEvents,
    criticalEnabled,
    critPriceJumpAbs,
    critJumpWithVolPriceAbs,
    critJumpWithVolMinVol,
    critYesNoGap,
    critYesNoMinTotalVol,
    critEventShockCount,
    critSustainedMoveAbs60s,
    contextWindowSize,
    digestJumpEps,
  };
}

export const config = loadConfig();
