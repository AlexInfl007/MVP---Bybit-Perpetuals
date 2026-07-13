import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Candle } from "./market.ts";
import { DATA_WINDOWS } from "./strategy-config.ts";

export type HistoryCacheEntry = { symbol: string; interval: string; candles: Candle[]; updatedAt: number };

const memory = new Map<string, HistoryCacheEntry>();
const directory = process.env.HISTORY_CACHE_DIR || path.join(process.cwd(), ".data", "history-cache");
let diskAvailable = true;

const keyOf = (symbol: string, interval: string) => `${symbol}:${interval}`;
const fileOf = (key: string) => path.join(directory, `${createHash("sha256").update(key).digest("hex")}.json`);

export function getHistoryCache(symbol: string, interval: string): HistoryCacheEntry | null {
  const key = keyOf(symbol, interval);
  const cached = memory.get(key);
  if (cached) return cached;
  try {
    const file = fileOf(key);
    if (!existsSync(file)) return null;
    const entry = JSON.parse(readFileSync(file, "utf8")) as HistoryCacheEntry;
    if (entry.symbol !== symbol || entry.interval !== interval || !Array.isArray(entry.candles)) return null;
    memory.set(key, entry);
    return entry;
  } catch {
    diskAvailable = false;
    return null;
  }
}

export function setHistoryCache(symbol: string, interval: string, candles: Candle[], updatedAt = Date.now()) {
  const key = keyOf(symbol, interval);
  const entry: HistoryCacheEntry = { symbol, interval, candles: candles.slice(-DATA_WINDOWS.backtestMax), updatedAt };
  memory.set(key, entry);
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(fileOf(key), JSON.stringify(entry), "utf8");
  } catch {
    diskAvailable = false;
  }
  return entry;
}

export function getHistoryCacheStatus(symbol: string, interval: string) {
  const entry = getHistoryCache(symbol, interval);
  return {
    storage: diskAvailable ? "memory+disk" as const : "memory-only" as const,
    candles: entry?.candles.length ?? 0,
    updatedAt: entry?.updatedAt ?? null,
    oldestTimestamp: entry?.candles[0]?.t ?? null,
    newestTimestamp: entry?.candles.at(-1)?.t ?? null,
  };
}
