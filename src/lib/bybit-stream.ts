import type { Market, RawCandle } from "./market.ts";

export type StreamEvent =
  | { type: "ticker"; symbol: string; interval: string; data: Partial<Market["ticker"]>; receivedAt: number }
  | { type: "orderbook"; symbol: string; interval: string; bids: string[][]; asks: string[][]; receivedAt: number }
  | { type: "kline"; symbol: string; interval: string; candle: RawCandle; confirmed: boolean; receivedAt: number }
  | { type: "liquidation"; symbol: string; interval: string; items: Market["liquidations"]; receivedAt: number }
  | { type: "public-trade"; symbol: string; interval: string; items: { id: string; price: string; size: string; notional: number; side: "Buy" | "Sell"; time: string; sequence: number | null; blockTrade: boolean }[]; receivedAt: number };

export type StreamUpdate = StreamEvent | {
  type: "orderbook-update";
  symbol: string;
  interval: string;
  snapshot: boolean;
  bids: string[][];
  asks: string[][];
  updateId: number;
  sequence: number;
  exchangeTimestamp: number | null;
  engineTimestamp: number | null;
  receivedAt: number;
};
export type OrderBookStreamUpdate = Extract<StreamUpdate, { type: "orderbook-update" }>;

const finiteString = (value: unknown, positive = false) =>
  typeof value === "string" && value.length > 0 && Number.isFinite(Number(value)) && (!positive || Number(value) > 0);
const object = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const bookRows = (value: unknown) => Array.isArray(value) ? value.flatMap((row) =>
  Array.isArray(row) && row.length >= 2 && finiteString(row[0], true) && finiteString(row[1]) && Number(row[1]) >= 0
    ? [[row[0], row[1]] as string[]]
    : []) : [];

export function parseBybitStreamMessage(payload: unknown, symbol: string, interval: string, receivedAt: number): StreamUpdate | null {
  const message = object(payload);
  if (!message || typeof message.topic !== "string") return null;
  if (message.topic === `tickers.${symbol}`) {
    const data = object(message.data);
    if (!data) return null;
    const ticker: Partial<Market["ticker"]> = {};
    const keys = ["lastPrice", "price24hPcnt", "turnover24h", "fundingRate", "nextFundingTime", "openInterest"] as const;
    for (const key of keys) if (finiteString(data[key], key === "lastPrice")) ticker[key] = data[key] as string;
    return Object.keys(ticker).length ? { type: "ticker", symbol, interval, data: ticker, receivedAt } : null;
  }
  if (message.topic === `orderbook.50.${symbol}`) {
    const data = object(message.data);
    if (!data) return null;
    const bids = bookRows(data.b), asks = bookRows(data.a);
    if (!bids.length && !asks.length) return null;
    const updateId = Number(data.u), sequence = Number(data.seq), exchangeTimestamp = Number(message.ts), engineTimestamp = Number(message.cts);
    if (!Number.isInteger(updateId) || updateId < 0 || !Number.isInteger(sequence) || sequence < 0) return null;
    return { type: "orderbook-update", symbol, interval, snapshot: message.type === "snapshot", bids, asks, updateId, sequence, exchangeTimestamp: Number.isInteger(exchangeTimestamp) ? exchangeTimestamp : null, engineTimestamp: Number.isInteger(engineTimestamp) ? engineTimestamp : null, receivedAt };
  }
  if (message.topic === `kline.${interval}.${symbol}`) {
    const item = Array.isArray(message.data) ? object(message.data[0]) : null;
    if (!item) return null;
    const values = [item.start, item.open, item.high, item.low, item.close, item.volume, item.turnover ?? "0"];
    if (!Number.isInteger(Number(values[0])) || Number(values[0]) <= 0 ||
      !values.slice(1, 5).every((value) => finiteString(String(value), true)) ||
      !values.slice(5).every((value) => finiteString(String(value)) && Number(value) >= 0)) return null;
    const candle = values.map(String) as RawCandle;
    if (Number(candle[2]) < Math.max(Number(candle[1]), Number(candle[4])) || Number(candle[3]) > Math.min(Number(candle[1]), Number(candle[4]))) return null;
    return { type: "kline", symbol, interval, candle, confirmed: item.confirm === true, receivedAt };
  }
  if (message.topic === `allLiquidation.${symbol}`) {
    const rows = Array.isArray(message.data) ? message.data : [message.data];
    const items = rows.flatMap((value) => {
      const item = object(value);
      if (!item || !finiteString(String(item.p), true) || !finiteString(String(item.v)) || Number(item.v) <= 0 ||
        (item.S !== "Buy" && item.S !== "Sell") || !Number.isInteger(Number(item.T)) || Number(item.T) <= 0) return [];
      return [{ price: String(item.p), size: String(item.v), side: item.S, time: String(item.T) }];
    });
    return items.length ? { type: "liquidation", symbol, interval, items, receivedAt } : null;
  }
  if (message.topic === `publicTrade.${symbol}`) {
    const rows = Array.isArray(message.data) ? message.data : [message.data];
    const items = rows.flatMap((value) => {
      const item = object(value);
      if (!item || !finiteString(String(item.p), true) || !finiteString(String(item.v), true) ||
        (item.S !== "Buy" && item.S !== "Sell") || !Number.isInteger(Number(item.T)) || Number(item.T) <= 0 || typeof item.i !== "string") return [];
      const sequence = Number(item.seq);
      return [{ id: item.i, price: String(item.p), size: String(item.v), notional: Number(item.p) * Number(item.v), side: item.S as "Buy" | "Sell", time: String(item.T), sequence: Number.isInteger(sequence) ? sequence : null, blockTrade: item.BT === true }];
    });
    return items.length ? { type: "public-trade", symbol, interval, items, receivedAt } : null;
  }
  return null;
}

export class BybitOrderBook {
  private bids = new Map<string, string>();
  private asks = new Map<string, string>();
  private lastUpdateId = -1;
  private lastSequence = -1;
  private synchronized = false;
  private lastExchangeTimestamp: number | null = null;
  private lastEngineTimestamp: number | null = null;
  private lastReceivedAt: number | null = null;
  private lastGapAt: number | null = null;
  private duplicateCount = 0;
  private outOfOrderCount = 0;
  private gapCount = 0;
  private reconnectCount = 0;

  apply(update: OrderBookStreamUpdate):
    | { status: "applied"; bids: string[][]; asks: string[][] }
    | { status: "ignored"; reason: "duplicate" | "out-of-order" }
    | { status: "gap"; expectedUpdateId: number; actualUpdateId: number } {
    if (update.snapshot || update.updateId === 1) {
      this.bids.clear(); this.asks.clear(); this.synchronized = true;
    } else if (!this.synchronized) {
      this.gapCount += 1; this.lastGapAt = update.receivedAt;
      return { status: "gap", expectedUpdateId: this.lastUpdateId + 1, actualUpdateId: update.updateId };
    } else if (update.updateId === this.lastUpdateId) {
      this.duplicateCount += 1;
      return { status: "ignored", reason: "duplicate" };
    } else if (update.updateId < this.lastUpdateId || update.sequence <= this.lastSequence) {
      this.outOfOrderCount += 1;
      return { status: "ignored", reason: "out-of-order" };
    } else if (update.updateId > this.lastUpdateId + 1) {
      this.synchronized = false; this.gapCount += 1; this.lastGapAt = update.receivedAt;
      return { status: "gap", expectedUpdateId: this.lastUpdateId + 1, actualUpdateId: update.updateId };
    }
    this.lastUpdateId = update.updateId; this.lastSequence = update.sequence;
    this.lastExchangeTimestamp = update.exchangeTimestamp;
    this.lastEngineTimestamp = update.engineTimestamp;
    this.lastReceivedAt = update.receivedAt;
    const applySide = (side: Map<string, string>, rows: string[][]) => rows.forEach(([price, size]) => +size === 0 ? side.delete(price) : side.set(price, size));
    applySide(this.bids, update.bids); applySide(this.asks, update.asks);
    return { status: "applied", bids: [...this.bids].sort((a, b) => +b[0] - +a[0]).slice(0, 50), asks: [...this.asks].sort((a, b) => +a[0] - +b[0]).slice(0, 50) };
  }

  markDisconnected() {
    this.synchronized = false;
    this.reconnectCount += 1;
  }

  diagnostics(now = Date.now()): OrderBookDiagnostics {
    const ageMs = this.lastReceivedAt === null ? null : Math.max(0, now - this.lastReceivedAt);
    const recentGap = this.lastGapAt !== null && now - this.lastGapAt < 60_000;
    const state: OrderBookDiagnostics["state"] = !this.synchronized
      ? "DISCONNECTED"
      : ageMs !== null && ageMs > 15_000
        ? "STALE"
        : recentGap
          ? "DEGRADED"
          : "HEALTHY";
    return {
      state, synchronized: this.synchronized, lastUpdateId: this.lastUpdateId < 0 ? null : this.lastUpdateId,
      lastSequence: this.lastSequence < 0 ? null : this.lastSequence, exchangeTimestamp: this.lastExchangeTimestamp,
      engineTimestamp: this.lastEngineTimestamp, receivedAt: this.lastReceivedAt, ageMs,
      latencyMs: this.lastEngineTimestamp === null || this.lastReceivedAt === null ? null : Math.max(0, this.lastReceivedAt - this.lastEngineTimestamp),
      duplicateCount: this.duplicateCount, outOfOrderCount: this.outOfOrderCount, gapCount: this.gapCount, reconnectCount: this.reconnectCount,
    };
  }
}

export type OrderBookDiagnostics = {
  state: "HEALTHY" | "DEGRADED" | "STALE" | "DISCONNECTED";
  synchronized: boolean;
  lastUpdateId: number | null;
  lastSequence: number | null;
  exchangeTimestamp: number | null;
  engineTimestamp: number | null;
  receivedAt: number | null;
  ageMs: number | null;
  latencyMs: number | null;
  duplicateCount: number;
  outOfOrderCount: number;
  gapCount: number;
  reconnectCount: number;
};
