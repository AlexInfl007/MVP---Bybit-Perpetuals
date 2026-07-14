import { timeframeDirection, type TimeframeDirection } from "./liquidity-analysis.ts";
import type { Candle, TradeDirection } from "./market.ts";
import { INTERVAL_MS, TIMEFRAME_PLANS, type SupportedInterval } from "./strategy-config.ts";

export type HistoricalMtfDatasets = Partial<Record<SupportedInterval, Candle[]>>;
export type HistoricalMtfDecision = {
  allowed: boolean;
  complete: boolean;
  decisionTime: number;
  reasons: string[];
  observations: Array<{ timeframe: SupportedInterval; role: "context" | "confirmation"; closedThrough: number | null; candles: number; direction: TimeframeDirection; conflict: boolean }>;
};

function closedWindowAt(candles: Candle[], timeframe: SupportedInterval, decisionTime: number, maximum = 240) {
  const step = INTERVAL_MS[timeframe];
  let low = 0, high = candles.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (candles[middle].t + step <= decisionTime) low = middle + 1;
    else high = middle;
  }
  return candles.slice(Math.max(0, low - maximum), low);
}

export function requiredHistoricalTimeframes(setupTimeframe: SupportedInterval) {
  const plan = TIMEFRAME_PLANS[setupTimeframe];
  return [...new Set([...plan.context.filter((timeframe) => timeframe !== setupTimeframe), ...(plan.confirmation === setupTimeframe ? [] : [plan.confirmation])])];
}

export function evaluateHistoricalMtf({
  setupTimeframe,
  signalTime,
  direction,
  datasets,
}: {
  setupTimeframe: SupportedInterval;
  signalTime: number;
  direction: TradeDirection;
  datasets: HistoricalMtfDatasets;
}): HistoricalMtfDecision {
  const plan = TIMEFRAME_PLANS[setupTimeframe];
  const decisionTime = signalTime + INTERVAL_MS[setupTimeframe];
  const expected: TimeframeDirection = direction === "LONG" ? "bullish" : "bearish";
  const observations = requiredHistoricalTimeframes(setupTimeframe).map((timeframe) => {
    const window = closedWindowAt(datasets[timeframe] ?? [], timeframe, decisionTime);
    const role = timeframe === plan.confirmation ? "confirmation" as const : "context" as const;
    const observedDirection = timeframeDirection(window);
    return {
      timeframe, role, closedThrough: window.at(-1)?.t ?? null, candles: window.length,
      direction: observedDirection,
      conflict: window.length >= 60 && observedDirection !== "range" && observedDirection !== expected,
    };
  });
  const incomplete = observations.filter((item) => item.candles < 60);
  const conflicts = observations.filter((item) => item.conflict);
  return {
    allowed: incomplete.length === 0 && conflicts.length === 0,
    complete: incomplete.length === 0,
    decisionTime,
    observations,
    reasons: [
      ...incomplete.map((item) => `${item.role} ${item.timeframe}m has ${item.candles}/60 causally closed candles`),
      ...conflicts.map((item) => `${item.role} ${item.timeframe}m is ${item.direction} against ${direction}`),
      ...(!incomplete.length && !conflicts.length ? ["All historical MTF observations were closed and non-conflicting at the signal decision time"] : []),
    ],
  };
}
