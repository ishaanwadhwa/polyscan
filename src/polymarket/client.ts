import type { MarketSnapshot, PolymarketRawEvent, PolymarketRawMarket } from './types.js';

const POLYMARKET_API_BASE = 'https://gamma-api.polymarket.com';
const POLYMARKET_SITE_BASE = 'https://polymarket.com';

// HTTP timeout in milliseconds
const HTTP_TIMEOUT_MS = 10000;
// Max retries on 5xx/network errors (NOT timeouts)
const MAX_RETRIES = 3;
// Base backoff delay in ms
const BACKOFF_BASE_MS = 1000;
// Max backoff delay in ms
const MAX_BACKOFF_MS = 30000;
// Max pages to fetch for pagination
const MAX_PAGES = 10;

/**
 * Parse outcome prices from Polymarket API response
 * Maps prices to YES/NO based on the outcomes array
 * Returns null if parsing fails or data is invalid
 */
function parseOutcomePrices(
  outcomesStr: string,
  pricesStr: string
): { yesPrice: number; noPrice: number } | null {
  try {
    const outcomes = JSON.parse(outcomesStr) as string[];
    const prices = JSON.parse(pricesStr) as string[];

    if (!Array.isArray(outcomes) || !Array.isArray(prices)) {
      return null;
    }

    if (outcomes.length !== prices.length || outcomes.length < 2) {
      return null;
    }

    // Find YES and NO indices (case-insensitive)
    const yesIndex = outcomes.findIndex(o => o.toLowerCase() === 'yes');
    const noIndex = outcomes.findIndex(o => o.toLowerCase() === 'no');

    // If this isn't a binary YES/NO market, skip it
    if (yesIndex === -1 || noIndex === -1) {
      return null;
    }

    const yesPrice = parseFloat(prices[yesIndex]);
    const noPrice = parseFloat(prices[noIndex]);

    // Validate prices are in valid range
    if (isNaN(yesPrice) || isNaN(noPrice)) {
      return null;
    }

    if (yesPrice < 0 || yesPrice > 1 || noPrice < 0 || noPrice > 1) {
      return null;
    }

    return { yesPrice, noPrice };
  } catch {
    return null;
  }
}

/**
 * Convert raw Polymarket market to normalized snapshot
 * Returns a snapshot with valid=false if price parsing fails
 */
function toMarketSnapshot(raw: PolymarketRawMarket, eventSlug?: string): MarketSnapshot {
  const prices = parseOutcomePrices(raw.outcomes, raw.outcomePrices);
  const slug = eventSlug || raw.slug;
  const isActive = raw.active && !raw.closed;

  // Parse volume, defaulting to undefined if invalid
  const volume24h = parseFloat(raw.volume24hr);
  const volumeTotal = parseFloat(raw.volume);

  return {
    marketId: raw.id,
    slug,
    title: raw.question,
    url: `${POLYMARKET_SITE_BASE}/event/${slug}`,
    ts: Date.now(),
    lastUpdateTs: raw.updatedAt ? new Date(raw.updatedAt).getTime() : undefined,
    yesPrice: prices?.yesPrice ?? 0,
    noPrice: prices?.noPrice ?? 0,
    volume24h: isNaN(volume24h) ? undefined : volume24h,
    volumeTotal: isNaN(volumeTotal) ? undefined : volumeTotal,
    active: isActive,
    valid: prices !== null,
  };
}

export interface FetchMarketsOptions {
  limit?: number;
  activeOnly?: boolean;
  maxPages?: number;
}

/**
 * Parse Retry-After header value (seconds or HTTP date)
 * Returns delay in milliseconds, or null if not present/invalid
 */
function parseRetryAfter(response: Response): number | null {
  const retryAfter = response.headers.get('Retry-After');
  if (!retryAfter) {
    return null;
  }

  // Try parsing as seconds
  const seconds = parseInt(retryAfter, 10);
  if (!isNaN(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, MAX_BACKOFF_MS);
  }

  // Try parsing as HTTP date
  const date = Date.parse(retryAfter);
  if (!isNaN(date)) {
    const delay = date - Date.now();
    return delay > 0 ? Math.min(delay, MAX_BACKOFF_MS) : null;
  }

  return null;
}

/**
 * Fetch with timeout and retry logic
 * - Does NOT retry on timeouts (AbortError)
 * - Respects Retry-After header on 429
 * - Retries on 5xx with exponential backoff
 */
async function fetchWithRetry(
  url: string,
  options: RequestInit = {},
  retries: number = MAX_RETRIES
): Promise<Response> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < retries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      // Handle rate limiting with Retry-After
      if (response.status === 429) {
        const retryDelay = parseRetryAfter(response) ?? BACKOFF_BASE_MS * Math.pow(2, attempt);
        console.warn(`[HTTP] 429 rate limited, waiting ${Math.round(retryDelay / 1000)}s...`);
        await sleep(retryDelay);
        continue;
      }

      // Retry on 5xx errors with exponential backoff
      if (response.status >= 500) {
        const backoff = Math.min(BACKOFF_BASE_MS * Math.pow(2, attempt), MAX_BACKOFF_MS);
        console.warn(`[HTTP] ${response.status} from ${url}, retrying in ${backoff}ms...`);
        await sleep(backoff);
        continue;
      }

      return response;
    } catch (error) {
      clearTimeout(timeoutId);
      lastError = error instanceof Error ? error : new Error(String(error));

      // Do NOT retry on timeout - fail immediately
      if (lastError.name === 'AbortError') {
        console.error(`[HTTP] Request to ${url} timed out after ${HTTP_TIMEOUT_MS}ms (not retrying)`);
        throw new Error(`Request timed out after ${HTTP_TIMEOUT_MS}ms`);
      }

      // Retry on network errors (not timeouts)
      if (attempt < retries - 1) {
        const backoff = Math.min(BACKOFF_BASE_MS * Math.pow(2, attempt), MAX_BACKOFF_MS);
        console.warn(`[HTTP] Network error: ${lastError.message}, retrying in ${backoff}ms...`);
        await sleep(backoff);
      }
    }
  }

  throw lastError ?? new Error('Fetch failed after retries');
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Polymarket API client
 */
export class PolymarketClient {
  private baseUrl: string;

  constructor(baseUrl: string = POLYMARKET_API_BASE) {
    this.baseUrl = baseUrl;
  }

  /**
   * Fetch a single page of events
   */
  private async fetchEventsPage(
    limit: number,
    offset: number,
    activeOnly: boolean
  ): Promise<PolymarketRawEvent[]> {
    const params = new URLSearchParams({
      limit: limit.toString(),
      offset: offset.toString(),
      active: activeOnly.toString(),
      closed: 'false',
    });

    const url = `${this.baseUrl}/events?${params}`;

    const response = await fetchWithRetry(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'PolyScan/1.0',
      },
    });

    if (!response.ok) {
      throw new Error(`Polymarket API error: ${response.status} ${response.statusText}`);
    }

    return (await response.json()) as PolymarketRawEvent[];
  }

  /**
   * Fetch active events with their markets (with pagination)
   */
  async fetchEvents(options: FetchMarketsOptions = {}): Promise<PolymarketRawEvent[]> {
    const { limit = 100, activeOnly = true, maxPages = MAX_PAGES } = options;

    const allEvents: PolymarketRawEvent[] = [];
    let offset = 0;

    for (let page = 0; page < maxPages; page++) {
      const events = await this.fetchEventsPage(limit, offset, activeOnly);
      allEvents.push(...events);

      // If we got fewer than limit, we've reached the end
      if (events.length < limit) {
        break;
      }

      offset += limit;
    }

    return allEvents;
  }

  /**
   * Fetch a single page of markets
   */
  private async fetchMarketsPage(
    limit: number,
    offset: number,
    activeOnly: boolean
  ): Promise<PolymarketRawMarket[]> {
    const params = new URLSearchParams({
      limit: limit.toString(),
      offset: offset.toString(),
      active: activeOnly.toString(),
      closed: 'false',
    });

    const url = `${this.baseUrl}/markets?${params}`;

    const response = await fetchWithRetry(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'PolyScan/1.0',
      },
    });

    if (!response.ok) {
      throw new Error(`Polymarket API error: ${response.status} ${response.statusText}`);
    }

    return (await response.json()) as PolymarketRawMarket[];
  }

  /**
   * Fetch individual markets directly (with pagination)
   */
  async fetchMarkets(options: FetchMarketsOptions = {}): Promise<PolymarketRawMarket[]> {
    const { limit = 100, activeOnly = true, maxPages = MAX_PAGES } = options;

    const allMarkets: PolymarketRawMarket[] = [];
    let offset = 0;

    for (let page = 0; page < maxPages; page++) {
      const markets = await this.fetchMarketsPage(limit, offset, activeOnly);
      allMarkets.push(...markets);

      // If we got fewer than limit, we've reached the end
      if (markets.length < limit) {
        break;
      }

      offset += limit;
    }

    return allMarkets;
  }

  /**
   * Fetch all markets and convert to normalized snapshots
   */
  async fetchAllSnapshots(options: FetchMarketsOptions = {}): Promise<MarketSnapshot[]> {
    const snapshots: MarketSnapshot[] = [];
    let invalidCount = 0;

    // Try fetching events first (gives us better event context)
    try {
      const events = await this.fetchEvents(options);

      for (const event of events) {
        for (const market of event.markets) {
          if (options.activeOnly && (!market.active || market.closed)) {
            continue;
          }
          const snapshot = toMarketSnapshot(market, event.slug);
          if (snapshot.valid) {
            snapshots.push(snapshot);
          } else {
            invalidCount++;
          }
        }
      }

      console.log(
        `[PolymarketClient] Fetched ${snapshots.length} valid markets from ${events.length} events (${invalidCount} invalid/non-binary skipped)`
      );
      return snapshots;
    } catch (error) {
      console.warn('[PolymarketClient] Failed to fetch events, falling back to markets endpoint:', error);
    }

    // Fallback to markets endpoint
    const markets = await this.fetchMarkets(options);
    invalidCount = 0;

    for (const market of markets) {
      if (options.activeOnly && (!market.active || market.closed)) {
        continue;
      }
      const snapshot = toMarketSnapshot(market);
      if (snapshot.valid) {
        snapshots.push(snapshot);
      } else {
        invalidCount++;
      }
    }

    console.log(
      `[PolymarketClient] Fetched ${snapshots.length} valid markets (${invalidCount} invalid/non-binary skipped)`
    );
    return snapshots;
  }
}

// Singleton instance
export const polymarketClient = new PolymarketClient();
