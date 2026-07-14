import type { AdvancedBacktestResult } from "./backtest-engine.ts";
import type { ProfitabilityDecision } from "./strategy-validation.ts";
import { BACKTEST_CONFIG, STRATEGY, VALIDATION_THRESHOLDS } from "./strategy-config.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { addDurableSetMember, getDurableJson, getDurableSetMembers, getDurableStoreStatus, setDurableJson } from "./durable-store.ts";

export type CachedValidation = {
  result: AdvancedBacktestResult;
  decision: ProfitabilityDecision;
  calculatedAt: number;
};

const cache = new Map<string, CachedValidation>();
const cacheDirectory = process.env.VALIDATION_CACHE_DIR || path.join(process.cwd(), ".data", "validation-cache");
let hydrated = false;
let diskAvailable = true;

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

export async function getCachedValidation(key: string, now = Date.now()) {
  hydrateDiskCache();
  let item = cache.get(key);
  if (!item) {
    item = await getDurableJson<CachedValidation>(`validation:${key}`) ?? undefined;
    if (item) cache.set(key, item);
  }
  return item && now - item.calculatedAt <= VALIDATION_THRESHOLDS.cacheTtlMs ? item : null;
}

export async function setCachedValidation(key: string, item: CachedValidation) {
  hydrateDiskCache();
  cache.set(key, item);
  try {
    await setDurableJson(`validation:${key}`, item);
    await addDurableSetMember("validation-keys", key);
  } catch {
    diskAvailable = false;
    throw new Error("Durable validation cache is unavailable");
  }
  return item;
}

export async function listCachedValidations(now = Date.now()) {
  hydrateDiskCache();
  const keys = await getDurableSetMembers("validation-keys");
  await Promise.all(keys.map(async (key) => {
    if (cache.has(key)) return;
    const item = await getDurableJson<CachedValidation>(`validation:${key}`);
    if (item) cache.set(key, item);
  }));
  return [...cache.values()].filter((item) => now - item.calculatedAt <= VALIDATION_THRESHOLDS.cacheTtlMs);
}

export async function getValidationCacheStats(now = Date.now()) {
  const entries = await listCachedValidations(now);
  const persistence = getDurableStoreStatus();
  return {
    storage: persistence.backend === "redis" ? "memory+redis" as const : diskAvailable && persistence.configured ? "memory+disk" as const : "memory-only" as const,
    entries: entries.length,
    oldestCalculatedAt: entries.length ? Math.min(...entries.map((item) => item.calculatedAt)) : null,
    newestCalculatedAt: entries.length ? Math.max(...entries.map((item) => item.calculatedAt)) : null,
    ttlMs: VALIDATION_THRESHOLDS.cacheTtlMs,
  };
}
