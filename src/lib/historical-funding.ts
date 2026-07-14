import { fetchBybit, requireList, type BybitResult } from "./bybit-client.ts";
import type { SupportedSymbol } from "./strategy-config.ts";

export type HistoricalFundingPoint = {
  timestamp: number;
  rate: number;
  markPrice?: number;
};

export type HistoricalFundingSeries = {
  points: HistoricalFundingPoint[];
  from: number;
  to: number;
  pages: number;
  complete: boolean;
  rateHistoryComplete?: boolean;
  markPriceComplete?: boolean;
  markPricePages?: number;
  source: "Bybit V5 public funding history";
};

type FundingFetcher = (path: string, attempts?: number, signal?: AbortSignal) => Promise<BybitResult>;

export function normalizeFundingRows(result: BybitResult, symbol: string): HistoricalFundingPoint[] {
  const rows = requireList(result, "funding history");
  return rows.map((row) => {
    const rowSymbol = row.symbol;
    const timestamp = Number(row.fundingRateTimestamp);
    const rate = Number(row.fundingRate);
    if (rowSymbol !== symbol || !Number.isFinite(timestamp) || timestamp <= 0 || !Number.isFinite(rate))
      throw new Error("funding history row schema mismatch");
    return { timestamp, rate };
  });
}

export async function fetchHistoricalFunding({
  symbol,
  from,
  to,
  fetcher = fetchBybit,
  maxPages = 250,
  signal,
}: {
  symbol: SupportedSymbol;
  from: number;
  to: number;
  fetcher?: FundingFetcher;
  maxPages?: number;
  signal?: AbortSignal;
}): Promise<HistoricalFundingSeries> {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from)
    throw new Error("Invalid funding history range");
  const rowsByTimestamp = new Map<number, HistoricalFundingPoint>();
  let cursor = to;
  let pages = 0;
  let exhausted = false;
  let reachedStart = false;

  while (cursor >= from && pages < maxPages) {
    signal?.throwIfAborted();
    const result = await fetcher(`funding/history?category=linear&symbol=${symbol}&endTime=${Math.floor(cursor)}&limit=200`, 3, signal);
    const page = normalizeFundingRows(result, symbol);
    pages += 1;
    if (!page.length) {
      exhausted = true;
      break;
    }
    for (const point of page)
      if (point.timestamp >= from && point.timestamp <= to) rowsByTimestamp.set(point.timestamp, point);
    const oldest = Math.min(...page.map((point) => point.timestamp));
    if (oldest <= from) {
      reachedStart = true;
      break;
    }
    if (page.length < 200) {
      exhausted = true;
      break;
    }
    if (oldest >= cursor) break;
    cursor = oldest - 1;
  }

  const points = [...rowsByTimestamp.values()].sort((a, b) => a.timestamp - b.timestamp);
  return {
    points,
    from,
    to,
    pages,
    complete: points.length > 0 && (reachedStart || exhausted),
    source: "Bybit V5 public funding history",
  };
}
