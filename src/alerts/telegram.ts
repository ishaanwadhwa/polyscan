import type { AlertEvent } from '../rules/types.js';
import type { EnrichedAlert } from '../enrich/types.js';
import type { DigestMessage, DigestEventGroup, DigestRuleAggregate } from './digest.js';
import { formatInvestigationLinksHtml, buildInvestigationLinks } from '../enrich/investigation.js';
import { config } from '../config.js';

const TELEGRAM_API_BASE = 'https://api.telegram.org';

// HTTP timeout for Telegram API calls
const HTTP_TIMEOUT_MS = 10000;
// Max backoff delay in ms
const MAX_BACKOFF_MS = 60000;
// Default delay between messages in ms
const DEFAULT_SEND_DELAY_MS = 100;
// Telegram message length limit
const TELEGRAM_MAX_LENGTH = 4096;

// Max length for truncated fields (prevents single long lines breaking HTML)
const MAX_TITLE_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 300;

/**
 * Escape HTML special characters for Telegram
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Truncate text to max length with ellipsis
 */
function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength - 3) + '...';
}

/**
 * Validate and escape URL for use in HTML href attribute
 * Returns null if URL is invalid
 */
function escapeUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    // Only allow http/https protocols
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    // URL constructor normalizes the URL, escape quotes for attribute context
    return parsed.href.replace(/"/g, '%22');
  } catch {
    return null;
  }
}

/**
 * Format an alert for Telegram message (V1 format)
 * All user-generated content is properly escaped
 * FIX: Truncate long fields to prevent HTML split issues
 */
function formatAlertMessage(alert: AlertEvent): string {
  const escapedUrl = escapeUrl(alert.url);
  const linkLine = escapedUrl
    ? `🔗 <a href="${escapedUrl}">View on Polymarket</a>`
    : `🔗 ${escapeHtml(truncate(alert.url, MAX_TITLE_LENGTH))}`;

  const lines = [
    `🚨 <b>${escapeHtml(alert.ruleName)}</b>`,
    '',
    `📌 <b>${escapeHtml(truncate(alert.title, MAX_TITLE_LENGTH))}</b>`,
    '',
    escapeHtml(truncate(alert.message, MAX_MESSAGE_LENGTH)),
    '',
    `YES: <b>${(alert.yesPrice * 100).toFixed(1)}%</b> | NO: <b>${(alert.noPrice * 100).toFixed(1)}%</b>`,
    '',
    linkLine,
  ];

  return lines.join('\n');
}

/**
 * Format price direction with emoji
 */
function formatPriceDirection(dir: string): string {
  if (dir === 'up') return '📈';
  if (dir === 'down') return '📉';
  return '➡️';
}

/**
 * Format a critical alert (V2 format with context + investigation)
 * FIX: Truncate long fields to prevent HTML split issues
 */
export function formatCriticalAlert(alert: EnrichedAlert): string {
  const ctx = alert.context;
  const dir = formatPriceDirection(ctx.price.priceDirectionShort);

  // Critical reasons
  const reasons = (alert.details.criticalReasons as string[]) ?? [];
  const reasonsLine = reasons.length > 0 ? `⚡ ${reasons.join(', ')}` : '';

  // Context summary
  const priceLine = ctx.price.yesPrev !== null
    ? `${dir} YES: ${(ctx.price.yesPrev * 100).toFixed(1)}% → <b>${(ctx.price.yesNow * 100).toFixed(1)}%</b> (${ctx.price.deltaYesAbs >= 0 ? '+' : ''}${(ctx.price.deltaYesAbs * 100).toFixed(1)}%)`
    : `YES: <b>${(ctx.price.yesNow * 100).toFixed(1)}%</b>`;

  const volumeLine = ctx.volume.deltaVolume > 0
    ? `📊 Volume: +$${formatNumber(ctx.volume.deltaVolume)}`
    : '';

  const rangeLine = ctx.price.yesRangeWindow > 0.01
    ? `📉 Range: ${(ctx.price.yesMinWindow * 100).toFixed(0)}%-${(ctx.price.yesMaxWindow * 100).toFixed(0)}%`
    : '';

  const rankLine = ctx.relative.priceMoveRank !== 'rest' || ctx.relative.volumeDeltaRank !== 'rest'
    ? `🏆 Rank: Price ${ctx.relative.priceMoveRank}, Volume ${ctx.relative.volumeDeltaRank}`
    : '';

  const lines = [
    `🔴 <b>CRITICAL: ${escapeHtml(alert.ruleName)}</b>`,
    '',
    `📌 <b>${escapeHtml(truncate(alert.title, MAX_TITLE_LENGTH))}</b>`,
    '',
    reasonsLine,
    '',
    escapeHtml(truncate(alert.message, MAX_MESSAGE_LENGTH)),
    '',
    priceLine,
    volumeLine,
    rangeLine,
    rankLine,
    '',
    formatInvestigationLinksHtml(alert.investigation),
  ].filter(line => line !== '');

  return lines.join('\n');
}

/**
 * Get direction from window delta
 */
function getWindowDirection(delta: number): string {
  if (delta > 0.001) return '📈';
  if (delta < -0.001) return '📉';
  return '➡️';
}

/**
 * Format a digest rule aggregate (V2.1 compact format with more context)
 *
 * Template: {dir} <a href="{url}">{ruleName}</a>: YES {start}→{end} ({deltaPp}pp/{windowMins}m), vol +${deltaVol}, rank p={priceRank} v={volRank}, n={count}
 */
function formatDigestRuleAggregate(agg: DigestRuleAggregate): string {
  const alert = agg.best;
  const ctx = alert.context;
  const win = ctx.window;

  // Direction from window delta (net move)
  const dir = getWindowDirection(win.windowDeltaYesAbs);

  // Link to market
  const escapedUrl = escapeUrl(alert.url);
  const link = escapedUrl
    ? `<a href="${escapedUrl}">${escapeHtml(agg.ruleName)}</a>`
    : escapeHtml(agg.ruleName);

  // Price: YES start→end (deltaPp/windowMins)
  const startPct = Math.round(win.windowYesStart * 100);
  const endPct = Math.round(win.windowYesEnd * 100);
  const deltaPp = win.windowDeltaYesPp.toFixed(1);
  const windowMins = Math.max(1, Math.round(win.windowSeconds / 60));

  // Build parts conditionally
  const parts: string[] = [];

  // Core: direction, rule link, price info
  parts.push(`${dir} ${link}: YES ${startPct}→${endPct} (${deltaPp}pp/${windowMins}m)`);

  // Volume (only if positive)
  if (win.windowDeltaVolume > 0) {
    parts.push(`vol +$${formatNumber(win.windowDeltaVolume)}`);
  }

  // Rank (only if not both 'rest')
  const pRank = ctx.relative.priceMoveRank;
  const vRank = ctx.relative.volumeDeltaRank;
  if (pRank !== 'rest' || vRank !== 'rest') {
    const rankParts: string[] = [];
    if (pRank !== 'rest') rankParts.push(`p=${pRank}`);
    if (vRank !== 'rest') rankParts.push(`v=${vRank}`);
    parts.push(`rank ${rankParts.join(' ')}`);
  }

  // Count (only if >1 or jumpCount >1)
  if (agg.count > 1 || win.jumpCount > 1) {
    const n = Math.max(agg.count, win.jumpCount);
    parts.push(`n=${n}`);
  }

  return parts.join(', ');
}

/**
 * Format a digest event group (V2.1 with aggregated rules)
 * FIX: Truncate event title to prevent long lines
 */
function formatDigestEventGroup(group: DigestEventGroup): string {
  const lines: string[] = [];

  // Event header with alert count
  const countSuffix = group.totalAlertCount > 1 ? ` (${group.totalAlertCount} alerts)` : '';
  lines.push(`<b>${escapeHtml(truncate(group.title, MAX_TITLE_LENGTH))}</b>${countSuffix}`);

  // Rule aggregates (items are now DigestRuleAggregate[])
  for (const agg of group.items) {
    lines.push(`  • ${formatDigestRuleAggregate(agg)}`);
  }

  // Collapsed rules count
  if (group.collapsedRuleCount > 0) {
    lines.push(`  <i>...and ${group.collapsedRuleCount} more rules</i>`);
  }

  // Investigation links for this event (use best alert from first aggregate)
  // FIX: Omit invalid links instead of fallback to '#'
  if (group.items.length > 0) {
    const bestAlert = group.items[0].best;
    const links = buildInvestigationLinks(group.title, group.slug, bestAlert.url);
    const linkParts: string[] = [];

    const pmUrl = escapeUrl(links.polymarket);
    if (pmUrl) linkParts.push(`<a href="${pmUrl}">PM</a>`);

    const newsUrl = escapeUrl(links.googleNews);
    if (newsUrl) linkParts.push(`<a href="${newsUrl}">News</a>`);

    const xUrl = escapeUrl(links.xSearch);
    if (xUrl) linkParts.push(`<a href="${xUrl}">X</a>`);

    const webUrl = escapeUrl(links.webSearch);
    if (webUrl) linkParts.push(`<a href="${webUrl}">Web</a>`);

    if (linkParts.length > 0) {
      lines.push(`  🔍 ${linkParts.join(' | ')}`);
    }
  }

  return lines.join('\n');
}

/**
 * Format a complete digest message
 * FIX: Clarify when showing subset of events
 */
export function formatDigestMessage(digest: DigestMessage): string {
  const windowMins = Math.round((digest.windowEndMs - digest.windowStartMs) / 60000);

  // Build header with truncation info
  const shownEvents = digest.eventGroups.length;
  const totalEvents = digest.totalEvents;
  const eventInfo =
    shownEvents < totalEvents
      ? `showing top ${shownEvents} of ${totalEvents} events`
      : `${totalEvents} events`;

  const lines: string[] = [
    `📋 <b>Digest (${windowMins}min window)</b>`,
    `${digest.totalAlerts} alerts, ${eventInfo}`,
    '',
  ];

  // Add event groups
  for (const group of digest.eventGroups) {
    lines.push(formatDigestEventGroup(group));
    lines.push('');
  }

  // Trim trailing empty line
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }

  return lines.join('\n');
}

/**
 * Format number for display (with K/M suffixes)
 */
function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toFixed(0);
}

/**
 * Split long messages into multiple parts at safe boundaries
 * FIX: Avoid splitting inside HTML tags by finding safe boundaries
 */
export function splitMessage(text: string, maxLength: number = TELEGRAM_MAX_LENGTH): string[] {
  if (text.length <= maxLength) {
    return [text];
  }

  const parts: string[] = [];
  const lines = text.split('\n');
  let current = '';

  for (const line of lines) {
    // If adding this line would exceed limit
    if (current.length + line.length + 1 > maxLength) {
      // Save current part
      if (current) {
        parts.push(current.trim());
      }
      // Start new part (handle very long single lines)
      if (line.length > maxLength) {
        // Force split long line - find safe boundary (not inside HTML tag)
        let remaining = line;
        while (remaining.length > maxLength) {
          let splitPoint = maxLength;
          // Look backwards for a safe split point (not inside <tag>)
          // Find last '>' before maxLength or last space
          const lastTagClose = remaining.lastIndexOf('>', splitPoint);
          const lastSpace = remaining.lastIndexOf(' ', splitPoint);

          // Prefer splitting after a tag close, then at a space
          if (lastTagClose > splitPoint / 2) {
            splitPoint = lastTagClose + 1;
          } else if (lastSpace > splitPoint / 2) {
            splitPoint = lastSpace + 1;
          }
          // If no safe point found, just split at maxLength (shouldn't happen with truncation)

          parts.push(remaining.slice(0, splitPoint).trim());
          remaining = remaining.slice(splitPoint);
        }
        if (remaining) {
          current = remaining;
        } else {
          current = '';
        }
      } else {
        current = line;
      }
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }

  if (current) {
    parts.push(current.trim());
  }

  return parts;
}

export interface TelegramSendResult {
  success: boolean;
  messageId?: number;
  error?: string;
  retryAfterMs?: number;
  chatId?: string; // Which chat this result is for (multi-chat support)
}

/**
 * Fetch with timeout
 */
async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = HTTP_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return response;
  } finally {
    clearTimeout(timeoutId);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Telegram Bot API client
 * Supports sending to multiple chat IDs
 */
export class TelegramClient {
  private botToken: string;
  private chatIds: string[];
  private baseUrl: string;
  private rateLimitedUntil: number = 0;

  constructor(botToken: string = config.telegramBotToken, chatIds: string[] = config.telegramChatIds) {
    this.botToken = botToken;
    this.chatIds = chatIds;
    this.baseUrl = `${TELEGRAM_API_BASE}/bot${botToken}`;
  }

  private isRateLimited(): boolean {
    return Date.now() < this.rateLimitedUntil;
  }

  private getRateLimitWaitMs(): number {
    return Math.max(0, this.rateLimitedUntil - Date.now());
  }

  /**
   * Send a message to a specific chat
   */
  private async sendMessageToChat(
    chatId: string,
    text: string,
    parseMode: 'HTML' | 'Markdown' = 'HTML'
  ): Promise<TelegramSendResult> {
    if (this.isRateLimited()) {
      const waitMs = this.getRateLimitWaitMs();
      console.warn(`[Telegram] Rate limited, waiting ${Math.round(waitMs / 1000)}s...`);
      await sleep(waitMs);
    }

    const url = `${this.baseUrl}/sendMessage`;

    try {
      const response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: parseMode,
          disable_web_page_preview: true,
        }),
      });

      const data = (await response.json()) as {
        ok: boolean;
        result?: { message_id: number };
        description?: string;
        parameters?: { retry_after?: number };
      };

      if (!data.ok && data.parameters?.retry_after) {
        const retryAfterSec = data.parameters.retry_after;
        const retryAfterMs = Math.min(retryAfterSec * 1000, MAX_BACKOFF_MS);
        this.rateLimitedUntil = Date.now() + retryAfterMs;
        console.warn(`[Telegram] Rate limited for ${retryAfterSec}s`);
        return { success: false, error: `Rate limited`, retryAfterMs, chatId };
      }

      if (!data.ok) {
        return { success: false, error: data.description || 'Unknown error', chatId };
      }

      return { success: true, messageId: data.result?.message_id, chatId };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      const isTimeout = error instanceof Error && error.name === 'AbortError';
      return { success: false, error: isTimeout ? 'Request timed out' : errorMessage, chatId };
    }
  }

  /**
   * Send a message to all configured chats
   */
  async sendMessage(text: string, parseMode: 'HTML' | 'Markdown' = 'HTML'): Promise<TelegramSendResult> {
    // Send to all chats, return success if at least one succeeds
    const results: TelegramSendResult[] = [];

    for (const chatId of this.chatIds) {
      const result = await this.sendMessageToChat(chatId, text, parseMode);
      results.push(result);

      // Small delay between chats to avoid rate limiting
      if (this.chatIds.length > 1) {
        await sleep(50);
      }
    }

    // Return aggregated result
    const successCount = results.filter(r => r.success).length;
    if (successCount === this.chatIds.length) {
      return { success: true };
    } else if (successCount > 0) {
      return { success: true, error: `Sent to ${successCount}/${this.chatIds.length} chats` };
    } else {
      return { success: false, error: results.map(r => r.error).join('; ') };
    }
  }

  /**
   * Send a V1 alert
   */
  async sendAlert(alert: AlertEvent): Promise<TelegramSendResult> {
    const message = formatAlertMessage(alert);
    const result = await this.sendMessage(message);

    if (result.success) {
      console.log(`[Telegram] Sent alert: ${alert.ruleName} for ${alert.title}`);
    } else {
      console.error(`[Telegram] Failed to send alert: ${result.error}`);
    }

    return result;
  }

  /**
   * Send a critical alert (V2)
   */
  async sendCriticalAlert(alert: EnrichedAlert): Promise<TelegramSendResult[]> {
    const message = formatCriticalAlert(alert);
    const parts = splitMessage(message);
    const results: TelegramSendResult[] = [];

    for (const part of parts) {
      if (results.length > 0) await sleep(DEFAULT_SEND_DELAY_MS);
      const result = await this.sendMessage(part);
      results.push(result);

      if (result.retryAfterMs) {
        await sleep(result.retryAfterMs);
        const retry = await this.sendMessage(part);
        results[results.length - 1] = retry;
      }
    }

    if (results.every(r => r.success)) {
      console.log(`[Telegram] Sent critical alert: ${alert.ruleName} for ${alert.title}`);
    }

    return results;
  }

  /**
   * Send a digest message (V2)
   */
  async sendDigest(digest: DigestMessage): Promise<TelegramSendResult[]> {
    const message = formatDigestMessage(digest);
    const parts = splitMessage(message);
    const results: TelegramSendResult[] = [];

    for (const part of parts) {
      if (results.length > 0) await sleep(DEFAULT_SEND_DELAY_MS);
      const result = await this.sendMessage(part);
      results.push(result);

      if (result.retryAfterMs) {
        await sleep(result.retryAfterMs);
        const retry = await this.sendMessage(part);
        results[results.length - 1] = retry;
      }
    }

    if (results.every(r => r.success)) {
      console.log(`[Telegram] Sent digest: ${digest.totalAlerts} alerts, ${digest.totalEvents} events`);
    }

    return results;
  }

  /**
   * Send multiple V1 alerts
   */
  async sendAlerts(alerts: AlertEvent[]): Promise<TelegramSendResult[]> {
    const results: TelegramSendResult[] = [];

    for (const alert of alerts) {
      if (results.length > 0) await sleep(DEFAULT_SEND_DELAY_MS);
      const result = await this.sendAlert(alert);
      results.push(result);

      if (result.retryAfterMs) {
        await sleep(result.retryAfterMs);
        const retry = await this.sendAlert(alert);
        results[results.length - 1] = retry;
      }
    }

    return results;
  }

  /**
   * Verify bot credentials
   */
  async verifyCredentials(): Promise<{ username: string; firstName: string } | null> {
    const url = `${this.baseUrl}/getMe`;

    try {
      const response = await fetchWithTimeout(url, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      });

      const data = (await response.json()) as {
        ok: boolean;
        result?: { username: string; first_name: string };
        description?: string;
      };

      if (!data.ok || !data.result) {
        console.error(`[Telegram] getMe failed: ${data.description}`);
        return null;
      }

      return { username: data.result.username, firstName: data.result.first_name };
    } catch (error) {
      console.error('[Telegram] getMe error:', error);
      return null;
    }
  }

  /**
   * Verify access to a specific chat
   */
  private async verifySingleChatAccess(chatId: string): Promise<boolean> {
    const url = `${this.baseUrl}/getChat`;

    try {
      const response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId }),
      });

      const data = (await response.json()) as { ok: boolean };
      return data.ok;
    } catch {
      return false;
    }
  }

  /**
   * Verify access to all configured chats
   */
  async verifyChatAccess(): Promise<boolean> {
    let allOk = true;

    for (const chatId of this.chatIds) {
      const ok = await this.verifySingleChatAccess(chatId);
      if (ok) {
        console.log(`[Telegram] Chat ${chatId} access verified ✓`);
      } else {
        console.error(`[Telegram] Cannot access chat ${chatId}`);
        allOk = false;
      }
    }

    return allOk;
  }

  /**
   * Test connection
   */
  async testConnection(): Promise<boolean> {
    const botInfo = await this.verifyCredentials();
    if (!botInfo) {
      console.error('[Telegram] Invalid bot token');
      return false;
    }
    console.log(`[Telegram] Bot verified: @${botInfo.username}`);
    console.log(`[Telegram] Configured chats: ${this.chatIds.length}`);

    const chatOk = await this.verifyChatAccess();
    if (!chatOk) {
      console.error('[Telegram] Some chats are not accessible');
      return false;
    }

    return true;
  }
}

// Singleton
let telegramClient: TelegramClient | null = null;

export function getTelegramClient(): TelegramClient {
  if (!telegramClient) {
    telegramClient = new TelegramClient();
  }
  return telegramClient;
}
