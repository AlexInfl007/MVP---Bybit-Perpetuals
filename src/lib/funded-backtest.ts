import { runAdvancedBacktest, type AdvancedBacktestResult } from "./backtest-engine.ts";
import { fetchHistoricalFunding, type HistoricalFundingSeries } from "./historical-funding.ts";
import { fetchHistoricalMarkPrices } from "./historical-mark-price.ts";
import type { Candle } from "./market.ts";
import { INTERVAL_MS, type SupportedInterval, type SupportedSymbol } from "./strategy-config.ts";

export async function runFundedBacktest(
  symbol: SupportedSymbol,
  interval: SupportedInterval,
  candles: Candle[],
  signal?: AbortSignal,
): Promise<{ result: AdvancedBacktestResult; funding: HistoricalFundingSeries }> {
  if (!candles.length) throw new Error("Insufficient history: 0 candles");
  const rateHistory = await fetchHistoricalFunding({
    symbol,
    from: candles[0].t,
    to: candles.at(-1)!.t + INTERVAL_MS[interval],
    signal,
  });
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
  return { result: runAdvancedBacktest(symbol, interval, candles, { funding }), funding };
}
