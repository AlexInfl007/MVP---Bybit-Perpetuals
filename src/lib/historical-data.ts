import { fetchBybit, requireCandleList } from "./bybit-client.ts";
import { normalizeCandles, type Candle, type RawCandle } from "./market.ts";
import { getHistoryCache, setHistoryCache } from "./history-cache.ts";
import {
  DATA_WINDOWS,
  INTERVAL_MS,
  type SupportedInterval,
  type SupportedSymbol,
} from "./strategy-config.ts";

export type HistoryPurpose = "visible" | "live-local" | "live-medium" | "live-macro" | "backtest";

export type HistoryResult = {
  candles: Candle[];
  requested: number;
  pages: number;
  oldestTimestamp: number | null;
  newestTimestamp: number | null;
  nextEnd: number | null;
  exhausted: boolean;
  cache: { status: "hit" | "miss" | "incremental"; updatedAt: number | null };
};

const purposeLimit: Record<HistoryPurpose, number> = {
  visible: DATA_WINDOWS.visiblePage,
  "live-local": DATA_WINDOWS.liveLocal,
  "live-medium": DATA_WINDOWS.liveMedium,
  "live-macro": DATA_WINDOWS.liveMacro,
  backtest: DATA_WINDOWS.backtestDefault,
};

export function resolveHistoryLimit(purpose: HistoryPurpose, requested?: number) {
  const fallback = purposeLimit[purpose];
  const maximum = purpose === "backtest" ? DATA_WINDOWS.backtestMax :
    purpose === "visible" ? DATA_WINDOWS.visiblePage : DATA_WINDOWS.liveMacro;
  return Math.max(1, Math.min(Math.floor(requested || fallback), maximum));
}

export async function fetchHistoricalCandles({
  symbol,
  interval,
  purpose,
  requested,
  end,
}: {
  symbol: SupportedSymbol;
  interval: SupportedInterval;
  purpose: HistoryPurpose;
  requested?: number;
  end?: number;
}): Promise<HistoryResult> {
  const target = resolveHistoryLimit(purpose, requested);
  const step = INTERVAL_MS[interval];
  const closedEnd = Math.min(
    end ?? Number.POSITIVE_INFINITY,
    Math.floor(Date.now() / step) * step - 1,
  );
  const pageSize = DATA_WINDOWS.bybitPageSize;
  const cached = getHistoryCache(symbol, interval);
  const boundedCache = cached?.candles.filter((candle) => candle.t <= closedEnd) ?? [];
  const expectedLatest = Math.floor(Date.now() / step) * step - step;
  const cacheFresh = !end && boundedCache.at(-1)?.t === expectedLatest;
  if (boundedCache.length >= target && (end !== undefined || cacheFresh)) {
    const selected = boundedCache.slice(-target);
    return {
      candles: selected, requested: target, pages: 0,
      oldestTimestamp: selected[0]?.t ?? null, newestTimestamp: selected.at(-1)?.t ?? null,
      nextEnd: selected[0] ? selected[0].t - 1 : null,
      exhausted: selected.length < target,
      cache: { status: "hit", updatedAt: cached?.updatedAt ?? null },
    };
  }
  const missingRecent = !end && boundedCache.length >= target && boundedCache.at(-1)
    ? Math.max(2, Math.ceil((expectedLatest - boundedCache.at(-1)!.t) / step) + 2)
    : target;
  const fetchTarget = Math.min(target, missingRecent);
  const pageCount = Math.ceil(fetchTarget / pageSize);
  const rows = new Map<string, RawCandle>();
  let pages = 0;

  for (let offset = 0; offset < pageCount; offset += DATA_WINDOWS.historyConcurrency) {
    const indexes = Array.from(
      { length: Math.min(DATA_WINDOWS.historyConcurrency, pageCount - offset) },
      (_, index) => offset + index,
    );
    const batches = await Promise.all(indexes.map(async (pageIndex) => {
      const pageEnd = closedEnd - pageIndex * pageSize * step;
      const limit = Math.min(pageSize, fetchTarget - pageIndex * pageSize);
      const result = await fetchBybit(
        `kline?category=linear&symbol=${symbol}&interval=${interval}&end=${pageEnd}&limit=${limit}`,
      );
      return requireCandleList(result) as RawCandle[];
    }));
    for (const batch of batches) {
      pages += 1;
      for (const row of batch) rows.set(row[0], row);
    }
  }

  const fetched = normalizeCandles([...rows.values()], interval, Date.now(), true).candles;
  const mergedRows = new Map<number, Candle>();
  for (const candle of [...(cached?.candles ?? []), ...fetched]) mergedRows.set(candle.t, candle);
  const merged = [...mergedRows.values()].sort((a, b) => a.t - b.t).slice(-DATA_WINDOWS.backtestMax);
  const stored = setHistoryCache(symbol, interval, merged);
  const normalized = merged
    .filter((candle) => candle.t <= closedEnd)
    .sort((a, b) => a.t - b.t)
    .slice(-target);
  const oldestTimestamp = normalized[0]?.t ?? null;
  const newestTimestamp = normalized.at(-1)?.t ?? null;
  return {
    candles: normalized,
    requested: target,
    pages,
    oldestTimestamp,
    newestTimestamp,
    nextEnd: oldestTimestamp === null ? null : oldestTimestamp - 1,
    exhausted: normalized.length < target,
    cache: { status: cached ? "incremental" : "miss", updatedAt: stored.updatedAt },
  };
}
