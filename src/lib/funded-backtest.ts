import { runAdvancedBacktest, type AdvancedBacktestResult } from "./backtest-engine.ts";
import { fetchHistoricalFunding, type HistoricalFundingSeries } from "./historical-funding.ts";
import { fetchHistoricalMarkPrices } from "./historical-mark-price.ts";
import type { Candle } from "./market.ts";
import { fetchHistoricalCandles } from "./historical-data.ts";
import { requiredHistoricalTimeframes, type HistoricalMtfDatasets } from "./historical-mtf.ts";
import { INTERVAL_MS, type SupportedInterval, type SupportedSymbol } from "./strategy-config.ts";

export async function runFundedBacktest(
  symbol: SupportedSymbol,
  interval: SupportedInterval,
  candles: Candle[],
  signal?: AbortSignal,
): Promise<{ result: AdvancedBacktestResult; funding: HistoricalFundingSeries; mtf: { timeframes: SupportedInterval[]; requested: Record<string, number>; loaded: Record<string, number>; complete: boolean } }> {
  if (!candles.length) throw new Error("Insufficient history: 0 candles");
  const from = candles[0].t;
  const to = candles.at(-1)!.t + INTERVAL_MS[interval];
  const timeframes = requiredHistoricalTimeframes(interval);
  const requested = Object.fromEntries(timeframes.map((timeframe) => [timeframe, Math.ceil((to - from) / INTERVAL_MS[timeframe]) + 80]));
  const [rateHistory, mtfHistories] = await Promise.all([
    fetchHistoricalFunding({ symbol, from, to, signal }),
    Promise.all(timeframes.map(async (timeframe) => [timeframe, await fetchHistoricalCandles({
      symbol, interval: timeframe, purpose: "backtest-context", requested: requested[timeframe], end: to - 1, signal,
    })] as const)),
  ]);
  const markHistory = await fetchHistoricalMarkPrices({
    symbol,
    timestamps: rateHistory.points.map((point) => point.timestamp),
    signal,
  });
  signal?.throwIfAborted();
  const markByTimestamp = new Map(markHistory.points.map((point) => [point.timestamp, point.open]));
  const funding: HistoricalFundingSeries = {
    ...rateHistory,
    points: rateHistory.points.map((point) => ({ ...point, markPrice: markByTimestamp.get(point.timestamp) })),
    complete: rateHistory.complete && markHistory.complete,
    rateHistoryComplete: rateHistory.complete,
    markPriceComplete: markHistory.complete,
    markPricePages: markHistory.pages,
  };
  const multiTimeframe = Object.fromEntries(mtfHistories.map(([timeframe, history]) => [timeframe, history.candles])) as HistoricalMtfDatasets;
  const loaded = Object.fromEntries(mtfHistories.map(([timeframe, history]) => [timeframe, history.candles.length]));
  const result = runAdvancedBacktest(symbol, interval, candles, { funding, multiTimeframe });
  return {
    result,
    funding,
    mtf: { timeframes, requested, loaded, complete: result.assumptions.multiTimeframeIncluded },
  };
}
