/**
 * Normalized market snapshot used by all rules
 */
export interface MarketSnapshot {
  marketId: string;
  slug: string;
  title: string;
  url: string;
  ts: number; // Poll timestamp
  lastUpdateTs?: number; // Last market update timestamp if available
  yesPrice: number; // 0..1
  noPrice: number; // 0..1
  volume24h?: number;
  volumeTotal?: number;
  active: boolean;
  valid: boolean; // Whether the snapshot has valid price data
}

/**
 * Raw market data from Polymarket API
 */
export interface PolymarketRawMarket {
  id: string;
  question: string;
  slug: string;
  outcomes: string; // JSON string array: '["Yes", "No"]'
  outcomePrices: string; // JSON string array: '["0.5", "0.5"]'
  volume: string;
  volume24hr: string;
  active: boolean;
  closed: boolean;
  updatedAt?: string;
  endDate?: string;
}

/**
 * Raw event data from Polymarket API (contains multiple markets)
 */
export interface PolymarketRawEvent {
  id: string;
  title: string;
  slug: string;
  markets: PolymarketRawMarket[];
  active: boolean;
  closed: boolean;
}
