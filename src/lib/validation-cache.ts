import type { AdvancedBacktestResult } from "./backtest-engine.ts";
import type { ProfitabilityDecision } from "./strategy-validation.ts";
import { STRATEGY, VALIDATION_THRESHOLDS } from "./strategy-config.ts";

export type CachedValidation = {
  result: AdvancedBacktestResult;
  decision: ProfitabilityDecision;
  calculatedAt: number;
};

const cache = new Map<string, CachedValidation>();

export function validationCacheKey(symbol: string, interval: string, candles: number) {
  return [symbol, interval, candles, STRATEGY.version, STRATEGY.parameterVersion].join(":");
}

export function getCachedValidation(key: string, now = Date.now()) {
  const item = cache.get(key);
  return item && now - item.calculatedAt <= VALIDATION_THRESHOLDS.cacheTtlMs ? item : null;
}

export function setCachedValidation(key: string, item: CachedValidation) {
  cache.set(key, item);
  return item;
}
