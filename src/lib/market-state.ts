import type { Market, RawCandle, SourceHealth } from "./market.ts";

const degradedNames: Record<string, string> = {
  orderbook: "orderbook",
  openInterest: "open-interest",
  longShortRatio: "long-short-ratio",
  funding: "funding-history",
  trades: "public-trades",
};

const updatedAt = (market: Market, source: string) => market.health[source]?.updatedAt ?? 0;
const newerSource = (current: Market, next: Market, source: string) => updatedAt(current, source) > updatedAt(next, source);

export function mergeMarketSnapshots(current: Market | null, next: Market, maximumCandles = 500): Market {
  if (!current || current.symbol !== next.symbol || current.interval !== next.interval) return next;
  const currentIsNewer = current.receivedAt > next.receivedAt;
  const rows = new Map<string, RawCandle>();
  const orderedSources = currentIsNewer ? [next.klines, current.klines] : [current.klines, next.klines];
  for (const source of orderedSources)
    for (const row of source)
      if (Array.isArray(row) && row.length >= 7 && Number.isFinite(Number(row[0]))) rows.set(row[0], row);
  const klines = [...rows.values()].sort((a, b) => Number(b[0]) - Number(a[0])).slice(0, maximumCandles);
  const healthKeys = new Set([...Object.keys(current.health), ...Object.keys(next.health)]);
  const mergedHealth: Record<string, SourceHealth> = {};
  for (const key of healthKeys) mergedHealth[key] = newerSource(current, next, key) ? current.health[key] : next.health[key];
  const ticker = newerSource(current, next, "ticker") ? current.ticker : next.ticker;
  const orderbook = newerSource(current, next, "orderbook") ? current.orderbook : next.orderbook;
  const liquidationRows = new Map<string, Market["liquidations"][number]>();
  for (const item of [...current.liquidations, ...next.liquidations])
    liquidationRows.set(`${item.time}:${item.side}:${item.price}:${item.size}`, item);
  const degraded = Object.entries(degradedNames)
    .filter(([healthKey]) => mergedHealth[healthKey]?.status !== "live")
    .map(([, name]) => name);
  return {
    ...next,
    source: "Bybit REST + WebSocket",
    receivedAt: Math.max(current.receivedAt, next.receivedAt),
    status: degraded.length ? "degraded" : "live",
    degraded,
    klines,
    ticker,
    orderbook,
    liquidations: [...liquidationRows.values()].sort((a, b) => Number(b.time) - Number(a.time)).slice(0, 200),
    health: mergedHealth,
  };
}
