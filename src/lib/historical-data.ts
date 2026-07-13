import { fetchBybit, requireCandleList } from "./bybit-client.ts";
import { normalizeCandles, type Candle, type RawCandle } from "./market.ts";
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
  const pageCount = Math.ceil(target / pageSize);
  const rows = new Map<string, RawCandle>();
  let pages = 0;

  for (let offset = 0; offset < pageCount; offset += DATA_WINDOWS.historyConcurrency) {
    const indexes = Array.from(
      { length: Math.min(DATA_WINDOWS.historyConcurrency, pageCount - offset) },
      (_, index) => offset + index,
    );
    const batches = await Promise.all(indexes.map(async (pageIndex) => {
      const pageEnd = closedEnd - pageIndex * pageSize * step;
      const limit = Math.min(pageSize, target - pageIndex * pageSize);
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

  const normalized = normalizeCandles([...rows.values()], interval, Date.now(), true).candles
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
  };
}
