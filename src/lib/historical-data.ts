import { fetchBybit, requireCandleList } from "./bybit-client.ts";
import { normalizeCandles, type Candle, type RawCandle } from "./market.ts";
import { getHistoryCache, setHistoryCache } from "./history-cache.ts";
import {
  DATA_WINDOWS,
  INTERVAL_MS,
  type SupportedInterval,
  type SupportedSymbol,
} from "./strategy-config.ts";

export type HistoryPurpose = "visible" | "live-local" | "live-medium" | "live-macro" | "backtest" | "backtest-context";

export type HistoryResult = {
  candles: Candle[];
  requested: number;
  pages: number;
  oldestTimestamp: number | null;
  newestTimestamp: number | null;
  nextEnd: number | null;
  exhausted: boolean;
  quality: { complete: boolean; gaps: number; duplicates: number; invalid: number; openCandles: number };
  cache: { status: "hit" | "miss" | "incremental"; updatedAt: number | null };
};

const purposeLimit: Record<HistoryPurpose, number> = {
  visible: DATA_WINDOWS.visiblePage,
  "live-local": DATA_WINDOWS.liveLocal,
  "live-medium": DATA_WINDOWS.liveMedium,
  "live-macro": DATA_WINDOWS.liveMacro,
  backtest: DATA_WINDOWS.backtestDefault,
  "backtest-context": DATA_WINDOWS.backtestDefault,
};

export function resolveHistoryLimit(purpose: HistoryPurpose, requested?: number) {
  const fallback = purposeLimit[purpose];
  const maximum = purpose === "backtest-context" ? DATA_WINDOWS.backtestContextMax : purpose === "backtest" ? DATA_WINDOWS.backtestMax :
    purpose === "visible" ? DATA_WINDOWS.visiblePage : DATA_WINDOWS.liveMacro;
  return Math.max(1, Math.min(Math.floor(requested || fallback), maximum));
}

export async function fetchHistoricalCandles({
  symbol,
  interval,
  purpose,
  requested,
  end,
  signal,
}: {
  symbol: SupportedSymbol;
  interval: SupportedInterval;
  purpose: HistoryPurpose;
  requested?: number;
  end?: number;
  signal?: AbortSignal;
}): Promise<HistoryResult> {
  signal?.throwIfAborted();
  const target = resolveHistoryLimit(purpose, requested);
  const step = INTERVAL_MS[interval];
  const closedEnd = Math.min(
    end ?? Number.POSITIVE_INFINITY,
    Math.floor(Date.now() / step) * step - 1,
  );
  const pageSize = DATA_WINDOWS.bybitPageSize;
  const cached = await getHistoryCache(symbol, interval);
  const boundedCache = cached?.candles.filter((candle) => candle.t <= closedEnd) ?? [];
  const expectedLatest = Math.floor(Date.now() / step) * step - step;
  const cacheFresh = !end && boundedCache.at(-1)?.t === expectedLatest;
  if (boundedCache.length >= target && (end !== undefined || cacheFresh)) {
    const selected = boundedCache.slice(-target);
    const quality = assessHistoryQuality(selected, step, target, 0, 0, 0);
    validateHistoryQuality(purpose, selected.length, target, quality);
    return {
      candles: selected, requested: target, pages: 0,
      oldestTimestamp: selected[0]?.t ?? null, newestTimestamp: selected.at(-1)?.t ?? null,
      nextEnd: selected[0] ? selected[0].t - 1 : null,
      exhausted: selected.length < target,
      quality,
      cache: { status: "hit", updatedAt: cached?.updatedAt ?? null },
    };
  }
  const missingRecent = !end && boundedCache.length >= target && boundedCache.at(-1)
    ? Math.max(2, Math.ceil((expectedLatest - boundedCache.at(-1)!.t) / step) + 2)
    : target;
  const fetchTarget = Math.min(target, missingRecent);
  const pageCount = Math.ceil(fetchTarget / pageSize);
  const rows: RawCandle[] = [];
  let pages = 0;

  for (let offset = 0; offset < pageCount; offset += DATA_WINDOWS.historyConcurrency) {
    const indexes = Array.from(
      { length: Math.min(DATA_WINDOWS.historyConcurrency, pageCount - offset) },
      (_, index) => offset + index,
    );
    const batches = await Promise.all(indexes.map(async (pageIndex) => {
      signal?.throwIfAborted();
      const pageEnd = closedEnd - pageIndex * pageSize * step;
      const limit = Math.min(pageSize, fetchTarget - pageIndex * pageSize);
      const result = await fetchBybit(
        `kline?category=linear&symbol=${symbol}&interval=${interval}&end=${pageEnd}&limit=${limit}`,
        3,
        signal,
      );
      return requireCandleList(result, symbol);
    }));
    for (const batch of batches) {
      pages += 1;
      rows.push(...batch);
    }
  }

  signal?.throwIfAborted();
  const fetchedNormalization = normalizeCandles(rows, interval, Date.now(), true);
  const fetched = fetchedNormalization.candles;
  const mergedRows = new Map<number, Candle>();
  let cacheOverlaps = 0;
  for (const candle of cached?.candles ?? []) mergedRows.set(candle.t, candle);
  for (const candle of fetched) {
    if (mergedRows.has(candle.t)) cacheOverlaps += 1;
    mergedRows.set(candle.t, candle);
  }
  const merged = [...mergedRows.values()].sort((a, b) => a.t - b.t).slice(-Math.max(DATA_WINDOWS.backtestMax, DATA_WINDOWS.backtestContextMax));
  signal?.throwIfAborted();
  const stored = await setHistoryCache(symbol, interval, merged);
  const normalized = merged
    .filter((candle) => candle.t <= closedEnd)
    .sort((a, b) => a.t - b.t)
    .slice(-target);
  const oldestTimestamp = normalized[0]?.t ?? null;
  const newestTimestamp = normalized.at(-1)?.t ?? null;
  const quality = assessHistoryQuality(
    normalized,
    step,
    target,
    fetchedNormalization.duplicates + cacheOverlaps,
    fetchedNormalization.invalid,
    fetchedNormalization.openCandles,
  );
  validateHistoryQuality(purpose, normalized.length, target, quality);
  return {
    candles: normalized,
    requested: target,
    pages,
    oldestTimestamp,
    newestTimestamp,
    nextEnd: oldestTimestamp === null ? null : oldestTimestamp - 1,
    exhausted: normalized.length < target,
    quality,
    cache: { status: cached ? "incremental" : "miss", updatedAt: stored.updatedAt },
  };
}

export function assessHistoryQuality(candles: Candle[], step: number, target: number, duplicates = 0, invalid = 0, openCandles = 0) {
  let gaps = 0;
  for (let index = 1; index < candles.length; index += 1) {
    const difference = candles[index].t - candles[index - 1].t;
    if (difference !== step) gaps += Math.max(1, Math.floor(difference / step) - 1);
  }
  return { complete: candles.length === target && gaps === 0 && invalid === 0, gaps, duplicates, invalid, openCandles };
}

export function validateHistoryQuality(purpose: HistoryPurpose, loaded: number, target: number, quality: HistoryResult["quality"]) {
  if (purpose !== "visible" && (quality.gaps > 0 || quality.invalid > 0))
    throw new Error(`History gap or invalid data: ${quality.gaps} gaps, ${quality.invalid} invalid rows`);
  if ((purpose === "backtest" || purpose === "backtest-context") && loaded < target)
    throw new Error(`Incomplete history: ${loaded}/${target} closed candles`);
}
