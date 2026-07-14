import { fetchBybit, type BybitResult } from "./bybit-client.ts";
import type { SupportedSymbol } from "./strategy-config.ts";

export type HistoricalMarkPrice = { timestamp: number; open: number };
export type HistoricalMarkPriceSeries = {
  points: HistoricalMarkPrice[];
  pages: number;
  complete: boolean;
  missingTimestamps: number[];
  source: "Bybit V5 mark-price kline";
};

type MarkPriceFetcher = (path: string, attempts?: number, signal?: AbortSignal) => Promise<BybitResult>;
const HOUR_MS = 3_600_000;
const PAGE_SIZE = 1_000;

export function normalizeMarkPriceRows(result: BybitResult): HistoricalMarkPrice[] {
  if (!Array.isArray(result.list)) throw new Error("mark-price kline list schema mismatch");
  return result.list.map((row) => {
    if (!Array.isArray(row) || row.length < 5 || row.slice(0, 5).some((value) => typeof value !== "string" || !value.length))
      throw new Error("mark-price kline row schema mismatch");
    const timestamp = Number(row[0]);
    const open = Number(row[1]);
    if (!Number.isFinite(timestamp) || timestamp <= 0 || !Number.isFinite(open) || open <= 0)
      throw new Error("mark-price kline row schema mismatch");
    return { timestamp, open };
  });
}

export async function fetchHistoricalMarkPrices({
  symbol,
  timestamps,
  fetcher = fetchBybit,
  concurrency = 4,
  signal,
}: {
  symbol: SupportedSymbol;
  timestamps: number[];
  fetcher?: MarkPriceFetcher;
  concurrency?: number;
  signal?: AbortSignal;
}): Promise<HistoricalMarkPriceSeries> {
  const required = [...new Set(timestamps.filter((timestamp) => Number.isFinite(timestamp) && timestamp > 0))].sort((a, b) => a - b);
  if (!required.length) return { points: [], pages: 0, complete: true, missingTimestamps: [], source: "Bybit V5 mark-price kline" };
  const first = required[0];
  const last = required.at(-1)!;
  const target = Math.floor((last - first) / HOUR_MS) + 1;
  const pageCount = Math.ceil(target / PAGE_SIZE);
  const byTimestamp = new Map<number, HistoricalMarkPrice>();
  let pages = 0;
  for (let offset = 0; offset < pageCount; offset += concurrency) {
    const indexes = Array.from({ length: Math.min(concurrency, pageCount - offset) }, (_, index) => offset + index);
    const batches = await Promise.all(indexes.map(async (pageIndex) => {
      signal?.throwIfAborted();
      const end = last - pageIndex * PAGE_SIZE * HOUR_MS;
      const limit = Math.min(PAGE_SIZE, target - pageIndex * PAGE_SIZE);
      return normalizeMarkPriceRows(await fetcher(`mark-price-kline?category=linear&symbol=${symbol}&interval=60&end=${end}&limit=${limit}`, 3, signal));
    }));
    for (const batch of batches) {
      pages += 1;
      for (const point of batch) byTimestamp.set(point.timestamp, point);
    }
  }
  const missingTimestamps = required.filter((timestamp) => !byTimestamp.has(timestamp));
  return {
    points: required.flatMap((timestamp) => byTimestamp.has(timestamp) ? [byTimestamp.get(timestamp)!] : []),
    pages,
    complete: missingTimestamps.length === 0,
    missingTimestamps,
    source: "Bybit V5 mark-price kline",
  };
}
