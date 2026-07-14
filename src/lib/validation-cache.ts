import type { AdvancedBacktestResult } from "./backtest-engine.ts";
import type { ProfitabilityDecision } from "./strategy-validation.ts";
import { BACKTEST_CONFIG, STRATEGY, VALIDATION_THRESHOLDS } from "./strategy-config.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export type CachedValidation = {
  result: AdvancedBacktestResult;
  decision: ProfitabilityDecision;
  calculatedAt: number;
};

const cache = new Map<string, CachedValidation>();
const cacheDirectory = process.env.VALIDATION_CACHE_DIR || path.join(process.cwd(), ".data", "validation-cache");
let hydrated = false;
let diskAvailable = true;

function filePath(key: string) {
  return path.join(cacheDirectory, `${createHash("sha256").update(key).digest("hex")}.json`);
}

function hydrateDiskCache() {
  if (hydrated) return;
  hydrated = true;
  try {
    if (!existsSync(cacheDirectory)) return;
    for (const name of readdirSync(cacheDirectory).filter((item) => item.endsWith(".json"))) {
      try {
        const payload = JSON.parse(readFileSync(path.join(cacheDirectory, name), "utf8")) as { key?: string; item?: CachedValidation };
        if (payload.key && payload.item) cache.set(payload.key, payload.item);
      } catch { /* ignore an incomplete cache file and recompute it */ }
    }
  } catch {
    diskAvailable = false;
  }
}

export function validationCacheKey(symbol: string, interval: string, candles: number) {
  return [symbol, interval, candles, STRATEGY.version, STRATEGY.parameterVersion, BACKTEST_CONFIG.version].join(":");
}

export function getCachedValidation(key: string, now = Date.now()) {
  hydrateDiskCache();
  const item = cache.get(key);
  return item && now - item.calculatedAt <= VALIDATION_THRESHOLDS.cacheTtlMs ? item : null;
}

export function setCachedValidation(key: string, item: CachedValidation) {
  hydrateDiskCache();
  cache.set(key, item);
  try {
    mkdirSync(cacheDirectory, { recursive: true });
    writeFileSync(filePath(key), JSON.stringify({ key, item }), "utf8");
  } catch {
    diskAvailable = false;
  }
  return item;
}

export function listCachedValidations(now = Date.now()) {
  hydrateDiskCache();
  return [...cache.values()].filter((item) => now - item.calculatedAt <= VALIDATION_THRESHOLDS.cacheTtlMs);
}

export function getValidationCacheStats(now = Date.now()) {
  const entries = listCachedValidations(now);
  return {
    storage: diskAvailable ? "memory+disk" as const : "memory-only" as const,
    entries: entries.length,
    oldestCalculatedAt: entries.length ? Math.min(...entries.map((item) => item.calculatedAt)) : null,
    newestCalculatedAt: entries.length ? Math.max(...entries.map((item) => item.calculatedAt)) : null,
    ttlMs: VALIDATION_THRESHOLDS.cacheTtlMs,
  };
}
