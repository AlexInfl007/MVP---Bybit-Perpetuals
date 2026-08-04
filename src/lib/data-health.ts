import type { StreamStatus } from "@/hooks/use-bybit-stream";
import { normalizeCandles, type Market } from "./market.ts";
import type { OrderBookDiagnostics } from "./bybit-stream.ts";

export type CacheHealthSnapshot = {
  symbol: string;
  interval: string;
  history: {
    storage: string;
    candles: number;
    updatedAt: number | null;
    oldestTimestamp: number | null;
    newestTimestamp: number | null;
  };
  validation: {
    storage: string;
    entries: number;
    ttlMs: number;
    exact: { calculatedAt: number; status: string; liveAllowed: boolean; candles: number } | null;
  };
};

export type DataHealthRow = {
  name: string;
  value: string;
  detail: string;
};

export function formatAge(ms: number | null | undefined) {
  if (!Number.isFinite(ms) || ms === null || ms === undefined) return "unknown";
  if (ms < 1_000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)} min`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

export function getMarketSourceTimestamp(market: Market, source: string) {
  switch (source) {
    case "klines":
      return normalizeCandles(market.klines, market.interval, market.receivedAt, true).candles.at(-1)?.t ?? null;
    case "ticker":
      return market.receivedAt;
    case "orderbook":
      return Number.isFinite(market.orderbook.ts) ? market.orderbook.ts : null;
    case "openInterest":
      return Number(market.oi[0]?.timestamp ?? NaN) || null;
    case "longShortRatio":
      return Number(market.ratio[0]?.timestamp ?? NaN) || null;
    case "funding":
      return Number(market.funding[0]?.fundingRateTimestamp ?? NaN) || null;
    case "trades":
      return Number(market.trades[0]?.time ?? NaN) || null;
    default:
      return null;
  }
}

export function deriveDataHealthRows(market: Market | null, streamStatus: StreamStatus, now: number, cacheHealth: CacheHealthSnapshot | null, orderBookHealth: OrderBookDiagnostics | null = null): DataHealthRow[] {
  if (!market) return [];
  const normalized = normalizeCandles(market.klines, market.interval, market.receivedAt, false);
  const closed = normalizeCandles(market.klines, market.interval, market.receivedAt, true).candles;
  const restDelay = now ? Math.max(0, now - market.receivedAt) : 0;
  const orderbookTs = getMarketSourceTimestamp(market, "orderbook");
  const oiTs = getMarketSourceTimestamp(market, "openInterest");
  const fundingTs = getMarketSourceTimestamp(market, "funding");
  const tradesTs = getMarketSourceTimestamp(market, "trades");

  return [
    { name: "REST SNAPSHOT DELAY", value: now ? `${restDelay.toLocaleString()} ms` : "MEASURING", detail: new Date(market.receivedAt).toLocaleString("ru-RU") },
    { name: "WEBSOCKET", value: streamStatus.toUpperCase(), detail: "New signals pause when stale or disconnected" },
    { name: "LAST CLOSED CANDLE", value: closed.at(-1) ? new Date(closed.at(-1)!.t).toLocaleString("ru-RU") : "UNAVAILABLE", detail: `${closed.length} validated closed rows` },
    { name: "CANDLE CONTINUITY", value: `${normalized.gaps} gaps`, detail: `${normalized.duplicates} duplicates · ${normalized.invalid} invalid · ${normalized.openCandles} open` },
    { name: "ORDER BOOK FRESHNESS", value: formatAge(orderbookTs === null ? null : now - orderbookTs), detail: orderbookTs ? `Exchange ts ${new Date(orderbookTs).toLocaleString("ru-RU")}` : "No order book timestamp available" },
    { name: "LOCAL ORDER BOOK", value: orderBookHealth?.state ?? "CONNECTING", detail: orderBookHealth ? `u ${orderBookHealth.lastUpdateId ?? "—"} · seq ${orderBookHealth.lastSequence ?? "—"} · latency ${formatAge(orderBookHealth.latencyMs)}` : "Waiting for a validated WebSocket snapshot" },
    { name: "ORDER BOOK INTEGRITY", value: orderBookHealth ? `${orderBookHealth.gapCount} gaps` : "MEASURING", detail: orderBookHealth ? `${orderBookHealth.duplicateCount} duplicates · ${orderBookHealth.outOfOrderCount} out of order · ${orderBookHealth.reconnectCount} reconnects` : "Sequence diagnostics are not available yet" },
    { name: "OI FRESHNESS", value: formatAge(oiTs === null ? null : now - oiTs), detail: oiTs ? `Latest OI sample ${new Date(oiTs).toLocaleString("ru-RU")}` : "No open-interest sample available" },
    { name: "FUNDING FRESHNESS", value: formatAge(fundingTs === null ? null : now - fundingTs), detail: fundingTs ? `Latest funding sample ${new Date(fundingTs).toLocaleString("ru-RU")}` : "No funding sample available" },
    { name: "TRADES FRESHNESS", value: formatAge(tradesTs === null ? null : now - tradesTs), detail: tradesTs ? `Latest public trade ${new Date(tradesTs).toLocaleString("ru-RU")}` : "No recent trade sample available" },
    {
      name: "HISTORY CACHE",
      value: cacheHealth ? `${cacheHealth.history.candles.toLocaleString()} candles` : "CHECKING",
      detail: cacheHealth
        ? `${cacheHealth.history.storage} · updated ${cacheHealth.history.updatedAt ? new Date(cacheHealth.history.updatedAt).toLocaleString("ru-RU") : "never"}`
        : "Initial 900 · page 1,000 · client cap 5,000",
    },
    {
      name: "VALIDATION CACHE",
      value: cacheHealth?.validation.exact?.status ?? "NOT CACHED",
      detail: cacheHealth
        ? `${cacheHealth.validation.storage} · ${cacheHealth.validation.entries} matrix entries · TTL ${(cacheHealth.validation.ttlMs / 3_600_000).toFixed(0)}h`
        : "Versioned by symbol, timeframe, candles, strategy and parameters",
    },
    {
      name: "FALLBACKS",
      value: market.degraded.length ? `${market.degraded.length} degraded` : "NONE",
      detail: market.degraded.length ? market.degraded.join(", ") : "All requested live sources are available",
    },
  ];
}
