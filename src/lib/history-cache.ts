import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Candle } from "./market.ts";
import { DATA_WINDOWS, INTERVAL_MS, isSupportedInterval } from "./strategy-config.ts";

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
    const entry = validateHistoryCacheEntry(JSON.parse(readFileSync(file, "utf8")), symbol, interval);
    if (!entry) return null;
    memory.set(key, entry);
    return entry;
  } catch {
    diskAvailable = false;
    return null;
  }
}

export function validateHistoryCacheEntry(value: unknown, symbol: string, interval: string): HistoryCacheEntry | null {
  if (!isSupportedInterval(interval) || !value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = value as Partial<HistoryCacheEntry>;
  if (entry.symbol !== symbol || entry.interval !== interval || !Array.isArray(entry.candles) || !Number.isFinite(entry.updatedAt) || Number(entry.updatedAt) <= 0) return null;
  const step = INTERVAL_MS[interval];
  let previous = -1;
  for (const candle of entry.candles) {
    if (!candle || typeof candle !== "object" || !Number.isInteger(candle.t) || candle.t < 0 || candle.t % step !== 0 || candle.t <= previous ||
      ![candle.o, candle.h, candle.l, candle.c].every((number) => Number.isFinite(number) && number > 0) || !Number.isFinite(candle.v) || candle.v < 0 ||
      candle.h < Math.max(candle.o, candle.c) || candle.l > Math.min(candle.o, candle.c) || candle.h < candle.l) return null;
    previous = candle.t;
  }
  return entry as HistoryCacheEntry;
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
