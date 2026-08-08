import { atr, classifyRegime, type Candle, type MarketRegime } from "./market.ts";
import { buildMarketFeatures } from "./feature-engine.ts";

export const DAILY_INTERVAL_MS = 86_400_000;

export type DailyBias = "BULLISH" | "BEARISH" | "NEUTRAL";
export type DailyPattern = "BULLISH_BREAKOUT" | "BEARISH_BREAKDOWN" | "BULLISH_REJECTION" | "BEARISH_REJECTION" | "TREND_CONTINUATION" | "INDECISION";
export type DailyEntryStatus = "WAITING_TRIGGER" | "WAITING_RETEST" | "IN_ENTRY_ZONE" | "TRIGGERED_AWAIT_CONFIRMATION" | "MISSED_WAIT_REASSESS" | "INVALIDATED";
export type DailyMarketAlignment = "UNAVAILABLE" | "ALIGNED" | "MIXED" | "CONFLICTING";

export type DailyBenchmarkInput = {
  symbol: string;
  candles: Candle[];
};

export type DailyBenchmarkSnapshot = {
  symbol: string;
  bias: DailyBias;
  quality: number;
  returnPercent: number;
  closedAt: number | null;
};

export type DailyMarketContext = {
  alignment: DailyMarketAlignment;
  scoreAdjustment: number;
  relativeStrengthPercent: number | null;
  benchmarks: DailyBenchmarkSnapshot[];
};

export type DailyTradePlan = {
  direction: "LONG" | "SHORT";
  method: "BREAKOUT_TRIGGER" | "RETEST_LEVEL";
  entry: number;
  stop: number;
  target: number;
  riskReward: number;
  status: DailyEntryStatus;
  confirmation: string;
};

export type DailyCandleAnalysis = {
  status: "READY" | "INSUFFICIENT_DATA" | "STALE";
  closedCandle: Candle | null;
  closedAt: number | null;
  bias: DailyBias;
  pattern: DailyPattern;
  regime: MarketRegime;
  quality: number;
  atr: number;
  volumeRatio: number;
  forecast: "UPSIDE_CONTINUATION" | "DOWNSIDE_CONTINUATION" | "BALANCED_WAIT";
  plan: DailyTradePlan | null;
  evidence: string[];
  warnings: string[];
  marketContext: DailyMarketContext;
};

const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));

function unavailable(status: DailyCandleAnalysis["status"], warning: string): DailyCandleAnalysis {
  return {
    status, closedCandle: null, closedAt: null, bias: "NEUTRAL", pattern: "INDECISION", regime: "UNCERTAIN",
    quality: 0, atr: 0, volumeRatio: 0, forecast: "BALANCED_WAIT", plan: null, evidence: [], warnings: [warning],
    marketContext: { alignment: "UNAVAILABLE", scoreAdjustment: 0, relativeStrengthPercent: null, benchmarks: [] },
  };
}

function addMarketContext(
  analysis: DailyCandleAnalysis,
  benchmarkInputs: DailyBenchmarkInput[],
  now: number,
): DailyCandleAnalysis {
  if (analysis.status !== "READY" || !analysis.closedCandle || !benchmarkInputs.length) return analysis;
  const benchmarks = benchmarkInputs.map(({ symbol, candles }) => {
    const benchmark = analyzeClosedDailyCandles(candles, Number.NaN, now);
    const candle = benchmark.closedCandle;
    return {
      symbol,
      bias: benchmark.bias,
      quality: benchmark.quality,
      returnPercent: candle && candle.o > 0 ? (candle.c / candle.o - 1) * 100 : 0,
      closedAt: benchmark.closedAt,
    } satisfies DailyBenchmarkSnapshot;
  }).filter((benchmark) => benchmark.closedAt === analysis.closedAt);
  if (!benchmarks.length) return analysis;

  const weightedDirection = benchmarks.reduce((sum, benchmark) => {
    const weight = benchmark.symbol.toUpperCase() === "BTCUSDT" ? 2 : 1;
    const direction = benchmark.bias === "BULLISH" ? 1 : benchmark.bias === "BEARISH" ? -1 : 0;
    return sum + direction * weight * Math.max(.45, benchmark.quality / 100);
  }, 0);
  const marketBias: DailyBias = weightedDirection >= .75 ? "BULLISH" : weightedDirection <= -.75 ? "BEARISH" : "NEUTRAL";
  const alignment: DailyMarketAlignment = analysis.bias === "NEUTRAL" || marketBias === "NEUTRAL"
    ? "MIXED"
    : analysis.bias === marketBias ? "ALIGNED" : "CONFLICTING";
  const btc = benchmarks.find((benchmark) => benchmark.symbol.toUpperCase() === "BTCUSDT");
  const subjectReturn = (analysis.closedCandle.c / Math.max(analysis.closedCandle.o, Number.EPSILON) - 1) * 100;
  const relativeStrengthPercent = btc ? subjectReturn - btc.returnPercent : null;
  const independentStrength = relativeStrengthPercent !== null && (analysis.bias === "BULLISH" ? relativeStrengthPercent >= 1.5 : analysis.bias === "BEARISH" ? relativeStrengthPercent <= -1.5 : false);
  const scoreAdjustment = alignment === "ALIGNED" ? 6 : alignment === "CONFLICTING" ? independentStrength ? -6 : -14 : 0;
  const quality = Math.round(clamp(analysis.quality + scoreAdjustment, 0, 95));
  const benchmarkEvidence = benchmarks.map((benchmark) => `${benchmark.symbol}: ${benchmark.bias}, день ${benchmark.returnPercent >= 0 ? "+" : ""}${benchmark.returnPercent.toFixed(2)}%, качество ${benchmark.quality}%`);
  const warnings = [...analysis.warnings];
  if (alignment === "CONFLICTING") warnings.push(independentStrength
    ? "Направление расходится с ведущими монетами, но относительная сила частично подтверждает самостоятельное движение"
    : "Направление расходится с BTC/ETH — дневной вход скрыт до дополнительного подтверждения");
  const plan = quality >= 65 && (alignment !== "CONFLICTING" || independentStrength) ? analysis.plan : null;

  return {
    ...analysis,
    quality,
    plan,
    evidence: [...analysis.evidence, ...benchmarkEvidence],
    warnings,
    marketContext: { alignment, scoreAdjustment, relativeStrengthPercent, benchmarks },
  };
}

function entryStatus(plan: Omit<DailyTradePlan, "status">, livePrice: number, currentAtr: number): DailyEntryStatus {
  if (!Number.isFinite(livePrice) || livePrice <= 0) return plan.method === "RETEST_LEVEL" ? "WAITING_RETEST" : "WAITING_TRIGGER";
  if (plan.direction === "LONG" && livePrice <= plan.stop || plan.direction === "SHORT" && livePrice >= plan.stop) return "INVALIDATED";
  const risk = Math.abs(plan.entry - plan.stop);
  const tolerance = Math.max(currentAtr * .15, plan.entry * .0005);
  if (Math.abs(livePrice - plan.entry) <= tolerance) return "IN_ENTRY_ZONE";
  if (plan.method === "RETEST_LEVEL") {
    const movedAway = plan.direction === "LONG" ? livePrice > plan.entry + risk * .5 : livePrice < plan.entry - risk * .5;
    return movedAway ? "MISSED_WAIT_REASSESS" : "WAITING_RETEST";
  }
  const triggered = plan.direction === "LONG" ? livePrice >= plan.entry : livePrice <= plan.entry;
  if (!triggered) return "WAITING_TRIGGER";
  const excessiveDrift = plan.direction === "LONG" ? livePrice > plan.entry + risk * .5 : livePrice < plan.entry - risk * .5;
  return excessiveDrift ? "MISSED_WAIT_REASSESS" : "TRIGGERED_AWAIT_CONFIRMATION";
}

export function applyDailyLivePrice(analysis: DailyCandleAnalysis, livePrice: number): DailyCandleAnalysis {
  if (!analysis.plan) return analysis;
  const plan: Omit<DailyTradePlan, "status"> = {
    direction: analysis.plan.direction,
    method: analysis.plan.method,
    entry: analysis.plan.entry,
    stop: analysis.plan.stop,
    target: analysis.plan.target,
    riskReward: analysis.plan.riskReward,
    confirmation: analysis.plan.confirmation,
  };
  const status = entryStatus(plan, livePrice, analysis.atr);
  return status === analysis.plan.status ? analysis : { ...analysis, plan: { ...analysis.plan, status } };
}

export function analyzeClosedDailyCandles(candles: Candle[], livePrice: number, now = Date.now(), benchmarks: DailyBenchmarkInput[] = []): DailyCandleAnalysis {
  const closed = candles
    .filter((candle) => candle.t + DAILY_INTERVAL_MS <= now)
    .sort((a, b) => a.t - b.t);
  if (closed.length < 60) return unavailable("INSUFFICIENT_DATA", `Нужно минимум 60 закрытых дневных свечей; доступно ${closed.length}`);
  const last = closed.at(-1)!;
  const closedAt = last.t + DAILY_INTERVAL_MS;
  if (now - closedAt > DAILY_INTERVAL_MS * 2) return unavailable("STALE", "Последняя закрытая дневная свеча устарела");

  const features = buildMarketFeatures(closed);
  const index = closed.length - 1;
  const currentAtr = atr(closed).at(-1) ?? 0;
  const fast = features.fastEma[index];
  const slow = features.slowEma[index];
  const slowPrior = features.slowEma[Math.max(0, index - 5)];
  const prior = closed.slice(-21, -1);
  const priorHigh = Math.max(...prior.map((candle) => candle.h));
  const priorLow = Math.min(...prior.map((candle) => candle.l));
  const averageVolume = prior.reduce((sum, candle) => sum + candle.v, 0) / prior.length;
  const volumeRatio = last.v / Math.max(averageVolume, Number.EPSILON);
  const range = Math.max(last.h - last.l, Number.EPSILON);
  const body = Math.abs(last.c - last.o);
  const closeLocation = (last.c - last.l) / range;
  const lowerWick = Math.min(last.o, last.c) - last.l;
  const upperWick = last.h - Math.max(last.o, last.c);
  const bullishBreakout = last.c > priorHigh;
  const bearishBreakdown = last.c < priorLow;
  const bullishRejection = lowerWick / range >= .35 && closeLocation >= .62 && last.c > last.o;
  const bearishRejection = upperWick / range >= .35 && closeLocation <= .38 && last.c < last.o;
  const trendUp = fast > slow && slow > slowPrior;
  const trendDown = fast < slow && slow < slowPrior;

  let bullishScore = 0;
  let bearishScore = 0;
  if (trendUp) bullishScore += 3;
  if (trendDown) bearishScore += 3;
  if (last.c > fast) bullishScore += 1;
  if (last.c < fast) bearishScore += 1;
  if (last.c > last.o && closeLocation >= .62 && body / range >= .35) bullishScore += 2;
  if (last.c < last.o && closeLocation <= .38 && body / range >= .35) bearishScore += 2;
  if (bullishBreakout) bullishScore += 3;
  if (bearishBreakdown) bearishScore += 3;
  if (bullishRejection) bullishScore += 2;
  if (bearishRejection) bearishScore += 2;
  if (volumeRatio >= 1.2 && last.c > last.o) bullishScore += 1;
  if (volumeRatio >= 1.2 && last.c < last.o) bearishScore += 1;

  const dominance = bullishScore - bearishScore;
  const bias: DailyBias = dominance >= 3 ? "BULLISH" : dominance <= -3 ? "BEARISH" : "NEUTRAL";
  const regime = classifyRegime(closed);
  const regimeAligned = bias === "BULLISH" && trendUp || bias === "BEARISH" && trendDown;
  const quality = bias === "NEUTRAL" ? Math.round(clamp(35 + Math.abs(dominance) * 5, 0, 59)) : Math.round(clamp(
    43 + Math.abs(dominance) * 6 + (regimeAligned ? 8 : 0) + Math.min(6, Math.max(0, volumeRatio - 1) * 6),
    0, 92,
  ));
  const pattern: DailyPattern = bullishBreakout ? "BULLISH_BREAKOUT"
    : bearishBreakdown ? "BEARISH_BREAKDOWN"
      : bullishRejection ? "BULLISH_REJECTION"
        : bearishRejection ? "BEARISH_REJECTION"
          : bias === "NEUTRAL" ? "INDECISION" : "TREND_CONTINUATION";
  const evidence = [
    `EMA20 ${fast.toFixed(4)} / EMA50 ${slow.toFixed(4)}`,
    `Закрытие в ${(closeLocation * 100).toFixed(0)}% дневного диапазона`,
    `Объём ${volumeRatio.toFixed(2)}× среднего за 20 дней`,
    bullishBreakout ? "Закрытие выше максимума предыдущих 20 дней" : bearishBreakdown ? "Закрытие ниже минимума предыдущих 20 дней" : "20-дневный экстремум не пробит закрытием",
  ];
  const warnings = ["Дневной сценарий требует подтверждения на младшем таймфрейме и не является гарантией движения"];

  let plan: DailyTradePlan | null = null;
  if (bias !== "NEUTRAL" && quality >= 65 && currentAtr > 0) {
    const direction = bias === "BULLISH" ? "LONG" : "SHORT";
    const method = bullishBreakout || bearishBreakdown ? "RETEST_LEVEL" : "BREAKOUT_TRIGGER";
    const entry = direction === "LONG"
      ? method === "RETEST_LEVEL" ? priorHigh : last.h + currentAtr * .05
      : method === "RETEST_LEVEL" ? priorLow : last.l - currentAtr * .05;
    const stop = direction === "LONG" ? Math.min(last.l, entry - currentAtr * 1.2) : Math.max(last.h, entry + currentAtr * 1.2);
    const risk = direction === "LONG" ? entry - stop : stop - entry;
    if (risk > 0 && risk / entry <= .05) {
      const target = direction === "LONG" ? entry + risk * 2 : entry - risk * 2;
      const base = {
        direction, method, entry, stop, target, riskReward: 2,
        confirmation: direction === "LONG"
          ? "Вход только после закрытия младшей свечи выше уровня входа без пробоя стопа"
          : "Вход только после закрытия младшей свечи ниже уровня входа без пробоя стопа",
      } as const;
      plan = { ...base, status: entryStatus(base, livePrice, currentAtr) };
    } else warnings.push("Дневной стоп превышает допустимые 5% — точка входа скрыта");
  } else warnings.push("Качество или направленность недостаточны — точка входа не формируется");

  return addMarketContext({
    status: "READY", closedCandle: last, closedAt, bias, pattern, regime, quality, atr: currentAtr, volumeRatio,
    forecast: bias === "BULLISH" ? "UPSIDE_CONTINUATION" : bias === "BEARISH" ? "DOWNSIDE_CONTINUATION" : "BALANCED_WAIT",
    plan, evidence, warnings,
    marketContext: { alignment: "UNAVAILABLE", scoreAdjustment: 0, relativeStrengthPercent: null, benchmarks: [] },
  }, benchmarks, now);
}
