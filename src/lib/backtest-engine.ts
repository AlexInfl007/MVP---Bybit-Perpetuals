import {
  detectCandidate,
  normalizeCandles,
  type Candle,
  type MarketRegime,
  type RawCandle,
  type SetupId,
} from "./market.ts";
import { STRATEGY } from "./strategy-config.ts";

export type TradeOutcome = "TARGET" | "STOP" | "TIME_EXIT";
export type BacktestTrade = {
  setup: SetupId;
  regime: MarketRegime;
  signalTime: number;
  entryTime: number;
  exitTime: number;
  entry: number;
  stop: number;
  target: number;
  resultR: number;
  outcome: TradeOutcome;
};
export type BacktestMetrics = {
  trades: number; wins: number; losses: number; winRate: number; expectancyR: number;
  profitFactor: number; netR: number; maxDrawdownR: number; averageWinR: number; averageLossR: number;
};
export type SegmentResult = BacktestMetrics & { from: number; to: number; tradeLog: BacktestTrade[] };
export type WalkForwardFold = { trainFrom: number; trainTo: number; testFrom: number; testTo: number; train: BacktestMetrics; test: BacktestMetrics };
export type AdvancedBacktestResult = {
  symbol: string;
  interval: string;
  candles: number;
  from: number;
  to: number;
  train: SegmentResult;
  validation: SegmentResult;
  outOfSample: SegmentResult;
  walkForward: WalkForwardFold[];
  bySetup: Record<string, BacktestMetrics>;
  byRegime: Record<string, BacktestMetrics>;
  verdict: "PASS" | "REJECT" | "INSUFFICIENT_SAMPLE";
  confidence: number;
  overfitWarning: boolean;
  assumptions: {
    feeBpsPerSide: number;
    slippageBpsPerSide: number;
    spreadBpsPerSide: number;
    targetR: number;
    maxHoldingCandles: number;
    fundingIncluded: boolean;
    sameCandlePolicy: "STOP_FIRST";
  };
  methodology: { trainPercent: number; validationPercent: number; testPercent: number; strategyVersion: string; parameterVersion: string };
};

const emptyMetrics = (): BacktestMetrics => ({
  trades: 0, wins: 0, losses: 0, winRate: 0, expectancyR: 0, profitFactor: 0,
  netR: 0, maxDrawdownR: 0, averageWinR: 0, averageLossR: 0,
});

export function rawToCandles(rows: RawCandle[], interval = "15", now = Date.now()): Candle[] {
  return normalizeCandles(rows, interval, now, true).candles;
}

export function resolveTrade(
  future: Candle[],
  entry: number,
  stop: number,
  target: number,
  costR: number,
): { resultR: number; outcome: TradeOutcome; exitIndex: number } {
  const risk = entry - stop;
  for (let index = 0; index < future.length; index += 1) {
    const candle = future[index];
    const stopped = candle.l <= stop;
    const targeted = candle.h >= target;
    if (stopped) return { resultR: -1 - costR, outcome: "STOP", exitIndex: index };
    if (targeted) return { resultR: (target - entry) / risk - costR, outcome: "TARGET", exitIndex: index };
  }
  const resultR = (future.at(-1)!.c - entry) / risk - costR;
  return { resultR, outcome: "TIME_EXIT", exitIndex: future.length - 1 };
}

export function calculateMetrics(trades: BacktestTrade[]): BacktestMetrics {
  if (!trades.length) return emptyMetrics();
  const outcomes = trades.map((item) => item.resultR);
  const wins = outcomes.filter((value) => value > 0);
  const losses = outcomes.filter((value) => value <= 0);
  let equity = 0, peak = 0, maxDrawdownR = 0;
  for (const value of outcomes) {
    equity += value;
    peak = Math.max(peak, equity);
    maxDrawdownR = Math.max(maxDrawdownR, peak - equity);
  }
  const grossWin = wins.reduce((sum, value) => sum + value, 0);
  const grossLoss = Math.abs(losses.reduce((sum, value) => sum + value, 0));
  return {
    trades: outcomes.length, wins: wins.length, losses: losses.length,
    winRate: wins.length / outcomes.length * 100, expectancyR: equity / outcomes.length,
    profitFactor: grossLoss ? grossWin / grossLoss : grossWin, netR: equity, maxDrawdownR,
    averageWinR: wins.length ? grossWin / wins.length : 0,
    averageLossR: losses.length ? grossLoss / losses.length : 0,
  };
}

function evaluate(candles: Candle[], start: number, end: number): SegmentResult {
  const trades: BacktestTrade[] = [];
  const first = Math.max(STRATEGY.slowEma + 5, start);
  const last = Math.min(end, candles.length);
  for (let index = first; index < last - 1; index += 1) {
    const candidate = detectCandidate(candles, index);
    if (!candidate?.accepted) continue;
    const entryIndex = index + 1;
    const entry = candles[entryIndex].o;
    const stop = Math.min(candidate.stop, entry - Math.max(entry * 0.001, entry - candidate.stop));
    const risk = entry - stop;
    if (!(risk > 0) || risk / entry > 0.04) continue;
    const target = entry + risk * STRATEGY.targetR;
    const future = candles.slice(entryIndex, Math.min(entryIndex + STRATEGY.maxHoldingCandles, last));
    if (!future.length) continue;
    const roundTripBps = (STRATEGY.feeBpsPerSide + STRATEGY.slippageBpsPerSide + STRATEGY.spreadBpsPerSide) * 2;
    const costR = entry * (roundTripBps / 10_000) / risk;
    const resolved = resolveTrade(future, entry, stop, target, costR);
    const exitIndex = entryIndex + resolved.exitIndex;
    trades.push({
      setup: candidate.setup, regime: candidate.regime, signalTime: candles[index].t,
      entryTime: candles[entryIndex].t, exitTime: candles[exitIndex].t, entry, stop, target,
      resultR: resolved.resultR, outcome: resolved.outcome,
    });
    index = exitIndex;
  }
  return {
    ...calculateMetrics(trades), from: candles[start]?.t ?? candles[0]?.t ?? 0,
    to: candles[Math.max(start, end - 1)]?.t ?? candles.at(-1)?.t ?? 0, tradeLog: trades,
  };
}

function groupMetrics(trades: BacktestTrade[], key: "setup" | "regime") {
  const groups: Record<string, BacktestTrade[]> = {};
  for (const trade of trades) (groups[trade[key]] ??= []).push(trade);
  return Object.fromEntries(Object.entries(groups).map(([name, items]) => [name, calculateMetrics(items)]));
}

function walkForward(candles: Candle[]): WalkForwardFold[] {
  const folds: WalkForwardFold[] = [];
  const minimum = STRATEGY.slowEma + 10;
  const testSize = Math.floor(candles.length * 0.15);
  for (let fold = 0; fold < 3; fold += 1) {
    const trainEnd = Math.floor(candles.length * (0.45 + fold * 0.15));
    const testEnd = Math.min(candles.length, trainEnd + testSize);
    if (trainEnd < minimum || testEnd - trainEnd < 10) continue;
    const train = evaluate(candles, 0, trainEnd);
    const test = evaluate(candles, trainEnd, testEnd);
    folds.push({ trainFrom: train.from, trainTo: train.to, testFrom: test.from, testTo: test.to, train, test });
  }
  return folds;
}

export function runAdvancedBacktest(symbol: string, interval: string, candles: Candle[]): AdvancedBacktestResult {
  const trainEnd = Math.floor(candles.length * 0.6);
  const validationEnd = Math.floor(candles.length * 0.8);
  const train = evaluate(candles, 0, trainEnd);
  const validation = evaluate(candles, trainEnd, validationEnd);
  const outOfSample = evaluate(candles, validationEnd, candles.length);
  const folds = walkForward(candles);
  const allTrades = [...train.tradeLog, ...validation.tradeLog, ...outOfSample.tradeLog];
  const enough = validation.trades >= 10 && outOfSample.trades >= 10;
  const positiveFolds = folds.filter((fold) => fold.test.expectancyR > 0).length;
  const passed = enough && validation.expectancyR > 0 && validation.profitFactor >= 1.1 &&
    outOfSample.expectancyR > 0 && outOfSample.profitFactor >= 1.1 && positiveFolds >= 2;
  const verdict = !enough ? "INSUFFICIENT_SAMPLE" : passed ? "PASS" : "REJECT";
  return {
    symbol, interval, candles: candles.length, from: candles[0]?.t ?? 0, to: candles.at(-1)?.t ?? 0,
    train, validation, outOfSample, walkForward: folds,
    bySetup: groupMetrics(allTrades, "setup"), byRegime: groupMetrics(allTrades, "regime"),
    verdict, confidence: Math.min(100, (Math.min(validation.trades, outOfSample.trades) / 30) * 100),
    overfitWarning: train.expectancyR > 0 && (validation.expectancyR <= 0 || outOfSample.expectancyR <= 0),
    assumptions: {
      feeBpsPerSide: STRATEGY.feeBpsPerSide, slippageBpsPerSide: STRATEGY.slippageBpsPerSide,
      spreadBpsPerSide: STRATEGY.spreadBpsPerSide, targetR: STRATEGY.targetR,
      maxHoldingCandles: STRATEGY.maxHoldingCandles, fundingIncluded: false, sameCandlePolicy: "STOP_FIRST",
    },
    methodology: { trainPercent: 60, validationPercent: 20, testPercent: 20, strategyVersion: STRATEGY.version, parameterVersion: STRATEGY.parameterVersion },
  };
}
