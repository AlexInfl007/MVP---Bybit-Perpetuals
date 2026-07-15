import type { BacktestTrade, SegmentResult, TradeOutcome } from "./backtest-engine.ts";
import type { MarketRegime, SetupId, TradeDirection } from "./market.ts";

export type HistoricalSignalPartition = "TRAIN" | "VALIDATION" | "OUT_OF_SAMPLE";

export type HistoricalSignalOpportunity = {
  id: string;
  source: "HISTORICAL_BACKTEST";
  partition: HistoricalSignalPartition;
  symbol: string;
  interval: string;
  setup: SetupId;
  direction: TradeDirection;
  regime: MarketRegime;
  signalTime: number;
  entryTime: number;
  exitTime: number;
  entry: number;
  stop: number;
  target: number;
  resultR: number;
  outcome: TradeOutcome;
  profitable: boolean;
  executionCostR: number;
  fundingCostR: number;
  holdingCandles: number;
};

export type HistoricalSignalStats = {
  total: number;
  profitable: number;
  unprofitable: number;
  timeExits: number;
  winRate: number;
  expectancyR: number;
  netR: number;
  profitFactor: number;
};

function opportunity(symbol: string, interval: string, partition: HistoricalSignalPartition, trade: BacktestTrade): HistoricalSignalOpportunity {
  return {
    id: `historical-${symbol}-${interval}-${trade.signalTime}-${trade.setup}`,
    source: "HISTORICAL_BACKTEST",
    partition,
    symbol,
    interval,
    setup: trade.setup,
    direction: trade.direction,
    regime: trade.regime,
    signalTime: trade.signalTime,
    entryTime: trade.entryTime,
    exitTime: trade.exitTime,
    entry: trade.entry,
    stop: trade.stop,
    target: trade.target,
    resultR: trade.resultR,
    outcome: trade.outcome,
    profitable: trade.resultR > 0,
    executionCostR: trade.executionCostR,
    fundingCostR: trade.fundingCostR,
    holdingCandles: trade.holdingCandles,
  };
}

export function collectHistoricalSignalOpportunities(symbol: string, interval: string, segments: {
  train: Pick<SegmentResult, "tradeLog">;
  validation: Pick<SegmentResult, "tradeLog">;
  outOfSample: Pick<SegmentResult, "tradeLog">;
}): HistoricalSignalOpportunity[] {
  return [
    ...segments.train.tradeLog.map((trade) => opportunity(symbol, interval, "TRAIN", trade)),
    ...segments.validation.tradeLog.map((trade) => opportunity(symbol, interval, "VALIDATION", trade)),
    ...segments.outOfSample.tradeLog.map((trade) => opportunity(symbol, interval, "OUT_OF_SAMPLE", trade)),
  ].sort((a, b) => b.signalTime - a.signalTime);
}

export function calculateHistoricalSignalStats(records: HistoricalSignalOpportunity[]): HistoricalSignalStats {
  if (!records.length) return { total: 0, profitable: 0, unprofitable: 0, timeExits: 0, winRate: 0, expectancyR: 0, netR: 0, profitFactor: 0 };
  const profitable = records.filter((record) => record.profitable).length;
  const netR = records.reduce((sum, record) => sum + record.resultR, 0);
  const grossProfit = records.reduce((sum, record) => sum + Math.max(0, record.resultR), 0);
  const grossLoss = Math.abs(records.reduce((sum, record) => sum + Math.min(0, record.resultR), 0));
  return {
    total: records.length,
    profitable,
    unprofitable: records.length - profitable,
    timeExits: records.filter((record) => record.outcome === "TIME_EXIT").length,
    winRate: profitable / records.length * 100,
    expectancyR: netR / records.length,
    netR,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Number.POSITIVE_INFINITY : 0,
  };
}
