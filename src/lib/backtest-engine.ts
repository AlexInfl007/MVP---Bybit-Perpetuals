import {
  detectCandidate,
  materializeExecutionPlan,
  normalizeCandles,
  SETUP_IDS,
  type Candle,
  type MarketRegime,
  type RawCandle,
  type SetupId,
  type TradeDirection,
} from "./market.ts";
import type { HistoricalFundingPoint, HistoricalFundingSeries } from "./historical-funding.ts";
import { buildMarketFeatures, type MarketFeatures } from "./feature-engine.ts";
import { INTERVAL_MS, STRATEGY, isSupportedInterval } from "./strategy-config.ts";

export type TradeOutcome = "TARGET" | "STOP" | "TIME_EXIT";
export type BacktestTrade = {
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
  executionCostR: number;
  fundingCostR: number;
  fundingSettlements: number;
  costR: number;
  holdingCandles: number;
  terminalAtSegmentEnd: boolean;
  outcome: TradeOutcome;
};
export type BacktestMetrics = {
  trades: number; wins: number; losses: number; winRate: number; expectancyR: number;
  profitFactor: number; netR: number; maxDrawdownR: number; averageWinR: number; averageLossR: number;
  returnStdDevR: number; expectancyCiLow: number; expectancyCiHigh: number;
};
export type SensitivityMetrics = { scenario: string; trades: number; expectancyR: number; profitFactor: number; maxDrawdownR: number };
export type RobustnessResult = {
  bootstrapTrials: number;
  bootstrapExpectancyCiLow: number;
  bootstrapExpectancyCiHigh: number;
  bootstrapDrawdownP95: number;
  topThreeProfitConcentration: number;
  positivePeriodRatio: number;
  stressedCostExpectancyR: number;
  sensitivity: SensitivityMetrics[];
};
export type SegmentResult = BacktestMetrics & {
  from: number;
  to: number;
  tradeLog: BacktestTrade[];
  terminal: { forcedTimeExits: number; truncatedHorizonExits: number; openPositionsExcluded: 0 };
};
export type WalkForwardFold = { trainFrom: number; trainTo: number; testFrom: number; testTo: number; train: SegmentResult; test: SegmentResult };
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
  byDirection: Record<string, BacktestMetrics>;
  verdict: "PASS" | "REJECT" | "INSUFFICIENT_SAMPLE";
  confidence: number;
  overfitWarning: boolean;
  robustness: RobustnessResult;
  setupRobustness: Record<string, RobustnessResult>;
  partitions: {
    train: { bySetup: Record<string, BacktestMetrics>; byRegime: Record<string, BacktestMetrics>; byDirection: Record<string, BacktestMetrics> };
    validation: { bySetup: Record<string, BacktestMetrics>; byRegime: Record<string, BacktestMetrics>; byDirection: Record<string, BacktestMetrics> };
    outOfSample: { bySetup: Record<string, BacktestMetrics>; byRegime: Record<string, BacktestMetrics>; byDirection: Record<string, BacktestMetrics> };
  };
  baseline: { buyAndHoldPercent: number };
  assumptions: {
    feeBpsPerSide: number;
    slippageBpsPerSide: number;
    spreadBpsPerSide: number;
    targetR: number;
    maxHoldingCandles: number;
    fundingIncluded: boolean;
    fundingDataComplete: boolean;
    fundingRates: number;
    fundingPages: number;
    fundingMarkPricePages: number;
    multiTimeframeIncluded: boolean;
    fundingPriceModel: "BYBIT_MARK_PRICE_KLINE_OPEN_AT_SETTLEMENT";
    terminalPositionPolicy: "FORCE_CLOSE_AT_LAST_AVAILABLE_CLOSE";
    sameCandlePolicy: "STOP_FIRST";
  };
  methodology: { trainPercent: number; validationPercent: number; testPercent: number; strategyVersion: string; parameterVersion: string };
};

export type BacktestRunOptions = { funding?: HistoricalFundingSeries; multiTimeframeIncluded?: boolean };

const emptyMetrics = (): BacktestMetrics => ({
  trades: 0, wins: 0, losses: 0, winRate: 0, expectancyR: 0, profitFactor: 0,
  netR: 0, maxDrawdownR: 0, averageWinR: 0, averageLossR: 0,
  returnStdDevR: 0, expectancyCiLow: 0, expectancyCiHigh: 0,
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
  direction: TradeDirection = "LONG",
): { resultR: number; outcome: TradeOutcome; exitIndex: number } {
  const risk = Math.abs(entry - stop);
  for (let index = 0; index < future.length; index += 1) {
    const candle = future[index];
    const stopped = direction === "LONG" ? candle.l <= stop : candle.h >= stop;
    const targeted = direction === "LONG" ? candle.h >= target : candle.l <= target;
    if (stopped) return { resultR: -1 - costR, outcome: "STOP", exitIndex: index };
    if (targeted) return { resultR: Math.abs(target - entry) / risk - costR, outcome: "TARGET", exitIndex: index };
  }
  const priceMove = direction === "LONG" ? future.at(-1)!.c - entry : entry - future.at(-1)!.c;
  const resultR = priceMove / risk - costR;
  return { resultR, outcome: "TIME_EXIT", exitIndex: future.length - 1 };
}

export function calculateFundingCostR({
  points,
  candles,
  entryTime,
  exitTime,
  entry,
  risk,
  direction,
}: {
  points: HistoricalFundingPoint[];
  candles: Candle[];
  entryTime: number;
  exitTime: number;
  entry: number;
  risk: number;
  direction: TradeDirection;
}) {
  const candleOpenAt = (timestamp: number) => {
    let low = 0, high = candles.length - 1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      if (candles[middle].t === timestamp) return candles[middle].o;
      if (candles[middle].t < timestamp) low = middle + 1;
      else high = middle - 1;
    }
    return entry;
  };
  let costR = 0;
  let settlements = 0;
  for (const point of points) {
    if (point.timestamp <= entryTime || point.timestamp > exitTime) continue;
    const settlementPrice = point.markPrice ?? candleOpenAt(point.timestamp);
    const directionalRate = direction === "LONG" ? point.rate : -point.rate;
    costR += settlementPrice * directionalRate / risk;
    settlements += 1;
  }
  return { costR, settlements };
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
  const expectancyR = equity / outcomes.length;
  const variance = outcomes.length > 1
    ? outcomes.reduce((sum, value) => sum + (value - expectancyR) ** 2, 0) / (outcomes.length - 1)
    : 0;
  const returnStdDevR = Math.sqrt(variance);
  const margin = outcomes.length > 1 ? 1.96 * returnStdDevR / Math.sqrt(outcomes.length) : 0;
  return {
    trades: outcomes.length, wins: wins.length, losses: losses.length,
    winRate: wins.length / outcomes.length * 100, expectancyR,
    profitFactor: grossLoss ? grossWin / grossLoss : grossWin, netR: equity, maxDrawdownR,
    averageWinR: wins.length ? grossWin / wins.length : 0,
    averageLossR: losses.length ? grossLoss / losses.length : 0,
    returnStdDevR, expectancyCiLow: expectancyR - margin, expectancyCiHigh: expectancyR + margin,
  };
}

type EvaluationOptions = { entryDelayCandles?: number; costMultiplier?: number; targetR?: number; entryAdverseBps?: number };
type EvaluationContext = { funding: HistoricalFundingPoint[]; candleStepMs: number; features: MarketFeatures };

function evaluate(candles: Candle[], start: number, end: number, options: EvaluationOptions = {}, context: EvaluationContext): SegmentResult {
  const trades: BacktestTrade[] = [];
  const first = Math.max(STRATEGY.slowEma + 5, start);
  const last = Math.min(end, candles.length);
  for (let index = first; index < last - 1; index += 1) {
    const candidate = detectCandidate(candles, index, context.features);
    if (!candidate?.accepted) continue;
    const entryIndex = index + 1 + (options.entryDelayCandles ?? 0);
    if (entryIndex >= last) continue;
    const rawEntry = candles[entryIndex].o;
    const adverseEntry = rawEntry * (1 + (candidate.direction === "LONG" ? 1 : -1) * (options.entryAdverseBps ?? 0) / 10_000);
    const plan = materializeExecutionPlan(candidate, adverseEntry);
    if (!plan) continue;
    const { entry, stop } = plan;
    const risk = Math.abs(entry - stop);
    const targetR = options.targetR ?? STRATEGY.targetR;
    const target = plan.direction === "LONG" ? entry + risk * targetR : entry - risk * targetR;
    if (!(risk > 0) || risk / entry > 0.04) continue;
    const future = candles.slice(entryIndex, Math.min(entryIndex + STRATEGY.maxHoldingCandles, last));
    if (!future.length) continue;
    const roundTripBps = (STRATEGY.feeBpsPerSide + STRATEGY.slippageBpsPerSide + STRATEGY.spreadBpsPerSide) * 2;
    const executionCostR = entry * (roundTripBps / 10_000) / risk * (options.costMultiplier ?? 1);
    const resolved = resolveTrade(future, entry, stop, target, executionCostR, candidate.direction);
    const exitIndex = entryIndex + resolved.exitIndex;
    const terminalAtSegmentEnd = resolved.outcome === "TIME_EXIT" && future.length < STRATEGY.maxHoldingCandles;
    const exitTime = resolved.outcome === "TIME_EXIT"
      ? candles[exitIndex].t + context.candleStepMs
      : candles[exitIndex].t;
    const funding = calculateFundingCostR({
      points: context.funding,
      candles,
      entryTime: candles[entryIndex].t,
      exitTime,
      entry,
      risk,
      direction: candidate.direction,
    });
    trades.push({
      setup: candidate.setup, direction: candidate.direction, regime: candidate.regime, signalTime: candles[index].t,
      entryTime: candles[entryIndex].t, exitTime, entry, stop, target,
      resultR: resolved.resultR - funding.costR, outcome: resolved.outcome,
      executionCostR, fundingCostR: funding.costR, fundingSettlements: funding.settlements,
      costR: executionCostR + funding.costR,
      holdingCandles: resolved.exitIndex + 1,
      terminalAtSegmentEnd,
    });
    index = exitIndex;
  }
  return {
    ...calculateMetrics(trades), from: candles[start]?.t ?? candles[0]?.t ?? 0,
    to: candles[Math.max(start, end - 1)]?.t ?? candles.at(-1)?.t ?? 0, tradeLog: trades,
    terminal: {
      forcedTimeExits: trades.filter((trade) => trade.outcome === "TIME_EXIT").length,
      truncatedHorizonExits: trades.filter((trade) => trade.terminalAtSegmentEnd).length,
      openPositionsExcluded: 0,
    },
  };
}

function percentile(values: number[], probability: number) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * probability))];
}

function maxDrawdown(outcomes: number[]) {
  let equity = 0, peak = 0, drawdown = 0;
  for (const value of outcomes) {
    equity += value;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
  }
  return drawdown;
}

export function calculateRobustness(trades: BacktestTrade[], trials = 500): RobustnessResult {
  if (!trades.length) return {
    bootstrapTrials: trials, bootstrapExpectancyCiLow: 0, bootstrapExpectancyCiHigh: 0,
    bootstrapDrawdownP95: 0, topThreeProfitConcentration: 0, positivePeriodRatio: 0,
    stressedCostExpectancyR: 0, sensitivity: [],
  };
  let seed = 0x9e3779b9;
  const random = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return (seed >>> 0) / 0x1_0000_0000;
  };
  const expectations: number[] = [], drawdowns: number[] = [];
  for (let trial = 0; trial < trials; trial += 1) {
    const sample = Array.from({ length: trades.length }, () => trades[Math.floor(random() * trades.length)].resultR);
    expectations.push(sample.reduce((sum, value) => sum + value, 0) / sample.length);
    drawdowns.push(maxDrawdown(sample));
  }
  const wins = trades.map((item) => Math.max(0, item.resultR)).sort((a, b) => b - a);
  const grossWin = wins.reduce((sum, value) => sum + value, 0);
  const periodSize = Math.max(1, Math.ceil(trades.length / 4));
  const periods = Array.from({ length: 4 }, (_, index) => trades.slice(index * periodSize, (index + 1) * periodSize)).filter((items) => items.length);
  return {
    bootstrapTrials: trials,
    bootstrapExpectancyCiLow: percentile(expectations, 0.025),
    bootstrapExpectancyCiHigh: percentile(expectations, 0.975),
    bootstrapDrawdownP95: percentile(drawdowns, 0.95),
    topThreeProfitConcentration: grossWin ? wins.slice(0, 3).reduce((sum, value) => sum + value, 0) / grossWin : 0,
    positivePeriodRatio: periods.filter((items) => calculateMetrics(items).expectancyR > 0).length / periods.length,
    stressedCostExpectancyR: trades.reduce((sum, item) => sum + item.resultR - item.costR * 0.5, 0) / trades.length,
    sensitivity: [],
  };
}

function groupMetrics(trades: BacktestTrade[], key: "setup" | "regime" | "direction") {
  const groups: Record<string, BacktestTrade[]> = {};
  for (const trade of trades) (groups[trade[key]] ??= []).push(trade);
  return Object.fromEntries(Object.entries(groups).map(([name, items]) => [name, calculateMetrics(items)]));
}

function breakdown(trades: BacktestTrade[]) {
  return {
    bySetup: groupMetrics(trades, "setup"),
    byRegime: groupMetrics(trades, "regime"),
    byDirection: groupMetrics(trades, "direction"),
  };
}

function walkForward(candles: Candle[], context: EvaluationContext): WalkForwardFold[] {
  const folds: WalkForwardFold[] = [];
  const minimum = STRATEGY.slowEma + 10;
  const testSize = Math.floor(candles.length * 0.15);
  for (let fold = 0; fold < 3; fold += 1) {
    const trainEnd = Math.floor(candles.length * (0.45 + fold * 0.15));
    const testEnd = Math.min(candles.length, trainEnd + testSize);
    if (trainEnd < minimum || testEnd - trainEnd < 10) continue;
    const train = evaluate(candles, 0, trainEnd, {}, context);
    const test = evaluate(candles, trainEnd, testEnd, {}, context);
    folds.push({ trainFrom: train.from, trainTo: train.to, testFrom: test.from, testTo: test.to, train, test });
  }
  return folds;
}

export function runAdvancedBacktest(symbol: string, interval: string, candles: Candle[], options: BacktestRunOptions = {}): AdvancedBacktestResult {
  const inferredStep = candles.length > 1 ? candles[1].t - candles[0].t : 0;
  const context: EvaluationContext = {
    funding: options.funding?.points ?? [],
    candleStepMs: isSupportedInterval(interval) ? INTERVAL_MS[interval] : inferredStep,
    features: buildMarketFeatures(candles),
  };
  const trainEnd = Math.floor(candles.length * 0.6);
  const validationEnd = Math.floor(candles.length * 0.8);
  const train = evaluate(candles, 0, trainEnd, {}, context);
  const validation = evaluate(candles, trainEnd, validationEnd, {}, context);
  const outOfSample = evaluate(candles, validationEnd, candles.length, {}, context);
  const folds = walkForward(candles, context);
  const allTrades = [...train.tradeLog, ...validation.tradeLog, ...outOfSample.tradeLog];
  const independentTrades = [...validation.tradeLog, ...outOfSample.tradeLog];
  const enough = validation.trades >= 10 && outOfSample.trades >= 10;
  const positiveFolds = folds.filter((fold) => fold.test.expectancyR > 0).length;
  const passed = enough && validation.expectancyR > 0 && validation.profitFactor >= 1.1 &&
    outOfSample.expectancyR > 0 && outOfSample.profitFactor >= 1.1 && positiveFolds >= 2;
  const verdict = !enough ? "INSUFFICIENT_SAMPLE" : passed ? "PASS" : "REJECT";
  const robustness = calculateRobustness(independentTrades);
  const sensitivityEvaluations = [
    ["base", {}],
    ["costs-1.5x", { costMultiplier: 1.5 }],
    ["entry-delay-1-candle", { entryDelayCandles: 1 }],
    ["entry-price-adverse-5bps", { entryAdverseBps: 5 }],
    ["target-1.5R", { targetR: 1.5 }],
    ["target-2.5R", { targetR: 2.5 }],
  ].map(([scenario, options]) => {
    const metrics = evaluate(candles, validationEnd, candles.length, options as EvaluationOptions, context);
    return { scenario: scenario as string, metrics };
  });
  robustness.sensitivity = sensitivityEvaluations.map(({ scenario, metrics }) => ({ scenario, trades: metrics.trades, expectancyR: metrics.expectancyR, profitFactor: metrics.profitFactor, maxDrawdownR: metrics.maxDrawdownR }));
  const setupRobustness = Object.fromEntries(SETUP_IDS.map((setup) => {
    const setupTrades = independentTrades.filter((trade) => trade.setup === setup);
    const setupResult = calculateRobustness(setupTrades);
    setupResult.sensitivity = sensitivityEvaluations.map(({ scenario, metrics }) => {
      const setupMetrics = calculateMetrics(metrics.tradeLog.filter((trade) => trade.setup === setup));
      return { scenario, trades: setupMetrics.trades, expectancyR: setupMetrics.expectancyR, profitFactor: setupMetrics.profitFactor, maxDrawdownR: setupMetrics.maxDrawdownR };
    });
    return [setup, setupResult];
  }));
  return {
    symbol, interval, candles: candles.length, from: candles[0]?.t ?? 0, to: candles.at(-1)?.t ?? 0,
    train, validation, outOfSample, walkForward: folds,
    bySetup: groupMetrics(allTrades, "setup"), byRegime: groupMetrics(allTrades, "regime"), byDirection: groupMetrics(allTrades, "direction"),
    verdict, confidence: Math.min(100, (Math.min(validation.trades, outOfSample.trades) / 30) * 100),
    overfitWarning: train.expectancyR > 0 && (validation.expectancyR <= 0 || outOfSample.expectancyR <= 0),
    robustness, setupRobustness,
    partitions: {
      train: breakdown(train.tradeLog),
      validation: breakdown(validation.tradeLog),
      outOfSample: breakdown(outOfSample.tradeLog),
    },
    baseline: { buyAndHoldPercent: candles.length > 1 ? (candles.at(-1)!.c / candles[0].o - 1) * 100 : 0 },
    assumptions: {
      feeBpsPerSide: STRATEGY.feeBpsPerSide, slippageBpsPerSide: STRATEGY.slippageBpsPerSide,
      spreadBpsPerSide: STRATEGY.spreadBpsPerSide, targetR: STRATEGY.targetR,
      maxHoldingCandles: STRATEGY.maxHoldingCandles,
      fundingIncluded: Boolean(options.funding),
      fundingDataComplete: options.funding?.complete ?? false,
      fundingRates: options.funding?.points.length ?? 0,
      fundingPages: options.funding?.pages ?? 0,
      fundingMarkPricePages: options.funding?.markPricePages ?? 0,
      multiTimeframeIncluded: options.multiTimeframeIncluded ?? false,
      fundingPriceModel: "BYBIT_MARK_PRICE_KLINE_OPEN_AT_SETTLEMENT",
      terminalPositionPolicy: "FORCE_CLOSE_AT_LAST_AVAILABLE_CLOSE",
      sameCandlePolicy: "STOP_FIRST",
    },
    methodology: { trainPercent: 60, validationPercent: 20, testPercent: 20, strategyVersion: STRATEGY.version, parameterVersion: STRATEGY.parameterVersion },
  };
}
