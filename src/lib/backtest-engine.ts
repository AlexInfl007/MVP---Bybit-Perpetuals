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
import { evaluateHistoricalMtf, requiredHistoricalTimeframes, type HistoricalMtfDatasets } from "./historical-mtf.ts";
import { buildMarketFeatures, type MarketFeatures } from "./feature-engine.ts";
import { BACKTEST_CONFIG, INTERVAL_MS, STRATEGY, isSupportedInterval, type SupportedInterval } from "./strategy-config.ts";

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
  grossResultR?: number;
  resultR: number;
  feeCostR?: number;
  slippageCostR?: number;
  spreadCostR?: number;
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
  grossExpectancyR: number; grossProfitR: number; grossLossR: number; netProfitR: number; totalCostsR: number;
  averageTradeR: number; medianTradeR: number; payoffRatio: number; recoveryFactor: number;
  sharpePerTrade: number | null; sortinoPerTrade: number | null; calmar: null;
  riskAdjustedApplicability: string; maxConsecutiveLosses: number; exposurePercent: number;
  profitableWeeks: number; totalWeeks: number; profitableWeekRatio: number;
  profitableMonths: number; totalMonths: number; profitableMonthRatio: number;
  monetaryBasis: { currency: "RISK_UNIT"; riskAmount: 1; expectancy: number; grossProfit: number; grossLoss: number; netProfit: number };
};
export type SensitivityMetrics = { scenario: string; trades: number; expectancyR: number; profitFactor: number; maxDrawdownR: number };
export type StressTestMetrics = SensitivityMetrics & { category: "baseline" | "fees" | "slippage" | "latency" | "entry" | "funding" | "combined"; description: string; passed: boolean };
export type RobustnessResult = {
  bootstrapTrials: number;
  bootstrapExpectancyCiLow: number;
  bootstrapExpectancyCiHigh: number;
  bootstrapDrawdownP95: number;
  topThreeProfitConcentration: number;
  positivePeriodRatio: number;
  stressedCostExpectancyR: number;
  sensitivity: SensitivityMetrics[];
  stressTests: StressTestMetrics[];
  unstable: boolean;
  instabilityReasons: string[];
};
export type SegmentResult = BacktestMetrics & {
  from: number;
  to: number;
  tradeLog: BacktestTrade[];
  terminal: { forcedTimeExits: number; truncatedHorizonExits: number; openPositionsExcluded: 0 };
  mtf?: { evaluatedCandidates: number; allowedCandidates: number; rejectedConflicts: number; rejectedInsufficient: number };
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
  walkForwardSummary: { folds: number; positiveFolds: number; positiveRatio: number; aggregateTest: BacktestMetrics };
  bySetup: Record<string, BacktestMetrics>;
  byRegime: Record<string, BacktestMetrics>;
  byDirection: Record<string, BacktestMetrics>;
  verdict: "PASS" | "REJECT" | "INSUFFICIENT_SAMPLE";
  confidence: number;
  overfitWarning: boolean;
  robustness: RobustnessResult;
  setupRobustness: Record<string, RobustnessResult>;
  stressTests: StressTestMetrics[];
  setupStressTests: Record<string, StressTestMetrics[]>;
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
    monetaryBasis: "ONE_RISK_UNIT";
    multiTimeframeEvaluatedCandidates: number;
    multiTimeframeRejectedCandidates: number;
  };
  methodology: { trainPercent: number; validationPercent: number; testPercent: number; strategyVersion: string; parameterVersion: string; backtestVersion: string; parameterSelection: "FIXED_BEFORE_UNTOUCHED_TEST" };
};

export type BacktestRunOptions = { funding?: HistoricalFundingSeries; multiTimeframe?: HistoricalMtfDatasets };

const emptyMetrics = (): BacktestMetrics => ({
  trades: 0, wins: 0, losses: 0, winRate: 0, expectancyR: 0, profitFactor: 0,
  netR: 0, maxDrawdownR: 0, averageWinR: 0, averageLossR: 0,
  returnStdDevR: 0, expectancyCiLow: 0, expectancyCiHigh: 0,
  grossExpectancyR: 0, grossProfitR: 0, grossLossR: 0, netProfitR: 0, totalCostsR: 0,
  averageTradeR: 0, medianTradeR: 0, payoffRatio: 0, recoveryFactor: 0,
  sharpePerTrade: null, sortinoPerTrade: null, calmar: null,
  riskAdjustedApplicability: "Unavailable: fewer than 30 trades; Calmar requires a capital/time return series",
  maxConsecutiveLosses: 0, exposurePercent: 0,
  profitableWeeks: 0, totalWeeks: 0, profitableWeekRatio: 0,
  profitableMonths: 0, totalMonths: 0, profitableMonthRatio: 0,
  monetaryBasis: { currency: "RISK_UNIT", riskAmount: 1, expectancy: 0, grossProfit: 0, grossLoss: 0, netProfit: 0 },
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

export function calculateMetrics(trades: BacktestTrade[], availableCandles = 0): BacktestMetrics {
  if (!trades.length) return emptyMetrics();
  const outcomes = trades.map((item) => item.resultR);
  const grossOutcomes = trades.map((item) => item.grossResultR ?? item.resultR + item.costR);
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
  const preCostWin = grossOutcomes.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const preCostLoss = Math.abs(grossOutcomes.filter((value) => value <= 0).reduce((sum, value) => sum + value, 0));
  const totalCostsR = trades.reduce((sum, trade) => sum + trade.costR, 0);
  const expectancyR = equity / outcomes.length;
  const variance = outcomes.length > 1
    ? outcomes.reduce((sum, value) => sum + (value - expectancyR) ** 2, 0) / (outcomes.length - 1)
    : 0;
  const returnStdDevR = Math.sqrt(variance);
  const margin = outcomes.length > 1 ? 1.96 * returnStdDevR / Math.sqrt(outcomes.length) : 0;
  const sorted = [...outcomes].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const medianTradeR = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  let consecutive = 0, maxConsecutiveLosses = 0;
  for (const outcome of outcomes) {
    consecutive = outcome <= 0 ? consecutive + 1 : 0;
    maxConsecutiveLosses = Math.max(maxConsecutiveLosses, consecutive);
  }
  const periodReturns = (period: "week" | "month") => {
    const groups = new Map<string, number>();
    for (const trade of trades) {
      const date = new Date(trade.exitTime);
      const key = period === "month"
        ? `${date.getUTCFullYear()}-${date.getUTCMonth()}`
        : `${date.getUTCFullYear()}-${Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(date.getUTCFullYear(), 0, 1)) / 604_800_000)}`;
      groups.set(key, (groups.get(key) ?? 0) + trade.resultR);
    }
    const values = [...groups.values()];
    return { total: values.length, profitable: values.filter((value) => value > 0).length };
  };
  const weeks = periodReturns("week");
  const months = periodReturns("month");
  const riskAdjustedApplicable = outcomes.length >= BACKTEST_CONFIG.minimumRiskAdjustedTrades;
  const downsideDeviation = Math.sqrt(outcomes.reduce((sum, value) => sum + Math.min(0, value) ** 2, 0) / outcomes.length);
  const sharpePerTrade = riskAdjustedApplicable && returnStdDevR > 0 ? expectancyR / returnStdDevR : null;
  const sortinoPerTrade = riskAdjustedApplicable && downsideDeviation > 0 ? expectancyR / downsideDeviation : null;
  return {
    trades: outcomes.length, wins: wins.length, losses: losses.length,
    winRate: wins.length / outcomes.length * 100, expectancyR,
    profitFactor: grossLoss ? grossWin / grossLoss : grossWin, netR: equity, maxDrawdownR,
    averageWinR: wins.length ? grossWin / wins.length : 0,
    averageLossR: losses.length ? grossLoss / losses.length : 0,
    returnStdDevR, expectancyCiLow: expectancyR - margin, expectancyCiHigh: expectancyR + margin,
    grossExpectancyR: grossOutcomes.reduce((sum, value) => sum + value, 0) / grossOutcomes.length,
    grossProfitR: preCostWin, grossLossR: preCostLoss, netProfitR: equity, totalCostsR,
    averageTradeR: expectancyR, medianTradeR,
    payoffRatio: losses.length && wins.length ? (grossWin / wins.length) / (grossLoss / losses.length) : 0,
    recoveryFactor: maxDrawdownR > 0 ? equity / maxDrawdownR : equity > 0 ? equity : 0,
    sharpePerTrade, sortinoPerTrade, calmar: null,
    riskAdjustedApplicability: riskAdjustedApplicable
      ? "Per-trade Sharpe/Sortino are descriptive and not annualized; Calmar unavailable without a capital/time return series"
      : `Unavailable: fewer than ${BACKTEST_CONFIG.minimumRiskAdjustedTrades} trades; Calmar requires a capital/time return series`,
    maxConsecutiveLosses,
    exposurePercent: availableCandles > 0 ? Math.min(100, trades.reduce((sum, trade) => sum + trade.holdingCandles, 0) / availableCandles * 100) : 0,
    profitableWeeks: weeks.profitable, totalWeeks: weeks.total, profitableWeekRatio: weeks.total ? weeks.profitable / weeks.total : 0,
    profitableMonths: months.profitable, totalMonths: months.total, profitableMonthRatio: months.total ? months.profitable / months.total : 0,
    monetaryBasis: { currency: "RISK_UNIT", riskAmount: 1, expectancy: expectancyR, grossProfit: preCostWin, grossLoss: preCostLoss, netProfit: equity },
  };
}

type EvaluationOptions = {
  entryDelayCandles?: number;
  feeMultiplier?: number;
  slippageMultiplier?: number;
  spreadMultiplier?: number;
  targetR?: number;
  entryAdverseBps?: number;
  entryAdverseR?: number;
  adverseFunding?: boolean;
  fundingMultiplier?: number;
};
type EvaluationContext = {
  funding: HistoricalFundingPoint[];
  candleStepMs: number;
  features: MarketFeatures;
  setupTimeframe: SupportedInterval | null;
  multiTimeframe?: HistoricalMtfDatasets;
};

function evaluate(candles: Candle[], start: number, end: number, options: EvaluationOptions = {}, context: EvaluationContext): SegmentResult {
  const trades: BacktestTrade[] = [];
  let evaluatedCandidates = 0, allowedCandidates = 0, rejectedConflicts = 0, rejectedInsufficient = 0;
  const first = Math.max(STRATEGY.slowEma + 5, start);
  const last = Math.min(end, candles.length);
  for (let index = first; index < last - 1; index += 1) {
    const candidate = detectCandidate(candles, index, context.features);
    if (!candidate?.accepted) continue;
    evaluatedCandidates += 1;
    if (context.multiTimeframe && context.setupTimeframe) {
      const mtf = evaluateHistoricalMtf({
        setupTimeframe: context.setupTimeframe,
        signalTime: candles[index].t,
        direction: candidate.direction,
        datasets: context.multiTimeframe,
      });
      if (!mtf.allowed) {
        if (!mtf.complete) rejectedInsufficient += 1;
        else rejectedConflicts += 1;
        continue;
      }
    }
    allowedCandidates += 1;
    const entryIndex = index + 1 + (options.entryDelayCandles ?? 0);
    if (entryIndex >= last) continue;
    const rawEntry = candles[entryIndex].o;
    const directionSign = candidate.direction === "LONG" ? 1 : -1;
    const candidateRisk = Math.abs(candidate.entry - candidate.stop);
    const adverseEntry = options.entryAdverseR !== undefined
      ? rawEntry + directionSign * candidateRisk * options.entryAdverseR
      : rawEntry * (1 + directionSign * (options.entryAdverseBps ?? 0) / 10_000);
    const plan = materializeExecutionPlan(candidate, adverseEntry);
    if (!plan) continue;
    const { entry, stop } = plan;
    const risk = Math.abs(entry - stop);
    const targetR = options.targetR ?? STRATEGY.targetR;
    const target = plan.direction === "LONG" ? entry + risk * targetR : entry - risk * targetR;
    if (!(risk > 0) || risk / entry > 0.04) continue;
    const future = candles.slice(entryIndex, Math.min(entryIndex + STRATEGY.maxHoldingCandles, last));
    if (!future.length) continue;
    const feeCostR = entry * (STRATEGY.feeBpsPerSide * 2 / 10_000) / risk * (options.feeMultiplier ?? 1);
    const slippageCostR = entry * (STRATEGY.slippageBpsPerSide * 2 / 10_000) / risk * (options.slippageMultiplier ?? 1);
    const spreadCostR = entry * (STRATEGY.spreadBpsPerSide * 2 / 10_000) / risk * (options.spreadMultiplier ?? 1);
    const executionCostR = feeCostR + slippageCostR + spreadCostR;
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
    const fundingCostR = (options.adverseFunding ? Math.abs(funding.costR) : funding.costR) * (options.fundingMultiplier ?? 1);
    const grossResultR = resolved.resultR + executionCostR;
    trades.push({
      setup: candidate.setup, direction: candidate.direction, regime: candidate.regime, signalTime: candles[index].t,
      entryTime: candles[entryIndex].t, exitTime, entry, stop, target,
      grossResultR, resultR: grossResultR - executionCostR - fundingCostR, outcome: resolved.outcome,
      feeCostR, slippageCostR, spreadCostR, executionCostR, fundingCostR, fundingSettlements: funding.settlements,
      costR: executionCostR + fundingCostR,
      holdingCandles: resolved.exitIndex + 1,
      terminalAtSegmentEnd,
    });
    index = exitIndex;
  }
  return {
    ...calculateMetrics(trades, Math.max(0, last - start)), from: candles[start]?.t ?? candles[0]?.t ?? 0,
    to: candles[Math.max(start, end - 1)]?.t ?? candles.at(-1)?.t ?? 0, tradeLog: trades,
    terminal: {
      forcedTimeExits: trades.filter((trade) => trade.outcome === "TIME_EXIT").length,
      truncatedHorizonExits: trades.filter((trade) => trade.terminalAtSegmentEnd).length,
      openPositionsExcluded: 0,
    },
    mtf: { evaluatedCandidates, allowedCandidates, rejectedConflicts, rejectedInsufficient },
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
    stressedCostExpectancyR: 0, sensitivity: [], stressTests: [], unstable: true,
    instabilityReasons: ["No independent trades available for robustness analysis"],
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
    stressedCostExpectancyR: trades.reduce((sum, item) => sum + item.resultR - item.executionCostR * 0.5, 0) / trades.length,
    sensitivity: [], stressTests: [], unstable: false, instabilityReasons: [],
  };
}

function groupMetrics(trades: BacktestTrade[], key: "setup" | "regime" | "direction", availableCandles = 0) {
  const groups: Record<string, BacktestTrade[]> = {};
  for (const trade of trades) (groups[trade[key]] ??= []).push(trade);
  return Object.fromEntries(Object.entries(groups).map(([name, items]) => [name, calculateMetrics(items, availableCandles)]));
}

function breakdown(trades: BacktestTrade[], availableCandles = 0) {
  return {
    bySetup: groupMetrics(trades, "setup", availableCandles),
    byRegime: groupMetrics(trades, "regime", availableCandles),
    byDirection: groupMetrics(trades, "direction", availableCandles),
  };
}

function walkForward(candles: Candle[], context: EvaluationContext): WalkForwardFold[] {
  const folds: WalkForwardFold[] = [];
  const minimum = STRATEGY.slowEma + 10;
  const testSize = Math.floor(candles.length * BACKTEST_CONFIG.walkForwardTestPercent / 100);
  for (let fold = 0; fold < BACKTEST_CONFIG.walkForwardFolds; fold += 1) {
    const trainEnd = Math.floor(candles.length * (BACKTEST_CONFIG.walkForwardInitialTrainPercent + fold * BACKTEST_CONFIG.walkForwardStepPercent) / 100);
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
  const setupTimeframe = isSupportedInterval(interval) ? interval : null;
  const context: EvaluationContext = {
    funding: options.funding?.points ?? [],
    candleStepMs: setupTimeframe ? INTERVAL_MS[setupTimeframe] : inferredStep,
    features: buildMarketFeatures(candles),
    setupTimeframe,
    multiTimeframe: options.multiTimeframe,
  };
  const trainEnd = Math.floor(candles.length * BACKTEST_CONFIG.trainPercent / 100);
  const validationEnd = Math.floor(candles.length * (BACKTEST_CONFIG.trainPercent + BACKTEST_CONFIG.validationPercent) / 100);
  const train = evaluate(candles, 0, trainEnd, {}, context);
  const validation = evaluate(candles, trainEnd, validationEnd, {}, context);
  const outOfSample = evaluate(candles, validationEnd, candles.length, {}, context);
  const folds = walkForward(candles, context);
  const allTrades = [...train.tradeLog, ...validation.tradeLog, ...outOfSample.tradeLog];
  const independentTrades = [...validation.tradeLog, ...outOfSample.tradeLog];
  const enough = validation.trades >= BACKTEST_CONFIG.minimumIndependentTrades && outOfSample.trades >= BACKTEST_CONFIG.minimumIndependentTrades;
  const positiveFolds = folds.filter((fold) => fold.test.expectancyR > 0).length;
  const robustness = calculateRobustness(independentTrades);
  const sensitivityEvaluations = [
    ["base", {}],
    ["target-1.75R", { targetR: 1.75 }],
    ["target-2.25R", { targetR: 2.25 }],
  ].map(([scenario, options]) => {
    const metrics = evaluate(candles, validationEnd, candles.length, options as EvaluationOptions, context);
    return { scenario: scenario as string, metrics };
  });
  robustness.sensitivity = sensitivityEvaluations.map(({ scenario, metrics }) => ({ scenario, trades: metrics.trades, expectancyR: metrics.expectancyR, profitFactor: metrics.profitFactor, maxDrawdownR: metrics.maxDrawdownR }));
  const stressDefinitions: Array<{ scenario: string; category: StressTestMetrics["category"]; description: string; options: EvaluationOptions }> = [
    { scenario: "base", category: "baseline", description: "Configured fees, spread, slippage, next-open entry and observed funding", options: {} },
    { scenario: "fees-1.5x", category: "fees", description: "Trading fees multiplied by 1.5", options: { feeMultiplier: 1.5 } },
    { scenario: "fees-2x", category: "fees", description: "Trading fees multiplied by 2", options: { feeMultiplier: 2 } },
    { scenario: "slippage-1.5x", category: "slippage", description: "Slippage multiplied by 1.5", options: { slippageMultiplier: 1.5 } },
    { scenario: "slippage-2x", category: "slippage", description: "Slippage multiplied by 2", options: { slippageMultiplier: 2 } },
    { scenario: "entry-delay-1-candle", category: "latency", description: "Entry delayed by one additional closed candle", options: { entryDelayCandles: 1 } },
    { scenario: "worst-allowed-entry", category: "entry", description: `Entry moved adversely by the maximum ${STRATEGY.maxEntryDriftR}R permitted drift`, options: { entryAdverseR: STRATEGY.maxEntryDriftR } },
    { scenario: "adverse-funding-2x", category: "funding", description: "Every observed settlement is treated as an adverse cost at 2x", options: { adverseFunding: true, fundingMultiplier: BACKTEST_CONFIG.stress.adverseFundingMultiplier } },
    { scenario: "combined-adverse", category: "combined", description: "Fees 1.5x, slippage 2x, spread 1.5x, one-candle latency, worst allowed entry and adverse funding 2x", options: {
      feeMultiplier: BACKTEST_CONFIG.stress.combinedFeeMultiplier,
      slippageMultiplier: BACKTEST_CONFIG.stress.combinedSlippageMultiplier,
      spreadMultiplier: BACKTEST_CONFIG.stress.combinedSpreadMultiplier,
      entryDelayCandles: 1,
      entryAdverseR: STRATEGY.maxEntryDriftR,
      adverseFunding: true,
      fundingMultiplier: BACKTEST_CONFIG.stress.adverseFundingMultiplier,
    } },
  ];
  const stressEvaluations = stressDefinitions.map((definition) => ({
    ...definition,
    metrics: evaluate(candles, validationEnd, candles.length, definition.options, context),
  }));
  const stressTests: StressTestMetrics[] = stressEvaluations.map(({ scenario, category, description, metrics }) => ({
    scenario, category, description, trades: metrics.trades, expectancyR: metrics.expectancyR,
    profitFactor: metrics.profitFactor, maxDrawdownR: metrics.maxDrawdownR,
    passed: metrics.trades >= BACKTEST_CONFIG.minimumIndependentTrades && metrics.expectancyR > 0,
  }));
  robustness.stressTests = stressTests;
  const sensitivityPositiveRatio = robustness.sensitivity.length
    ? robustness.sensitivity.filter((scenario) => scenario.trades >= BACKTEST_CONFIG.minimumIndependentTrades && scenario.expectancyR > 0).length / robustness.sensitivity.length
    : 0;
  robustness.instabilityReasons = [
    ...(stressTests.slice(1).some((scenario) => !scenario.passed) ? ["One or more required adverse stress scenarios lost positive independent expectancy or sample sufficiency"] : []),
    ...(sensitivityPositiveRatio < 0.6 ? ["Small target changes did not preserve positive independent expectancy"] : []),
    ...(robustness.topThreeProfitConcentration > 0.65 ? ["More than 65% of gross wins are concentrated in the top three trades"] : []),
  ];
  robustness.unstable = robustness.instabilityReasons.length > 0;
  const setupRobustness = Object.fromEntries(SETUP_IDS.map((setup) => {
    const setupTrades = independentTrades.filter((trade) => trade.setup === setup);
    const setupResult = calculateRobustness(setupTrades);
    setupResult.sensitivity = sensitivityEvaluations.map(({ scenario, metrics }) => {
      const setupMetrics = calculateMetrics(metrics.tradeLog.filter((trade) => trade.setup === setup));
      return { scenario, trades: setupMetrics.trades, expectancyR: setupMetrics.expectancyR, profitFactor: setupMetrics.profitFactor, maxDrawdownR: setupMetrics.maxDrawdownR };
    });
    setupResult.stressTests = stressEvaluations.map(({ scenario, category, description, metrics }) => {
      const setupMetrics = calculateMetrics(metrics.tradeLog.filter((trade) => trade.setup === setup));
      return { scenario, category, description, trades: setupMetrics.trades, expectancyR: setupMetrics.expectancyR, profitFactor: setupMetrics.profitFactor, maxDrawdownR: setupMetrics.maxDrawdownR, passed: setupMetrics.trades >= BACKTEST_CONFIG.minimumIndependentTrades && setupMetrics.expectancyR > 0 };
    });
    const setupSensitivityPositiveRatio = setupResult.sensitivity.length
      ? setupResult.sensitivity.filter((scenario) => scenario.trades >= BACKTEST_CONFIG.minimumIndependentTrades && scenario.expectancyR > 0).length / setupResult.sensitivity.length
      : 0;
    setupResult.instabilityReasons = [
      ...(setupResult.stressTests.slice(1).some((scenario) => !scenario.passed) ? ["Required setup-level stress scenario failed"] : []),
      ...(setupSensitivityPositiveRatio < 0.6 ? ["Setup target sensitivity is unstable"] : []),
      ...(setupResult.topThreeProfitConcentration > 0.65 ? ["Setup profit is concentrated in the top three trades"] : []),
    ];
    setupResult.unstable = setupResult.instabilityReasons.length > 0;
    return [setup, setupResult];
  }));
  const setupStressTests = Object.fromEntries(SETUP_IDS.map((setup) => [setup, setupRobustness[setup].stressTests]));
  const requiredMtf = setupTimeframe ? requiredHistoricalTimeframes(setupTimeframe) : [];
  const firstDecision = (candles[0]?.t ?? 0) + context.candleStepMs;
  const lastDecision = (candles.at(-1)?.t ?? 0) + context.candleStepMs;
  const mtfCoverageComplete = Boolean(setupTimeframe && options.multiTimeframe) && requiredMtf.every((timeframe) => {
    const dataset = options.multiTimeframe?.[timeframe] ?? [];
    const timeframeStep = INTERVAL_MS[timeframe];
    return dataset.length >= 60 && dataset[0].t + timeframeStep <= firstDecision && dataset.at(-1)!.t + timeframeStep > lastDecision - timeframeStep;
  });
  const mtfEvaluatedCandidates = (train.mtf?.evaluatedCandidates ?? 0) + (validation.mtf?.evaluatedCandidates ?? 0) + (outOfSample.mtf?.evaluatedCandidates ?? 0);
  const mtfRejectedCandidates = (train.mtf?.rejectedConflicts ?? 0) + (train.mtf?.rejectedInsufficient ?? 0) + (validation.mtf?.rejectedConflicts ?? 0) + (validation.mtf?.rejectedInsufficient ?? 0) + (outOfSample.mtf?.rejectedConflicts ?? 0) + (outOfSample.mtf?.rejectedInsufficient ?? 0);
  const stressPassed = stressTests.slice(1).every((scenario) => scenario.passed);
  const passed = enough && mtfCoverageComplete && validation.expectancyR > 0 && validation.profitFactor >= 1.1 &&
    outOfSample.expectancyR > 0 && outOfSample.profitFactor >= 1.1 && positiveFolds >= 2 && stressPassed && !robustness.unstable;
  const verdict = !enough ? "INSUFFICIENT_SAMPLE" : passed ? "PASS" : "REJECT";
  const walkForwardTrades = folds.flatMap((fold) => fold.test.tradeLog);
  return {
    symbol, interval, candles: candles.length, from: candles[0]?.t ?? 0, to: candles.at(-1)?.t ?? 0,
    train, validation, outOfSample, walkForward: folds,
    walkForwardSummary: { folds: folds.length, positiveFolds, positiveRatio: folds.length ? positiveFolds / folds.length : 0, aggregateTest: calculateMetrics(walkForwardTrades, Math.max(0, folds.reduce((sum, fold) => sum + Math.round((fold.testTo - fold.testFrom) / Math.max(1, context.candleStepMs)), 0))) },
    bySetup: groupMetrics(allTrades, "setup", candles.length), byRegime: groupMetrics(allTrades, "regime", candles.length), byDirection: groupMetrics(allTrades, "direction", candles.length),
    verdict, confidence: Math.min(100, (Math.min(validation.trades, outOfSample.trades) / 30) * 100),
    overfitWarning: train.expectancyR > 0 && (validation.expectancyR <= 0 || outOfSample.expectancyR <= 0),
    robustness, setupRobustness, stressTests, setupStressTests,
    partitions: {
      train: breakdown(train.tradeLog, trainEnd),
      validation: breakdown(validation.tradeLog, validationEnd - trainEnd),
      outOfSample: breakdown(outOfSample.tradeLog, candles.length - validationEnd),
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
      multiTimeframeIncluded: mtfCoverageComplete,
      fundingPriceModel: "BYBIT_MARK_PRICE_KLINE_OPEN_AT_SETTLEMENT",
      terminalPositionPolicy: "FORCE_CLOSE_AT_LAST_AVAILABLE_CLOSE",
      sameCandlePolicy: "STOP_FIRST",
      monetaryBasis: "ONE_RISK_UNIT",
      multiTimeframeEvaluatedCandidates: mtfEvaluatedCandidates,
      multiTimeframeRejectedCandidates: mtfRejectedCandidates,
    },
    methodology: {
      trainPercent: BACKTEST_CONFIG.trainPercent, validationPercent: BACKTEST_CONFIG.validationPercent, testPercent: BACKTEST_CONFIG.testPercent,
      strategyVersion: STRATEGY.version, parameterVersion: STRATEGY.parameterVersion,
      backtestVersion: BACKTEST_CONFIG.version, parameterSelection: "FIXED_BEFORE_UNTOUCHED_TEST",
    },
  };
}
