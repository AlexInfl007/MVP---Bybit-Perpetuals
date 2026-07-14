import { buildMarketFeatures } from "./feature-engine.ts";
import type { Candle, MarketRegime } from "./market.ts";
import { EXPLANATION_CONFIG, STRATEGY } from "./strategy-config.ts";

export type RegimeTransition = {
  from: MarketRegime;
  to: MarketRegime;
  timestamp: number;
  index: number;
};

export type RegimeAnalysis = {
  current: MarketRegime;
  previous: MarketRegime | null;
  transitionedAt: number;
  durationCandles: number;
  direction: "bullish" | "bearish" | "neutral";
  volatility: "low" | "normal" | "expanding" | "high";
  confidence: number;
  evidence: string[];
  transitions: RegimeTransition[];
};

const clamp = (value: number) => Math.max(0, Math.min(100, value));

export function analyzeMarketRegime(candles: Candle[]): RegimeAnalysis | null {
  if (candles.length < STRATEGY.slowEma + 6) return null;
  const features = buildMarketFeatures(candles);
  const lastIndex = candles.length - 1;
  const current = features.regime[lastIndex];
  let start = lastIndex;
  while (start > 0 && features.regime[start - 1] === current) start -= 1;
  const previous = start > 0 ? features.regime[start - 1] : null;
  const transitions: RegimeTransition[] = [];
  for (let index = Math.max(STRATEGY.slowEma + 5, 1); index < candles.length; index += 1) {
    if (features.regime[index] !== features.regime[index - 1]) transitions.push({
      from: features.regime[index - 1],
      to: features.regime[index],
      timestamp: candles[index].t,
      index,
    });
  }

  const last = candles[lastIndex];
  const emaSeparationPercent = Math.abs(features.fastEma[lastIndex] / features.slowEma[lastIndex] - 1) * 100;
  const slowSlopePercent = Math.abs(features.slowEma[lastIndex] / features.slowEma[lastIndex - 5] - 1) * 100;
  const baselineAtr = features.atr.slice(Math.max(0, lastIndex - 30), lastIndex)
    .reduce((sum, value) => sum + value, 0) / Math.max(1, Math.min(30, lastIndex));
  const atrRatio = features.atr[lastIndex] / (baselineAtr || features.atr[lastIndex] || 1);
  const direction = current === "TREND_UP" ? "bullish" : current === "TREND_DOWN" ? "bearish" : "neutral";
  const volatility = current === "LOW_VOLATILITY"
    ? "low"
    : current === "HIGH_VOLATILITY"
      ? "high"
      : current === "VOLATILITY_EXPANSION" || atrRatio > EXPLANATION_CONFIG.regime.expansionAtrRatio
        ? "expanding"
        : "normal";
  const persistenceScore = Math.min(35, (lastIndex - start + 1) * EXPLANATION_CONFIG.regime.persistenceScorePerCandle);
  const trendEvidence = direction === "neutral" ? 10 : Math.min(30, emaSeparationPercent * 30 + slowSlopePercent * 35);
  const regimeEvidence = current === "UNCERTAIN" ? 5 : current === "RANGE" ? 20 : 25;
  const confidence = clamp(20 + persistenceScore + trendEvidence + regimeEvidence - (current === "UNCERTAIN" ? 25 : 0));
  const evidence = [
    `${current} persisted for ${lastIndex - start + 1} closed candle(s)`,
    `EMA separation ${emaSeparationPercent.toFixed(3)}%; five-candle slow-EMA slope ${slowSlopePercent.toFixed(3)}%`,
    `ATR ${atrRatio.toFixed(2)}x its trailing baseline (${(features.atr[lastIndex] / last.c * 100).toFixed(3)}% of price)`,
    previous ? `Transitioned from ${previous} at ${candles[start].t}` : "No prior classified regime in the available window",
    "Confidence is an evidence-strength index, not a probability or forecast",
  ];
  return {
    current,
    previous,
    transitionedAt: candles[start].t,
    durationCandles: lastIndex - start + 1,
    direction,
    volatility,
    confidence,
    evidence,
    transitions: transitions.slice(-20),
  };
}
