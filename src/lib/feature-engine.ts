import type { Candle, MarketRegime } from "./market.ts";
import { STRATEGY } from "./strategy-config.ts";

export type MarketFeatures = {
  fastEma: number[];
  slowEma: number[];
  atr: number[];
  regime: MarketRegime[];
};

export function calculateEma(values: number[], period: number): number[] {
  if (!values.length) return [];
  const alpha = 2 / (period + 1);
  const output = new Array<number>(values.length);
  let current = values[0];
  for (let index = 0; index < values.length; index += 1) {
    current = index === 0 ? values[index] : values[index] * alpha + current * (1 - alpha);
    output[index] = current;
  }
  return output;
}

export function calculateAtr(candles: Candle[], period: number = STRATEGY.atrPeriod): number[] {
  const ranges = candles.map((candle, index) => index === 0
    ? candle.h - candle.l
    : Math.max(candle.h - candle.l, Math.abs(candle.h - candles[index - 1].c), Math.abs(candle.l - candles[index - 1].c)));
  return calculateEma(ranges, period);
}

export function classifyRegimeAt(candles: Candle[], index: number, features: Pick<MarketFeatures, "fastEma" | "slowEma" | "atr">): MarketRegime {
  if (index < STRATEGY.slowEma + 5) return "UNCERTAIN";
  const current = candles[index];
  const currentAtr = features.atr[index];
  const atrPercent = currentAtr / current.c * 100;
  const recentAtr = features.atr.slice(Math.max(0, index - 20), index);
  const averageAtr = recentAtr.reduce((sum, value) => sum + value, 0) / (recentAtr.length || 1);
  if (atrPercent > 3) return "HIGH_VOLATILITY";
  if (atrPercent < STRATEGY.minAtrPercent) return "LOW_VOLATILITY";
  if (currentAtr > averageAtr * 1.25) return "VOLATILITY_EXPANSION";
  if (features.fastEma[index] > features.slowEma[index] && features.slowEma[index] > features.slowEma[index - 5]) return "TREND_UP";
  if (features.fastEma[index] < features.slowEma[index] && features.slowEma[index] < features.slowEma[index - 5]) return "TREND_DOWN";
  const closes = candles.slice(Math.max(0, index - 29), index + 1).map((candle) => candle.c);
  const band = Math.max(...closes) / Math.min(...closes) - 1;
  return band < atrPercent / 100 * 8 ? "RANGE" : "UNCERTAIN";
}

export function buildMarketFeatures(candles: Candle[]): MarketFeatures {
  const closes = candles.map((candle) => candle.c);
  const fastEma = calculateEma(closes, STRATEGY.fastEma);
  const slowEma = calculateEma(closes, STRATEGY.slowEma);
  const atr = calculateAtr(candles);
  const partial = { fastEma, slowEma, atr };
  const regime = candles.map((_, index) => classifyRegimeAt(candles, index, partial));
  return { ...partial, regime };
}
