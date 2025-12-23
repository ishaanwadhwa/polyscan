import type { AlertEvent } from '../rules/types.js';
import { config } from '../config.js';

const TELEGRAM_API_BASE = 'https://api.telegram.org';

// HTTP timeout for Telegram API calls
const HTTP_TIMEOUT_MS = 10000;
// Max backoff delay in ms
const MAX_BACKOFF_MS = 60000;
// Default delay between messages in ms
const DEFAULT_SEND_DELAY_MS = 100;

/**
 * Escape HTML special characters for Telegram
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
 * Format an alert for Telegram message
 * All user-generated content is properly escaped
 */
function formatAlertMessage(alert: AlertEvent): string {
  const escapedUrl = escapeUrl(alert.url);
  const linkLine = escapedUrl
    ? `🔗 <a href="${escapedUrl}">View on Polymarket</a>`
    : `🔗 ${escapeHtml(alert.url)}`;

  const lines = [
    `🚨 <b>${escapeHtml(alert.ruleName)}</b>`,
    '',
    `📌 <b>${escapeHtml(alert.title)}</b>`,
    '',
    escapeHtml(alert.message), // Escape the message too - it may contain user content
    '',
    `YES: <b>${(alert.yesPrice * 100).toFixed(1)}%</b> | NO: <b>${(alert.noPrice * 100).toFixed(1)}%</b>`,
    '',
    linkLine,
  ];

  return lines.join('\n');
}

export interface TelegramSendResult {
  success: boolean;
  messageId?: number;
  error?: string;
  retryAfterMs?: number; // If rate limited, how long to wait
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
 */
export class TelegramClient {
  private botToken: string;
  private chatId: string;
  private baseUrl: string;
  private rateLimitedUntil: number = 0; // Timestamp when rate limit expires

  constructor(botToken: string = config.telegramBotToken, chatId: string = config.telegramChatId) {
    this.botToken = botToken;
    this.chatId = chatId;
    this.baseUrl = `${TELEGRAM_API_BASE}/bot${botToken}`;
  }

  /**
   * Check if we're currently rate limited
   */
  private isRateLimited(): boolean {
    return Date.now() < this.rateLimitedUntil;
  }

  /**
   * Get remaining rate limit wait time in ms
   */
  private getRateLimitWaitMs(): number {
    return Math.max(0, this.rateLimitedUntil - Date.now());
  }

  /**
   * Send a message to the configured chat
   * Handles 429 rate limiting with Retry-After
   */
  async sendMessage(text: string, parseMode: 'HTML' | 'Markdown' = 'HTML'): Promise<TelegramSendResult> {
    // Check if we're rate limited
    if (this.isRateLimited()) {
      const waitMs = this.getRateLimitWaitMs();
      console.warn(`[Telegram] Rate limited, waiting ${Math.round(waitMs / 1000)}s...`);
      await sleep(waitMs);
    }

    const url = `${this.baseUrl}/sendMessage`;

    try {
      const response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          chat_id: this.chatId,
          text,
          parse_mode: parseMode,
          disable_web_page_preview: false,
        }),
      });

      const data = (await response.json()) as {
        ok: boolean;
        result?: { message_id: number };
        description?: string;
        parameters?: { retry_after?: number };
      };

      // Handle rate limiting (429)
      if (!data.ok && data.parameters?.retry_after) {
        const retryAfterSec = data.parameters.retry_after;
        const retryAfterMs = Math.min(retryAfterSec * 1000, MAX_BACKOFF_MS);
        this.rateLimitedUntil = Date.now() + retryAfterMs;
        console.warn(`[Telegram] Rate limited for ${retryAfterSec}s`);
        return {
          success: false,
          error: `Rate limited, retry after ${retryAfterSec}s`,
          retryAfterMs,
        };
      }

      if (!data.ok) {
        return {
          success: false,
          error: data.description || 'Unknown Telegram API error',
        };
      }

      return {
        success: true,
        messageId: data.result?.message_id,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      const isTimeout = error instanceof Error && error.name === 'AbortError';
      return {
        success: false,
        error: isTimeout ? 'Request timed out' : errorMessage,
      };
    }
  }

  /**
   * Send an alert as a formatted Telegram message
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
   * Send multiple alerts with rate limit awareness
   * Stops sending if rate limited and returns partial results
   */
  async sendAlerts(alerts: AlertEvent[]): Promise<TelegramSendResult[]> {
    const results: TelegramSendResult[] = [];

    for (const alert of alerts) {
      // Add delay between messages to avoid triggering rate limits
      if (results.length > 0) {
        await sleep(DEFAULT_SEND_DELAY_MS);
      }

      const result = await this.sendAlert(alert);
      results.push(result);

      // If rate limited, wait and retry this one alert
      if (result.retryAfterMs) {
        console.log(`[Telegram] Waiting ${Math.round(result.retryAfterMs / 1000)}s due to rate limit...`);
        await sleep(result.retryAfterMs);
        // Retry the failed alert
        const retryResult = await this.sendAlert(alert);
        results[results.length - 1] = retryResult;
      }
    }

    return results;
  }

  /**
   * Verify bot credentials using getMe API (no spam)
   * Returns bot info if successful, null if failed
   */
  async verifyCredentials(): Promise<{ username: string; firstName: string } | null> {
    const url = `${this.baseUrl}/getMe`;

    try {
      const response = await fetchWithTimeout(url, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
        },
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

      return {
        username: data.result.username,
        firstName: data.result.first_name,
      };
    } catch (error) {
      console.error('[Telegram] getMe error:', error);
      return null;
    }
  }

  /**
   * Verify chat access by getting chat info (no message sent)
   */
  async verifyChatAccess(): Promise<boolean> {
    const url = `${this.baseUrl}/getChat`;

    try {
      const response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          chat_id: this.chatId,
        }),
      });

      const data = (await response.json()) as {
        ok: boolean;
        description?: string;
      };

      return data.ok;
    } catch {
      return false;
    }
  }

  /**
   * Test connection without sending a message
   * Verifies bot token and chat access
   */
  async testConnection(): Promise<boolean> {
    // Verify bot token
    const botInfo = await this.verifyCredentials();
    if (!botInfo) {
      console.error('[Telegram] Invalid bot token');
      return false;
    }
    console.log(`[Telegram] Bot verified: @${botInfo.username}`);

    // Verify chat access
    const chatOk = await this.verifyChatAccess();
    if (!chatOk) {
      console.error('[Telegram] Cannot access chat - make sure bot is added to the chat');
      return false;
    }
    console.log('[Telegram] Chat access verified');

    return true;
  }
}

// Singleton instance (lazy initialization to allow config to be loaded first)
let telegramClient: TelegramClient | null = null;

export function getTelegramClient(): TelegramClient {
  if (!telegramClient) {
    telegramClient = new TelegramClient();
  }
  return telegramClient;
}
