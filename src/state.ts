import type { MarketSnapshot } from './polymarket/types.js';
import { config } from './config.js';

/**
 * Ring buffer for storing market history
 */
export class RingBuffer<T> {
  private buffer: T[];
  private head: number = 0;
  private size: number = 0;
  private readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.buffer = new Array(capacity);
  }

  push(item: T): void {
    this.buffer[this.head] = item;
    this.head = (this.head + 1) % this.capacity;
    if (this.size < this.capacity) {
      this.size++;
    }
  }

  /**
   * Get all items in chronological order (oldest first)
   */
  toArray(): T[] {
    if (this.size === 0) return [];
    
    const result: T[] = [];
    const start = this.size < this.capacity ? 0 : this.head;
    
    for (let i = 0; i < this.size; i++) {
      const index = (start + i) % this.capacity;
      result.push(this.buffer[index]);
    }
    
    return result;
  }

  /**
   * Get the most recent item
   */
  latest(): T | undefined {
    if (this.size === 0) return undefined;
    const index = (this.head - 1 + this.capacity) % this.capacity;
    return this.buffer[index];
  }

  /**
   * Get the second most recent item (previous)
   */
  previous(): T | undefined {
    if (this.size < 2) return undefined;
    const index = (this.head - 2 + this.capacity) % this.capacity;
    return this.buffer[index];
  }

  /**
   * Get the oldest item in the buffer
   */
  oldest(): T | undefined {
    if (this.size === 0) return undefined;
    const index = this.size < this.capacity ? 0 : this.head;
    return this.buffer[index];
  }

  length(): number {
    return this.size;
  }

  clear(): void {
    this.buffer = new Array(this.capacity);
    this.head = 0;
    this.size = 0;
  }
}

/**
 * Market history containing snapshots over time
 */
export interface MarketHistory {
  marketId: string;
  snapshots: RingBuffer<MarketSnapshot>;
}

/**
 * In-memory state manager for all markets
 */
export class StateManager {
  private markets: Map<string, MarketHistory> = new Map();
  private readonly historySize: number;

  constructor(historySize: number = config.historySize) {
    this.historySize = historySize;
  }

  /**
   * Update state with new market snapshot
   */
  update(snapshot: MarketSnapshot): MarketHistory {
    let history = this.markets.get(snapshot.marketId);
    
    if (!history) {
      history = {
        marketId: snapshot.marketId,
        snapshots: new RingBuffer<MarketSnapshot>(this.historySize),
      };
      this.markets.set(snapshot.marketId, history);
    }
    
    history.snapshots.push(snapshot);
    return history;
  }

  /**
   * Get history for a specific market
   */
  getHistory(marketId: string): MarketHistory | undefined {
    return this.markets.get(marketId);
  }

  /**
   * Get all market histories
   */
  getAllHistories(): MarketHistory[] {
    return Array.from(this.markets.values());
  }

  /**
   * Get all market IDs
   */
  getMarketIds(): string[] {
    return Array.from(this.markets.keys());
  }

  /**
   * Clear all state
   */
  clear(): void {
    this.markets.clear();
  }

  /**
   * Remove inactive markets that haven't been updated in a while
   */
  pruneInactive(maxAgeMs: number): number {
    const now = Date.now();
    let pruned = 0;
    
    for (const [marketId, history] of this.markets.entries()) {
      const latest = history.snapshots.latest();
      if (latest && now - latest.ts > maxAgeMs) {
        this.markets.delete(marketId);
        pruned++;
      }
    }
    
    return pruned;
  }

  /**
   * Export state for persistence
   */
  export(): Record<string, MarketSnapshot[]> {
    const result: Record<string, MarketSnapshot[]> = {};
    
    for (const [marketId, history] of this.markets.entries()) {
      result[marketId] = history.snapshots.toArray();
    }
    
    return result;
  }

  /**
   * Import state from persistence
   */
  import(data: Record<string, MarketSnapshot[]>): void {
    for (const [marketId, snapshots] of Object.entries(data)) {
      const history: MarketHistory = {
        marketId,
        snapshots: new RingBuffer<MarketSnapshot>(this.historySize),
      };
      
      for (const snapshot of snapshots) {
        history.snapshots.push(snapshot);
      }
      
      this.markets.set(marketId, history);
    }
  }

  /**
   * Get market count
   */
  size(): number {
    return this.markets.size;
  }
}

// Singleton instance
export const stateManager = new StateManager();

