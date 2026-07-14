import type { MarketRegime, SetupId, TradeDirection } from "./market.ts";
import type { RiskDecision } from "./risk-engine.ts";
import { DEGRADATION_CONFIG, PAPER_TRADING_CONFIG, STRATEGY } from "./strategy-config.ts";

export type PaperTradeStatus = "OPEN" | "TARGET_REACHED" | "STOPPED" | "EXPIRED" | "INVALIDATED";
export type PaperFeatureSnapshot = { regime: MarketRegime; atrPercent: number; relativeVolume: number; score: number; dataQuality: number };
export type PaperBacktestReference = {
  trades: number;
  expectancyR: number;
  expectancyCiLow: number;
  expectancyCiHigh: number;
  profitFactor: number;
  maxDrawdownR: number;
  signalFrequencyPerDay: number;
};
export type PaperFundingSettlement = { timestamp: number; rate: number; markPrice: number; cost: number };

export type PaperTrade = {
  id: string;
  symbol: string;
  interval: string;
  setup: SetupId;
  direction: TradeDirection;
  strategyVersion: string;
  parameterVersion: string;
  paperVersion: string;
  status: PaperTradeStatus;
  signalTime: number;
  observedAt: number;
  lastObservedAt: number;
  fundingCoverageComplete: boolean;
  expiresAt: number;
  immutablePlan: Readonly<{ entry: number; stop: number; target: number }>;
  availablePriceAfterSignal: number;
  fillPrice: number;
  quantity: number;
  riskAmount: number;
  spreadBps: number;
  entryLatencyMs: number;
  entrySlippageBps: number;
  exitSlippageBps: number | null;
  feeBpsPerSide: number;
  entryFee: number;
  exitFee: number;
  fundingCost: number;
  fundingSettlements: PaperFundingSettlement[];
  grossPnl: number | null;
  netPnl: number | null;
  resultR: number | null;
  paperVsBacktestR: number | null;
  exitTime: number | null;
  exitPrice: number | null;
  featureSnapshot: PaperFeatureSnapshot;
  backtestReference: PaperBacktestReference;
};

export type PaperEntryRequest = {
  id: string;
  symbol: string;
  interval: string;
  setup: SetupId;
  direction: TradeDirection;
  strategyVersion: string;
  parameterVersion: string;
  signalTime: number;
  observedAt: number;
  expiresAt: number;
  plan: { entry: number; stop: number; target: number };
  quotePrice: number;
  bestBid: number;
  bestAsk: number;
  profitabilityApproved: boolean;
  riskDecision: RiskDecision;
  dataHealthy: boolean;
  featureSnapshot: PaperFeatureSnapshot;
  backtestReference: PaperBacktestReference;
};

export type PaperObservation = {
  timestamp: number;
  candle: { o: number; h: number; l: number; c: number };
  bestBid: number;
  bestAsk: number;
  dataHealthy: boolean;
  funding: Array<{ timestamp: number; rate: number; markPrice: number }>;
};

export type PaperMetrics = {
  signals: number;
  completedTrades: number;
  wins: number;
  winRate: number;
  expectancyR: number;
  profitFactor: number;
  maxDrawdownR: number;
  averageSlippageBps: number;
  signalFrequencyPerDay: number;
  observationDays: number;
  paperVsBacktestR: number;
  incompleteFundingTrades: number;
};

export type DegradationStatus = "HEALTHY" | "DEGRADED" | "PAUSED";
export type DegradationReport = {
  version: string;
  status: DegradationStatus;
  reasons: string[];
  metrics: PaperMetrics;
  rolling: PaperMetrics;
  featureDriftScore: number | null;
  regimeCovered: boolean;
  dataHealthy: boolean;
};

export type PaperQualification = { passed: boolean; gates: Array<{ gate: string; passed: boolean; reason: string }> };

const positive = (value: number) => Number.isFinite(value) && value > 0;
const directionalBps = (direction: TradeDirection, from: number, to: number) =>
  (direction === "LONG" ? to - from : from - to) / from * 10_000;

export function createPaperTrade(request: PaperEntryRequest): { trade: PaperTrade | null; reasons: string[] } {
  const fillPrice = request.direction === "LONG" ? request.bestAsk : request.bestBid;
  const mid = (request.bestBid + request.bestAsk) / 2;
  const rawRisk = Math.abs(request.plan.entry - request.plan.stop);
  const driftR = rawRisk > 0 ? Math.max(0, request.direction === "LONG" ? fillPrice - request.plan.entry : request.plan.entry - fillPrice) / rawRisk : Number.POSITIVE_INFINITY;
  const validPlan = positive(request.plan.entry) && positive(request.plan.stop) && positive(request.plan.target) && rawRisk > 0 &&
    (request.direction === "LONG" ? request.plan.stop < request.plan.entry && request.plan.target > request.plan.entry : request.plan.stop > request.plan.entry && request.plan.target < request.plan.entry);
  const validBook = positive(request.bestBid) && positive(request.bestAsk) && request.bestAsk >= request.bestBid && positive(request.quotePrice);
  const reasons = [
    ...(!request.profitabilityApproved ? ["profitability-filter: setup has not passed independent evidence"] : []),
    ...(!request.riskDecision.allowed ? request.riskDecision.reasons.map((reason) => `risk-engine: ${reason}`) : []),
    ...(!request.dataHealthy ? ["data-quality: critical live data is not healthy"] : []),
    ...(!validPlan ? ["execution-plan: immutable entry/stop/target is invalid"] : []),
    ...(!validBook ? ["order-book: a real executable bid/ask is unavailable"] : []),
    ...(driftR > PAPER_TRADING_CONFIG.maximumEntryDriftR ? [`entry-drift: ${driftR.toFixed(3)}R exceeds ${PAPER_TRADING_CONFIG.maximumEntryDriftR}R`] : []),
  ];
  if (reasons.length) return { trade: null, reasons };
  const quantity = request.riskDecision.calculations.positionSize;
  const riskAmount = request.riskDecision.calculations.expectedNetLoss;
  const entryFee = fillPrice * quantity * STRATEGY.feeBpsPerSide / 10_000;
  return { trade: {
    id: request.id, symbol: request.symbol, interval: request.interval, setup: request.setup, direction: request.direction,
    strategyVersion: request.strategyVersion, parameterVersion: request.parameterVersion, paperVersion: PAPER_TRADING_CONFIG.version,
    status: "OPEN", signalTime: request.signalTime, observedAt: request.observedAt, lastObservedAt: request.observedAt,
    fundingCoverageComplete: true, expiresAt: request.expiresAt,
    immutablePlan: { ...request.plan }, availablePriceAfterSignal: request.quotePrice, fillPrice, quantity, riskAmount,
    spreadBps: (request.bestAsk - request.bestBid) / mid * 10_000,
    entryLatencyMs: Math.max(0, request.observedAt - request.signalTime),
    entrySlippageBps: directionalBps(request.direction, request.quotePrice, fillPrice), exitSlippageBps: null,
    feeBpsPerSide: STRATEGY.feeBpsPerSide, entryFee, exitFee: 0, fundingCost: 0, fundingSettlements: [],
    grossPnl: null, netPnl: null, resultR: null, paperVsBacktestR: null, exitTime: null, exitPrice: null,
    featureSnapshot: { ...request.featureSnapshot }, backtestReference: { ...request.backtestReference },
  }, reasons: [] };
}

export function reconcilePaperTrade(trade: PaperTrade, observation: PaperObservation): PaperTrade {
  const lastObservedAt = Number.isFinite(trade.lastObservedAt) ? trade.lastObservedAt : trade.observedAt;
  if (trade.status !== "OPEN" || observation.timestamp <= lastObservedAt) return trade;
  const fundingCoverageComplete = trade.fundingCoverageComplete === true &&
    observation.timestamp - lastObservedAt <= PAPER_TRADING_CONFIG.maximumObservationGapMs;
  if (!observation.dataHealthy)
    return { ...trade, lastObservedAt: observation.timestamp, fundingCoverageComplete: false };
  const applied = new Set(trade.fundingSettlements.map((item) => item.timestamp));
  const newFunding = observation.funding.filter((point) => point.timestamp > lastObservedAt && point.timestamp <= observation.timestamp && !applied.has(point.timestamp)).map((point) => {
    const directionalRate = trade.direction === "LONG" ? point.rate : -point.rate;
    return { ...point, cost: point.markPrice * trade.quantity * directionalRate };
  });
  const fundingSettlements = [...trade.fundingSettlements, ...newFunding].sort((a, b) => a.timestamp - b.timestamp);
  const fundingCost = fundingSettlements.reduce((sum, item) => sum + item.cost, 0);
  const stopped = trade.direction === "LONG" ? observation.candle.l <= trade.immutablePlan.stop : observation.candle.h >= trade.immutablePlan.stop;
  const targeted = trade.direction === "LONG" ? observation.candle.h >= trade.immutablePlan.target : observation.candle.l <= trade.immutablePlan.target;
  const expired = observation.timestamp >= trade.expiresAt;
  if (!stopped && !targeted && !expired)
    return { ...trade, lastObservedAt: observation.timestamp, fundingCoverageComplete, fundingCost, fundingSettlements };
  const status: PaperTradeStatus = stopped ? "STOPPED" : targeted ? "TARGET_REACHED" : "EXPIRED";
  const referenceExit = stopped ? trade.immutablePlan.stop : targeted ? trade.immutablePlan.target : observation.candle.c;
  const executableExit = trade.direction === "LONG" ? observation.bestBid : observation.bestAsk;
  const exitPrice = stopped
    ? trade.direction === "LONG" ? Math.min(referenceExit, executableExit, observation.candle.o) : Math.max(referenceExit, executableExit, observation.candle.o)
    : targeted ? referenceExit : executableExit;
  const exitFee = exitPrice * trade.quantity * trade.feeBpsPerSide / 10_000;
  const grossPnl = (trade.direction === "LONG" ? exitPrice - trade.fillPrice : trade.fillPrice - exitPrice) * trade.quantity;
  const netPnl = grossPnl - trade.entryFee - exitFee - fundingCost;
  const resultR = trade.riskAmount > 0 ? netPnl / trade.riskAmount : 0;
  return {
    ...trade, status, lastObservedAt: observation.timestamp, fundingCoverageComplete, fundingCost, fundingSettlements, exitTime: observation.timestamp, exitPrice,
    exitSlippageBps: directionalBps(trade.direction, referenceExit, exitPrice), exitFee, grossPnl, netPnl, resultR,
    paperVsBacktestR: resultR - trade.backtestReference.expectancyR,
  };
}

function metricsFor(trades: PaperTrade[], now: number): PaperMetrics {
  const ordered = [...trades].sort((a, b) => a.signalTime - b.signalTime);
  const completed = ordered.filter((trade) => trade.resultR !== null);
  const results = completed.map((trade) => trade.resultR!);
  const wins = results.filter((value) => value > 0);
  const losses = results.filter((value) => value <= 0);
  let equity = 0, peak = 0, maxDrawdownR = 0;
  for (const value of results) { equity += value; peak = Math.max(peak, equity); maxDrawdownR = Math.max(maxDrawdownR, peak - equity); }
  const grossWin = wins.reduce((sum, value) => sum + value, 0);
  const grossLoss = Math.abs(losses.reduce((sum, value) => sum + value, 0));
  const first = ordered[0]?.signalTime ?? now;
  const observationDays = Math.max(0, (now - first) / 86_400_000);
  return {
    signals: ordered.length, completedTrades: completed.length, wins: wins.length,
    winRate: completed.length ? wins.length / completed.length : 0,
    expectancyR: completed.length ? results.reduce((sum, value) => sum + value, 0) / completed.length : 0,
    profitFactor: grossLoss ? grossWin / grossLoss : grossWin > 0 ? Number.POSITIVE_INFINITY : 0,
    maxDrawdownR,
    averageSlippageBps: completed.length ? completed.reduce((sum, trade) => sum + Math.max(0, trade.entrySlippageBps) + Math.max(0, trade.exitSlippageBps ?? 0), 0) / completed.length : 0,
    signalFrequencyPerDay: observationDays > 0 ? trades.length / observationDays : 0,
    observationDays,
    paperVsBacktestR: completed.length ? completed.reduce((sum, trade) => sum + (trade.paperVsBacktestR ?? 0), 0) / completed.length : 0,
    incompleteFundingTrades: completed.filter((trade) => !trade.fundingCoverageComplete).length,
  };
}

export function calculatePaperMetrics(trades: PaperTrade[], now = Date.now()) { return metricsFor(trades, now); }

function featureDrift(trades: PaperTrade[]) {
  if (trades.length < DEGRADATION_CONFIG.minimumTradesForDecision) return null;
  const ordered = [...trades].sort((a, b) => a.signalTime - b.signalTime);
  const midpoint = Math.floor(trades.length / 2);
  const means = (items: PaperTrade[]) => ({
    atr: items.reduce((sum, trade) => sum + trade.featureSnapshot.atrPercent, 0) / items.length,
    volume: items.reduce((sum, trade) => sum + trade.featureSnapshot.relativeVolume, 0) / items.length,
    score: items.reduce((sum, trade) => sum + trade.featureSnapshot.score, 0) / items.length,
  });
  const reference = means(ordered.slice(0, midpoint)), recent = means(ordered.slice(-midpoint));
  const relative = (before: number, after: number) => Math.abs(after - before) / Math.max(Math.abs(before), 1e-9);
  return Math.min(1, (relative(reference.atr, recent.atr) + relative(reference.volume, recent.volume) + Math.abs(recent.score - reference.score) / 100) / 3);
}

export function evaluateDegradation({ trades, baseline, now = Date.now(), dataHealthy, dataQuality, currentRegime, researchedRegimes }: {
  trades: PaperTrade[]; baseline: PaperBacktestReference; now?: number; dataHealthy: boolean; dataQuality: number;
  currentRegime: MarketRegime; researchedRegimes: MarketRegime[];
}): DegradationReport {
  const metrics = metricsFor(trades, now);
  const rollingTrades = [...trades].sort((a, b) => a.signalTime - b.signalTime).slice(-DEGRADATION_CONFIG.rollingTrades);
  const rolling = metricsFor(rollingTrades, now);
  const drift = featureDrift(trades);
  const regimeCovered = researchedRegimes.includes(currentRegime);
  const pause: string[] = [], degraded: string[] = [];
  if (!dataHealthy || dataQuality < DEGRADATION_CONFIG.minimumDataQuality) pause.push(`Data quality ${dataQuality.toFixed(0)}/100 is below the required healthy boundary`);
  if (rolling.incompleteFundingTrades > 0) pause.push(`${rolling.incompleteFundingTrades} rolling trades have incomplete funding observation coverage`);
  if (!regimeCovered) pause.push(`${currentRegime} is not covered by validated historical evidence`);
  if (rolling.completedTrades > 0 && rolling.expectancyR < 0) {
    const reason = `Rolling expectancy is negative at ${rolling.expectancyR.toFixed(3)}R`;
    if (rolling.completedTrades >= DEGRADATION_CONFIG.minimumTradesForDecision) pause.push(reason); else degraded.push(reason);
  }
  const drawdownLimit = Math.min(PAPER_TRADING_CONFIG.maximumDrawdownR, baseline.maxDrawdownR * DEGRADATION_CONFIG.maximumDrawdownVsOosMultiplier);
  if (rolling.completedTrades > 0 && rolling.maxDrawdownR > drawdownLimit) pause.push(`Rolling drawdown ${rolling.maxDrawdownR.toFixed(2)}R exceeds ${drawdownLimit.toFixed(2)}R`);
  if (rolling.completedTrades > 0 && rolling.expectancyR < baseline.expectancyCiLow) {
    const reason = `Paper expectancy ${rolling.expectancyR.toFixed(3)}R is below OOS CI ${baseline.expectancyCiLow.toFixed(3)}R`;
    if (rolling.completedTrades >= DEGRADATION_CONFIG.minimumTradesForDecision) pause.push(reason); else degraded.push(reason);
  }
  if (rolling.completedTrades > 0 && rolling.expectancyR > baseline.expectancyCiHigh)
    degraded.push(`Paper expectancy ${rolling.expectancyR.toFixed(3)}R is above OOS CI ${baseline.expectancyCiHigh.toFixed(3)}R`);
  const modelSlippage = STRATEGY.slippageBpsPerSide;
  if (rolling.averageSlippageBps > modelSlippage * DEGRADATION_CONFIG.pauseSlippageVsModelMultiplier) pause.push(`Rolling slippage ${rolling.averageSlippageBps.toFixed(2)} bps exceeds 2× model`);
  else if (rolling.averageSlippageBps > modelSlippage * DEGRADATION_CONFIG.maximumSlippageVsModelMultiplier) degraded.push(`Rolling slippage ${rolling.averageSlippageBps.toFixed(2)} bps exceeds 1.5× model`);
  if (metrics.observationDays >= DEGRADATION_CONFIG.minimumFrequencyObservationDays && baseline.signalFrequencyPerDay > 0) {
    const ratio = metrics.signalFrequencyPerDay / baseline.signalFrequencyPerDay;
    if (ratio < DEGRADATION_CONFIG.minimumSignalFrequencyRatio || ratio > DEGRADATION_CONFIG.maximumSignalFrequencyRatio)
      degraded.push(`Signal frequency ratio ${ratio.toFixed(2)} is outside ${DEGRADATION_CONFIG.minimumSignalFrequencyRatio}–${DEGRADATION_CONFIG.maximumSignalFrequencyRatio}`);
  }
  if (drift !== null && drift > DEGRADATION_CONFIG.maximumFeatureDriftScore) degraded.push(`Feature drift ${drift.toFixed(3)} exceeds ${DEGRADATION_CONFIG.maximumFeatureDriftScore}`);
  return { version: DEGRADATION_CONFIG.version, status: pause.length ? "PAUSED" : degraded.length ? "DEGRADED" : "HEALTHY", reasons: [...pause, ...degraded], metrics, rolling, featureDriftScore: drift, regimeCovered, dataHealthy };
}

export function qualifyPaperTrading(metrics: PaperMetrics, baseline: PaperBacktestReference): PaperQualification {
  const gates = [
    { gate: "paper-sample", passed: metrics.completedTrades >= PAPER_TRADING_CONFIG.minimumCompletedTrades, reason: `${metrics.completedTrades}/${PAPER_TRADING_CONFIG.minimumCompletedTrades} completed trades` },
    { gate: "observation-period", passed: metrics.observationDays >= PAPER_TRADING_CONFIG.minimumObservationDays, reason: `${metrics.observationDays.toFixed(1)}/${PAPER_TRADING_CONFIG.minimumObservationDays} days` },
    { gate: "paper-expectancy", passed: metrics.expectancyR > PAPER_TRADING_CONFIG.minimumExpectancyR, reason: `${metrics.expectancyR.toFixed(3)}R paper expectancy` },
    { gate: "paper-profit-factor", passed: metrics.profitFactor >= PAPER_TRADING_CONFIG.minimumProfitFactor, reason: `${metrics.profitFactor.toFixed(2)} / ${PAPER_TRADING_CONFIG.minimumProfitFactor} minimum` },
    { gate: "paper-drawdown", passed: metrics.maxDrawdownR <= PAPER_TRADING_CONFIG.maximumDrawdownR, reason: `${metrics.maxDrawdownR.toFixed(2)}R / ${PAPER_TRADING_CONFIG.maximumDrawdownR}R maximum` },
    { gate: "paper-slippage", passed: metrics.averageSlippageBps <= PAPER_TRADING_CONFIG.maximumAverageSlippageBps, reason: `${metrics.averageSlippageBps.toFixed(2)} bps / ${PAPER_TRADING_CONFIG.maximumAverageSlippageBps} bps maximum` },
    { gate: "funding-coverage", passed: metrics.incompleteFundingTrades === 0, reason: `${metrics.incompleteFundingTrades} completed trades have observation gaps that prevent exact funding attribution` },
    { gate: "paper-oos-alignment", passed: metrics.expectancyR >= baseline.expectancyCiLow && metrics.expectancyR <= baseline.expectancyCiHigh, reason: `${metrics.expectancyR.toFixed(3)}R vs OOS CI ${baseline.expectancyCiLow.toFixed(3)}…${baseline.expectancyCiHigh.toFixed(3)}R` },
  ];
  return { passed: gates.every((gate) => gate.passed), gates };
}
