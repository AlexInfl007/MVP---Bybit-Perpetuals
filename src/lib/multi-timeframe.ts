import { detectCandidate, type Candle } from "./market.ts";
import { detectLiquidityLevels, timeframeDirection, type LiquidityLevel, type TimeframeDirection } from "./liquidity-analysis.ts";
import { TIMEFRAME_PLANS, type SupportedInterval } from "./strategy-config.ts";

export type TimeframeAgreement = "aligned" | "conflict" | "neutral";

export type TimeframeSummary = {
  timeframe: SupportedInterval;
  role: "context" | "setup" | "confirmation";
  direction: TimeframeDirection;
  closedThrough: number;
  candleCount: number;
  levels: LiquidityLevel[];
  agreement: TimeframeAgreement;
  reason: string;
};

export type MultiTimeframeAnalysis = {
  symbol?: string;
  setupTimeframe: SupportedInterval;
  summaries: TimeframeSummary[];
  alignment: "aligned" | "mixed" | "conflict";
  allowed: boolean;
  verdict: string;
  reasons: string[];
};

export function buildMultiTimeframeAnalysis(
  setupTimeframe: SupportedInterval,
  datasets: Map<SupportedInterval, Candle[]>,
): MultiTimeframeAnalysis {
  const plan = TIMEFRAME_PLANS[setupTimeframe];
  const ordered = [...new Set([...plan.context, plan.setup, plan.confirmation])];
  const raw = ordered.map((timeframe): Omit<TimeframeSummary, "agreement" | "reason"> => {
    const candles = datasets.get(timeframe) || [];
    return {
      timeframe,
      role: timeframe === plan.setup ? "setup" : timeframe === plan.confirmation ? "confirmation" : "context",
      direction: timeframeDirection(candles),
      closedThrough: candles.at(-1)?.t || 0,
      candleCount: candles.length,
      levels: detectLiquidityLevels(candles, timeframe, null, 8),
    };
  });
  const setup = raw.find((item) => item.timeframe === plan.setup)!;
  const context = raw.filter((item) => item.role === "context");
  const confirmation = raw.find((item) => item.role === "confirmation");
  const directional = context.map((item) => item.direction).filter((item) => item !== "range");
  const contextDirection: TimeframeDirection = directional.length ? directional[0] : "range";
  const candidate = detectCandidate(datasets.get(plan.setup) || []);
  const setupExpectedDirection = candidate?.direction === "LONG"
    ? "bullish"
    : candidate?.direction === "SHORT"
      ? "bearish"
      : setup.direction !== "range"
        ? setup.direction
        : null;
  const conflict = setupExpectedDirection
    ? directional.some((item) => item !== setupExpectedDirection) || Boolean(confirmation && confirmation.direction !== "range" && confirmation.direction !== setupExpectedDirection)
    : directional.some((item) => item !== contextDirection) || (setup.direction !== "range" && contextDirection !== "range" && setup.direction !== contextDirection);
  const aligned = Boolean(setupExpectedDirection && !conflict);
  const summaries = raw.map((summary): TimeframeSummary => {
    const agreement: TimeframeAgreement = !setupExpectedDirection || summary.direction === "range"
      ? "neutral"
      : summary.direction === setupExpectedDirection
        ? "aligned"
        : "conflict";
    const reason = summary.role === "setup"
      ? candidate
        ? `Setup candle formed on ${summary.timeframe}m and points ${candidate.direction}`
        : summary.direction === "range"
          ? `Setup timeframe ${summary.timeframe}m is ranging and has no closed-candle setup`
          : `Setup timeframe ${summary.timeframe}m trends ${summary.direction} but no closed-candle setup passed`
      : summary.direction === "range"
        ? `${summary.role} timeframe ${summary.timeframe}m is neutral/ranging and does not veto the setup`
        : agreement === "aligned"
          ? `${summary.role} timeframe ${summary.timeframe}m confirms the ${setupExpectedDirection} setup direction`
          : `${summary.role} timeframe ${summary.timeframe}m conflicts with the ${setupExpectedDirection} setup direction`;
    return { ...summary, agreement, reason };
  });
  const allowed = Boolean(candidate?.accepted && aligned);
  const reasons = [
    `Context ${context.map((item) => `${item.timeframe}m ${item.direction}`).join(" + ")}`,
    `Setup ${setup.timeframe}m ${setup.direction}`,
    confirmation ? `Confirmation ${confirmation.timeframe}m ${confirmation.direction}` : "No separate lower confirmation timeframe",
    candidate ? (candidate.accepted ? "Setup quality gates passed" : `Setup rejected: ${candidate.rejectionReasons.join(", ")}`) : "no valid setup in the configured window",
    "Only closed candles are used for final timeframe confirmation",
  ];
  return {
    setupTimeframe, summaries, alignment: conflict ? "conflict" : aligned ? "aligned" : "mixed", allowed,
    verdict: allowed ? "signal allowed by multi-timeframe agreement" : candidate ? "signal rejected by timeframe conflict or quality gates" : "no valid setup",
    reasons,
  };
}
