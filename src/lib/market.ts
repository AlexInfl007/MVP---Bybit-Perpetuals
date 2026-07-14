import {
  INTERVAL_MS,
  STRATEGY,
  isSupportedInterval,
  type SupportedInterval,
} from "./strategy-config.ts";
import { buildMarketFeatures, calculateAtr, calculateEma, type MarketFeatures } from "./feature-engine.ts";

export type RawCandle = [string, string, string, string, string, string, string];
export type DataStatus = "loading" | "live" | "stale" | "degraded" | "error";

export type SourceHealth = {
  status: DataStatus;
  updatedAt: number | null;
  message?: string;
};

export type Market = {
  source: string;
  receivedAt: number;
  symbol: string;
  interval: string;
  status: DataStatus;
  degraded: string[];
  klines: RawCandle[];
  orderbook: { b: string[][]; a: string[][]; ts: number };
  ticker: {
    lastPrice: string;
    markPrice?: string;
    price24hPcnt: string;
    turnover24h: string;
    volume24h?: string;
    fundingRate: string;
    nextFundingTime: string;
    openInterest: string;
    openInterestValue?: string;
  };
  oi: { openInterest: string; timestamp: string }[];
  ratio: { buyRatio: string; sellRatio: string; timestamp: string }[];
  funding: { fundingRate: string; fundingRateTimestamp: string }[];
  trades: { execId: string; price: string; size: string; side: string; time: string }[];
  liquidations: { price: string; size: string; side: string; time: string }[];
  health: Record<string, SourceHealth>;
};

export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number; turnover?: number };
export type MarketRegime =
  | "TREND_UP"
  | "TREND_DOWN"
  | "RANGE"
  | "LOW_VOLATILITY"
  | "VOLATILITY_EXPANSION"
  | "HIGH_VOLATILITY"
  | "POSSIBLE_SQUEEZE"
  | "POSSIBLE_REVERSAL"
  | "UNCERTAIN";
export const SETUP_IDS = [
  "LIQUIDITY_RECLAIM_LONG",
  "LIQUIDITY_RECLAIM_SHORT",
  "MOMENTUM_BREAKOUT_LONG",
  "MOMENTUM_BREAKDOWN_SHORT",
  "BREAKOUT_RETEST_LONG",
  "BREAKOUT_RETEST_SHORT",
  "TREND_PULLBACK_LONG",
  "TREND_PULLBACK_SHORT",
  "RANGE_MEAN_REVERSION_LONG",
  "RANGE_MEAN_REVERSION_SHORT",
] as const;
export type SetupId = (typeof SETUP_IDS)[number];
export type TradeDirection = "LONG" | "SHORT";
export type StrategyDefinition = {
  family: string;
  direction: TradeDirection;
  allowedRegimes: readonly MarketRegime[];
  formation: string;
  confirmation: string;
  invalidation: string;
  entry: string;
  stop: string;
  target: string;
  expirationCandles: number;
  minimumRiskReward: number;
  dataSources: readonly string[];
  acceptance: string;
  rejection: string;
};

const strategyDefinition = (direction: TradeDirection, family: string, allowedRegimes: readonly MarketRegime[], formation: string, confirmation: string): StrategyDefinition => ({
  family, direction, allowedRegimes, formation, confirmation,
  invalidation: direction === "LONG" ? "Closed price reaches or crosses the fixed stop below the confirming structure" : "Closed price reaches or crosses the fixed stop above the confirming structure",
  entry: "Close of the completed confirming candle; execution drift is capped by the shared execution plan",
  stop: direction === "LONG" ? "Below the confirming low or the configured ATR distance, whichever is farther" : "Above the confirming high or the configured ATR distance, whichever is farther",
  target: `Fixed ${STRATEGY.targetR}R objective from executable entry and immutable stop`,
  expirationCandles: STRATEGY.maxHoldingCandles,
  minimumRiskReward: STRATEGY.minRiskReward,
  dataSources: ["validated closed OHLCV candles"],
  acceptance: "Formation, confirmation, volume, regime, volatility, score and risk/reward gates all pass",
  rejection: "Any failed gate is retained verbatim; filters are never relaxed to increase signal count",
});

export const STRATEGY_CATALOG: Record<SetupId, StrategyDefinition> = {
  LIQUIDITY_RECLAIM_LONG: strategyDefinition("LONG", "liquidity sweep + reclaim", ["TREND_UP", "VOLATILITY_EXPANSION", "RANGE"], "Price sweeps the prior-window low", "The same completed candle closes bullish back above the swept low with relative volume"),
  LIQUIDITY_RECLAIM_SHORT: strategyDefinition("SHORT", "liquidity sweep + reclaim", ["TREND_DOWN", "VOLATILITY_EXPANSION", "RANGE"], "Price sweeps the prior-window high", "The same completed candle closes bearish back below the swept high with relative volume"),
  MOMENTUM_BREAKOUT_LONG: strategyDefinition("LONG", "breakout + confirmation", ["TREND_UP", "VOLATILITY_EXPANSION"], "Price challenges the prior-window high", "A completed bullish candle closes above the high with breakout relative volume"),
  MOMENTUM_BREAKDOWN_SHORT: strategyDefinition("SHORT", "breakout + confirmation", ["TREND_DOWN", "VOLATILITY_EXPANSION"], "Price challenges the prior-window low", "A completed bearish candle closes below the low with breakout relative volume"),
  BREAKOUT_RETEST_LONG: strategyDefinition("LONG", "breakout + retest", ["TREND_UP", "VOLATILITY_EXPANSION"], "A completed candle broke the prior-window high within the recent retest window", "The current completed bullish candle tests and reclaims the broken high"),
  BREAKOUT_RETEST_SHORT: strategyDefinition("SHORT", "breakout + retest", ["TREND_DOWN", "VOLATILITY_EXPANSION"], "A completed candle broke the prior-window low within the recent retest window", "The current completed bearish candle tests and rejects the broken low"),
  TREND_PULLBACK_LONG: strategyDefinition("LONG", "trend pullback", ["TREND_UP"], "Price pulls back into the fast-EMA/ATR reaction area in an uptrend", "A completed bullish candle closes back above the fast EMA with relative volume"),
  TREND_PULLBACK_SHORT: strategyDefinition("SHORT", "trend pullback", ["TREND_DOWN"], "Price pulls back into the fast-EMA/ATR reaction area in a downtrend", "A completed bearish candle closes back below the fast EMA with relative volume"),
  RANGE_MEAN_REVERSION_LONG: strategyDefinition("LONG", "range mean reversion", ["RANGE"], "Price tests the lower boundary of a statistically bounded prior range without sweeping it", "A completed bullish candle rejects the boundary and closes inward with relative volume"),
  RANGE_MEAN_REVERSION_SHORT: strategyDefinition("SHORT", "range mean reversion", ["RANGE"], "Price tests the upper boundary of a statistically bounded prior range without sweeping it", "A completed bearish candle rejects the boundary and closes inward with relative volume"),
};
export type PipelineStage = { stage: string; passed: boolean; reason: string };
export type Candidate = {
  setup: SetupId;
  direction: TradeDirection;
  accepted: boolean;
  reasons: string[];
  rejectionReasons: string[];
  score: number;
  entry: number;
  stop: number;
  target: number;
  riskReward: number;
  regime: MarketRegime;
  stages: PipelineStage[];
  strategy: StrategyDefinition;
};

export type ExecutionPlan = {
  direction: TradeDirection;
  entry: number;
  stop: number;
  target: number;
  riskReward: number;
};

export type Analysis = {
  last: Candle;
  upper: number;
  lower: number;
  imbalance: number;
  oiChange: number;
  momentum: number;
  volRatio: number;
  atr: number;
  score: number;
  signal: SetupId | "WAIT_FOR_CONFIRMATION";
  bids: number[][];
  asks: number[][];
  regime: MarketRegime;
  candidate: Candidate | null;
  diagnostics: PipelineStage[];
  candleCount: number;
  closedThrough: number;
};

export type CriticalMarketHealthGate = {
  passed: boolean;
  reason: string;
};

export type NormalizationResult = {
  candles: Candle[];
  duplicates: number;
  invalid: number;
  gaps: number;
  openCandles: number;
};

const finitePositive = (value: number) => Number.isFinite(value) && value > 0;

export function normalizeCandles(
  rows: RawCandle[],
  interval: string,
  now = Date.now(),
  closedOnly = true,
): NormalizationResult {
  if (!isSupportedInterval(interval))
    return { candles: [], duplicates: 0, invalid: rows.length, gaps: 0, openCandles: 0 };
  const step = INTERVAL_MS[interval];
  const byTimestamp = new Map<number, Candle>();
  const seenTimestamps = new Set<number>();
  let invalid = 0;
  let duplicates = 0;
  let openCandles = 0;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 7) {
      invalid += 1;
      continue;
    }
    const candle: Candle = {
      t: Number(row[0]), o: Number(row[1]), h: Number(row[2]), l: Number(row[3]),
      c: Number(row[4]), v: Number(row[5]), turnover: Number(row[6]),
    };
    const valid = Number.isInteger(candle.t) && candle.t >= 0 && candle.t % step === 0 && finitePositive(candle.o) &&
      finitePositive(candle.h) && finitePositive(candle.l) && finitePositive(candle.c) &&
      Number.isFinite(candle.v) && candle.v >= 0 && candle.h >= Math.max(candle.o, candle.c) &&
      candle.l <= Math.min(candle.o, candle.c) && candle.h >= candle.l;
    if (!valid) { invalid += 1; continue; }
    if (seenTimestamps.has(candle.t)) duplicates += 1;
    seenTimestamps.add(candle.t);
    if (candle.t + step > now) {
      openCandles += 1;
      if (closedOnly) continue;
    }
    byTimestamp.set(candle.t, candle);
  }
  const candles = [...byTimestamp.values()].sort((a, b) => a.t - b.t);
  let gaps = 0;
  for (let index = 1; index < candles.length; index += 1)
    if (candles[index].t - candles[index - 1].t !== step)
      gaps += Math.max(1, Math.floor((candles[index].t - candles[index - 1].t) / step) - 1);
  return { candles, duplicates, invalid, gaps, openCandles };
}

export function parseCandles(market: Market | null, now = Date.now()): Candle[] {
  return market ? normalizeCandles(market.klines, market.interval, now, true).candles : [];
}

export function ema(values: number[], period: number): number[] {
  return calculateEma(values, period);
}

export function atr(candles: Candle[], period: number = STRATEGY.atrPeriod): number[] {
  return calculateAtr(candles, period);
}

export function classifyRegime(candles: Candle[], index = candles.length - 1, suppliedFeatures?: MarketFeatures): MarketRegime {
  if (index < STRATEGY.slowEma + 5) return "UNCERTAIN";
  return (suppliedFeatures ?? buildMarketFeatures(candles)).regime[index];
}

export function detectCandidate(candles: Candle[], index = candles.length - 1, suppliedFeatures?: MarketFeatures): Candidate | null {
  if (index < Math.max(STRATEGY.slowEma + 5, STRATEGY.historyWindow)) return null;
  const features = suppliedFeatures ?? buildMarketFeatures(candles);
  const signal = candles[index];
  const history = candles.slice(index - STRATEGY.historyWindow, index);
  const fast = features.fastEma;
  const slow = features.slowEma;
  const currentAtr = features.atr[index];
  const priorLow = Math.min(...history.map((item) => item.l));
  const priorHigh = Math.max(...history.map((item) => item.h));
  const averageVolume = history.reduce((sum, item) => sum + item.v, 0) / history.length;
  const volumeRatio = signal.v / (averageVolume || 1);
  const atrPercent = (currentAtr / signal.c) * 100;
  const regime = features.regime[index];
  const reclaimLong = signal.l < priorLow && signal.c > priorLow && signal.c > signal.o && volumeRatio >= STRATEGY.minVolumeRatio;
  const reclaimShort = signal.h > priorHigh && signal.c < priorHigh && signal.c < signal.o && volumeRatio >= STRATEGY.minVolumeRatio;
  const breakoutLong = signal.c > priorHigh && signal.c > signal.o && volumeRatio >= STRATEGY.breakoutVolumeRatio;
  const breakdownShort = signal.c < priorLow && signal.c < signal.o && volumeRatio >= STRATEGY.breakoutVolumeRatio;
  const recentBreakouts = Array.from({ length: Math.min(6, index - STRATEGY.historyWindow) }, (_, offset) => index - 1 - offset).map((breakoutIndex) => {
    const reference = candles.slice(breakoutIndex - STRATEGY.historyWindow, breakoutIndex);
    const referenceHigh = Math.max(...reference.map((item) => item.h));
    const referenceLow = Math.min(...reference.map((item) => item.l));
    return { breakoutIndex, candle: candles[breakoutIndex], referenceHigh, referenceLow };
  });
  const priorBullBreakout = recentBreakouts.find((item) => item.candle.c > item.referenceHigh && item.candle.c > item.candle.o);
  const priorBearBreakout = recentBreakouts.find((item) => item.candle.c < item.referenceLow && item.candle.c < item.candle.o);
  const breakoutRetestLong = Boolean(priorBullBreakout && signal.l <= priorBullBreakout.referenceHigh + currentAtr * 0.25 && signal.c > priorBullBreakout.referenceHigh && signal.c > signal.o && volumeRatio >= STRATEGY.retestVolumeRatio);
  const breakoutRetestShort = Boolean(priorBearBreakout && signal.h >= priorBearBreakout.referenceLow - currentAtr * 0.25 && signal.c < priorBearBreakout.referenceLow && signal.c < signal.o && volumeRatio >= STRATEGY.retestVolumeRatio);
  const pullbackLong = regime === "TREND_UP" && signal.l <= fast[index] + currentAtr * STRATEGY.pullbackAtrTolerance && signal.c > fast[index] && signal.c > signal.o && volumeRatio >= STRATEGY.pullbackVolumeRatio;
  const pullbackShort = regime === "TREND_DOWN" && signal.h >= fast[index] - currentAtr * STRATEGY.pullbackAtrTolerance && signal.c < fast[index] && signal.c < signal.o && volumeRatio >= STRATEGY.pullbackVolumeRatio;
  const rangeWidthAtr = currentAtr > 0 ? (priorHigh - priorLow) / currentAtr : Number.POSITIVE_INFINITY;
  const boundedRange = regime === "RANGE" && rangeWidthAtr >= STRATEGY.rangeMinimumAtrWidth && rangeWidthAtr <= STRATEGY.rangeMaximumAtrWidth;
  const rangeLong = boundedRange && signal.l >= priorLow && signal.l <= priorLow + currentAtr * STRATEGY.rangeBoundaryAtrTolerance && signal.c > signal.o && signal.c > priorLow + currentAtr * STRATEGY.rangeBoundaryAtrTolerance && volumeRatio >= STRATEGY.rangeReversionVolumeRatio;
  const rangeShort = boundedRange && signal.h <= priorHigh && signal.h >= priorHigh - currentAtr * STRATEGY.rangeBoundaryAtrTolerance && signal.c < signal.o && signal.c < priorHigh - currentAtr * STRATEGY.rangeBoundaryAtrTolerance && volumeRatio >= STRATEGY.rangeReversionVolumeRatio;
  if (!reclaimLong && !reclaimShort && !breakoutLong && !breakdownShort && !breakoutRetestLong && !breakoutRetestShort && !pullbackLong && !pullbackShort && !rangeLong && !rangeShort) return null;
  const setup: SetupId = reclaimLong ? "LIQUIDITY_RECLAIM_LONG"
    : reclaimShort ? "LIQUIDITY_RECLAIM_SHORT"
      : breakoutLong ? "MOMENTUM_BREAKOUT_LONG"
        : breakdownShort ? "MOMENTUM_BREAKDOWN_SHORT"
          : breakoutRetestLong ? "BREAKOUT_RETEST_LONG"
            : breakoutRetestShort ? "BREAKOUT_RETEST_SHORT"
              : pullbackLong ? "TREND_PULLBACK_LONG"
                : pullbackShort ? "TREND_PULLBACK_SHORT"
                  : rangeLong ? "RANGE_MEAN_REVERSION_LONG"
                    : "RANGE_MEAN_REVERSION_SHORT";
  const direction: TradeDirection = setup.endsWith("LONG") ? "LONG" : "SHORT";
  const trendAligned = direction === "LONG"
    ? fast[index] > slow[index] && slow[index] > slow[index - 5]
    : fast[index] < slow[index] && slow[index] < slow[index - 5];
  const reclaim = reclaimLong || reclaimShort;
  const retest = breakoutRetestLong || breakoutRetestShort;
  const pullback = pullbackLong || pullbackShort;
  const rangeReversion = rangeLong || rangeShort;
  const definition = STRATEGY_CATALOG[setup];
  const regimeAllowed = definition.allowedRegimes.includes(regime);
  const volatilityAllowed = atrPercent >= STRATEGY.minAtrPercent && atrPercent <= STRATEGY.maxAtrPercent;
  const entry = signal.c;
  const stop = direction === "LONG"
    ? Math.min(signal.l, entry - currentAtr * STRATEGY.stopAtrMultiple)
    : Math.max(signal.h, entry + currentAtr * STRATEGY.stopAtrMultiple);
  const risk = direction === "LONG" ? entry - stop : stop - entry;
  const target = direction === "LONG" ? entry + risk * STRATEGY.targetR : entry - risk * STRATEGY.targetR;
  const riskReward = risk > 0 ? Math.abs(target - entry) / risk : 0;
  const riskAllowed = risk > 0 && risk / entry <= 0.04 && riskReward >= STRATEGY.minRiskReward;
  const stages: PipelineStage[] = [
    { stage: "formation", passed: true, reason: reclaim
      ? `Sweep and reclaim of the prior ${direction === "LONG" ? "low" : "high"}`
      : retest ? `${direction === "LONG" ? "Bullish" : "Bearish"} breakout followed by a closed retest of the broken level`
        : pullback ? `Trend-aligned pullback into the fast EMA/ATR reaction area`
          : rangeReversion ? `${direction === "LONG" ? "Lower" : "Upper"} range boundary rejected on the completed candle`
            : `Close ${direction === "LONG" ? "above prior high" : "below prior low"} with volume` },
    { stage: "confirmation", passed: true, reason: definition.confirmation },
    { stage: "volume", passed: volumeRatio >= (reclaim ? STRATEGY.minVolumeRatio : retest ? STRATEGY.retestVolumeRatio : pullback ? STRATEGY.pullbackVolumeRatio : rangeReversion ? STRATEGY.rangeReversionVolumeRatio : STRATEGY.breakoutVolumeRatio), reason: `Volume ${volumeRatio.toFixed(2)}×` },
    { stage: "regime", passed: regimeAllowed, reason: `${regime}${trendAligned ? " · trend aligned" : ""}` },
    { stage: "volatility", passed: volatilityAllowed, reason: `ATR ${atrPercent.toFixed(2)}%` },
    { stage: "risk-reward", passed: riskAllowed, reason: risk > 0 ? `Risk ${(risk / entry * 100).toFixed(2)}% · ${riskReward.toFixed(1)}R` : "Invalid stop distance" },
  ];
  const rejectionReasons = stages.filter((item) => !item.passed).map((item) => `${item.stage}: ${item.reason}`);
  const reasons = stages.filter((item) => item.passed).map((item) => item.reason);
  const scoreStages = stages.filter((item) => item.stage !== "confirmation");
  const score = Math.min(92, 45 + scoreStages.filter((item) => item.passed).length * 9 + (trendAligned ? 5 : 0));
  return { setup, direction, accepted: rejectionReasons.length === 0 && score >= STRATEGY.liveQualityThreshold, reasons, rejectionReasons, score, entry, stop, target, riskReward, regime, stages, strategy: definition };
}

export function materializeExecutionPlan(candidate: Candidate, executableEntry: number): ExecutionPlan | null {
  if (!Number.isFinite(executableEntry) || executableEntry <= 0) return null;
  const originalRisk = Math.abs(candidate.entry - candidate.stop);
  if (!(originalRisk > 0) || Math.abs(executableEntry - candidate.entry) > originalRisk * STRATEGY.maxEntryDriftR) return null;
  const risk = candidate.direction === "LONG"
    ? executableEntry - candidate.stop
    : candidate.stop - executableEntry;
  if (!(risk > 0) || risk / executableEntry > 0.04) return null;
  const stop = candidate.stop;
  const target = candidate.direction === "LONG"
    ? executableEntry + risk * STRATEGY.targetR
    : executableEntry - risk * STRATEGY.targetR;
  return { direction: candidate.direction, entry: executableEntry, stop, target, riskReward: STRATEGY.targetR };
}

export function evaluateCriticalMarketHealth(market: Market | null, lastClosedCandle: Candle | null, now = Date.now()): CriticalMarketHealthGate {
  if (!market) return { passed: false, reason: "Market snapshot unavailable" };
  if (market.status === "loading") return { passed: false, reason: "Market snapshot is still loading" };
  if (market.status === "stale") return { passed: false, reason: "Market snapshot is stale" };
  if (market.status === "error") return { passed: false, reason: "Market snapshot is in error state" };
  const klinesStatus = market.health.klines?.status;
  if (klinesStatus && klinesStatus !== "live") return { passed: false, reason: `Klines health is ${klinesStatus}` };
  const tickerStatus = market.health.ticker?.status;
  if (tickerStatus && tickerStatus !== "live") return { passed: false, reason: `Ticker health is ${tickerStatus}` };
  const tickerUpdatedAt = market.health.ticker?.updatedAt;
  if (!tickerUpdatedAt || now - tickerUpdatedAt > STRATEGY.staleAfterMs) return { passed: false, reason: "Ticker data is stale" };
  if (!lastClosedCandle) return { passed: false, reason: "No validated closed candle is available" };
  const interval = isSupportedInterval(market.interval) ? market.interval : "15";
  const step = INTERVAL_MS[interval];
  if (now - (lastClosedCandle.t + step) > step * 2) return { passed: false, reason: "Last closed candle is stale" };
  return { passed: true, reason: market.degraded.length ? `Optional degraded: ${market.degraded.join(", ")}` : "Critical market data is fresh" };
}

export function analyze(candles: Candle[], market: Market | null, now = Date.now()): Analysis | null {
  if (candles.length < STRATEGY.slowEma + 6 || !market) return null;
  const last = candles[candles.length - 1];
  const interval = isSupportedInterval(market.interval) ? market.interval : "15";
  const step = INTERVAL_MS[interval];
  let gaps = 0;
  for (let index = 1; index < candles.length; index += 1)
    if (candles[index].t - candles[index - 1].t !== step) gaps += 1;
  const continuityPassed = gaps / Math.max(1, candles.length - 1) <= STRATEGY.maxGapRatio;
  const freshnessPassed = now - (last.t + step) <= step * 2;
  const recent = candles.slice(-48, -1);
  const upper = Math.max(...recent.map((item) => item.h));
  const lower = Math.min(...recent.map((item) => item.l));
  const bids = market.orderbook.b.map(([price, size]) => [Number(price), Number(size)]).filter((x) => x.every(Number.isFinite));
  const asks = market.orderbook.a.map(([price, size]) => [Number(price), Number(size)]).filter((x) => x.every(Number.isFinite));
  const bidVolume = bids.reduce((sum, item) => sum + item[1], 0);
  const askVolume = asks.reduce((sum, item) => sum + item[1], 0);
  const imbalance = (bidVolume - askVolume) / (bidVolume + askVolume || 1);
  const oiNow = Number(market.oi[0]?.openInterest || 0);
  const oiPrevious = Number(market.oi[1]?.openInterest || oiNow);
  const oiChange = oiPrevious ? (oiNow / oiPrevious - 1) * 100 : 0;
  const averageVolume = recent.reduce((sum, item) => sum + item.v, 0) / recent.length;
  const volRatio = last.v / (averageVolume || 1);
  const momentum = (last.c / recent[0].o - 1) * 100;
  const volatility = atr(candles);
  const detected = detectCandidate(candles);
  const healthGate = evaluateCriticalMarketHealth(market, last, now);
  const criticalDataPassed = continuityPassed && freshnessPassed && healthGate.passed;
  const candidate = detected ? {
    ...detected,
    accepted: detected.accepted && criticalDataPassed,
    rejectionReasons: criticalDataPassed
      ? detected.rejectionReasons
      : [...detected.rejectionReasons, !continuityPassed ? `data: ${gaps} candle gaps` : `data: ${healthGate.reason.toLowerCase()}`],
  } : null;
  const diagnostics: PipelineStage[] = [
    { stage: "data", passed: criticalDataPassed, reason: !continuityPassed ? `${gaps} timestamp gaps` : !freshnessPassed ? "Last closed candle is stale" : healthGate.reason },
    { stage: "closed-candle", passed: true, reason: `Last closed candle ${new Date(last.t).toISOString()}` },
    ...(candidate?.stages ?? [{ stage: "formation", passed: false, reason: "No supported setup on the latest closed candle" }]),
  ];
  return {
    last, upper, lower, imbalance, oiChange, momentum, volRatio,
    atr: volatility.at(-1) ?? 0,
    score: candidate?.score ?? 0,
    signal: candidate?.accepted ? candidate.setup : "WAIT_FOR_CONFIRMATION",
    bids, asks, regime: candidate?.regime ?? classifyRegime(candles), candidate,
    diagnostics, candleCount: candles.length, closedThrough: last.t,
  };
}

export const formatPrice = (value: number) => value.toLocaleString("en-US", {
  minimumFractionDigits: value < 100 ? 2 : 1,
  maximumFractionDigits: value < 100 ? 4 : 1,
});
export const compact = (value: number) => Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 }).format(value);

export type { SupportedInterval };
