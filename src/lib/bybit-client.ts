import type { Market, RawCandle } from "./market.ts";

const API = "https://api.bybit.com/v5/market";

type BybitEnvelope = { retCode?: unknown; retMsg?: unknown; result?: unknown; time?: unknown };
export type BybitResult = Record<string, unknown> & { list?: unknown[] };

type FundingRow = Market["funding"][number];
type OpenInterestRow = Market["oi"][number];
type RatioRow = Market["ratio"][number];
type TradeRow = Market["trades"][number];

const abortReason = (signal: AbortSignal) => signal.reason instanceof Error
  ? signal.reason
  : new DOMException("The operation was aborted", "AbortError");

const wait = (milliseconds: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(abortReason(signal));
  const timer = setTimeout(done, milliseconds);
  function done() {
    signal?.removeEventListener("abort", aborted);
    resolve();
  }
  function aborted() {
    clearTimeout(timer);
    reject(abortReason(signal!));
  }
  signal?.addEventListener("abort", aborted, { once: true });
});

export async function fetchBybit(path: string, attempts = 3, signal?: AbortSignal): Promise<BybitResult> {
  let lastError: Error = new Error("Bybit request failed");
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (signal?.aborted) throw abortReason(signal);
    try {
      const timeout = AbortSignal.timeout(8_000);
      const response = await fetch(`${API}/${path}`, {
        cache: "no-store",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = Number(response.headers.get("retry-after"));
        if (attempt + 1 < attempts) {
          const backoff = Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1_000
            : Math.min(300 * 2 ** attempt + Math.random() * 250, 3_000);
          await wait(backoff, signal);
          continue;
        }
      }
      if (!response.ok) throw new Error(`Bybit HTTP ${response.status}`);
      const payload = await response.json() as BybitEnvelope;
      if (payload.retCode !== 0) throw new Error(typeof payload.retMsg === "string" ? payload.retMsg : "Bybit API error");
      if (!payload.result || typeof payload.result !== "object" || Array.isArray(payload.result))
        throw new Error("Bybit result schema mismatch");
      return payload.result as BybitResult;
    } catch (error) {
      if (signal?.aborted) throw abortReason(signal);
      lastError = error instanceof Error ? error : new Error("Bybit request failed");
      if (attempt + 1 < attempts) await wait(Math.min(300 * 2 ** attempt + Math.random() * 250, 3_000), signal);
    }
  }
  throw lastError;
}

export function requireList(result: BybitResult, source: string): Record<string, unknown>[] {
  if (!Array.isArray(result.list)) throw new Error(`${source} list schema mismatch`);
  return result.list.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item));
}

const finiteString = (value: unknown, positive = false) =>
  typeof value === "string" && value.length > 0 && Number.isFinite(Number(value)) && (!positive || Number(value) > 0);
const positiveTimestamp = (value: unknown) => finiteString(value, true) && Number.isInteger(Number(value));
const objectRow = (value: unknown, source: string) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${source} row schema mismatch`);
  return value as Record<string, unknown>;
};
const requireSymbol = (value: unknown, expected: string, source: string) => {
  if (value !== expected) throw new Error(`${source} symbol mismatch`);
};

export function requireCandleList(result: BybitResult, expectedSymbol?: string): RawCandle[] {
  if (expectedSymbol) requireSymbol(result.symbol, expectedSymbol, "kline");
  if (!Array.isArray(result.list)) throw new Error("kline list schema mismatch");
  const rows = result.list.map((row) => {
    if (!Array.isArray(row) || row.length < 7 || !positiveTimestamp(row[0]) ||
      !finiteString(row[1], true) || !finiteString(row[2], true) || !finiteString(row[3], true) || !finiteString(row[4], true) ||
      !finiteString(row[5]) || Number(row[5]) < 0 || !finiteString(row[6]) || Number(row[6]) < 0)
      throw new Error("kline row schema mismatch");
    return row.slice(0, 7) as RawCandle;
  });
  if (!rows.length) throw new Error("kline list schema mismatch");
  return rows;
}

export function requireTicker(result: BybitResult, symbol: string): Market["ticker"] {
  const rows = requireList(result, "ticker");
  if (rows.length !== 1) throw new Error("ticker list schema mismatch");
  const row = rows[0];
  requireSymbol(row.symbol, symbol, "ticker");
  for (const key of ["lastPrice", "price24hPcnt", "turnover24h", "fundingRate", "nextFundingTime", "openInterest"] as const)
    if (!finiteString(row[key], key === "lastPrice")) throw new Error("ticker row schema mismatch");
  return row as unknown as Market["ticker"];
}

export function requireOrderbook(result: BybitResult, symbol: string) {
  requireSymbol(result.s, symbol, "orderbook");
  const timestamp = Number(result.ts);
  if (!Number.isInteger(timestamp) || timestamp <= 0) throw new Error("orderbook timestamp schema mismatch");
  const side = (value: unknown, name: string) => {
    if (!Array.isArray(value) || !value.length) throw new Error(`${name} schema mismatch`);
    return value.map((row) => {
      if (!Array.isArray(row) || row.length < 2 || !finiteString(row[0], true) || !finiteString(row[1]) || Number(row[1]) < 0)
        throw new Error(`${name} row schema mismatch`);
      return [row[0], row[1]] as string[];
    });
  };
  return {
    b: side(result.b, "orderbook bids").sort((a, b) => Number(b[0]) - Number(a[0])),
    a: side(result.a, "orderbook asks").sort((a, b) => Number(a[0]) - Number(b[0])),
    ts: timestamp,
  };
}

export function requireOpenInterest(result: BybitResult, symbol: string): OpenInterestRow[] {
  requireSymbol(result.symbol, symbol, "open-interest");
  return requireList(result, "open-interest").map((value) => {
    const row = objectRow(value, "open-interest");
    if (row.symbol !== undefined) requireSymbol(row.symbol, symbol, "open-interest");
    if (!finiteString(row.openInterest) || Number(row.openInterest) < 0 || !positiveTimestamp(row.timestamp))
      throw new Error("open-interest row schema mismatch");
    return { openInterest: row.openInterest, timestamp: row.timestamp } as OpenInterestRow;
  }).sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
}

export function requireAccountRatio(result: BybitResult, symbol: string): RatioRow[] {
  return requireList(result, "account-ratio").map((value) => {
    const row = objectRow(value, "account-ratio");
    requireSymbol(row.symbol, symbol, "account-ratio");
    if (!finiteString(row.buyRatio) || !finiteString(row.sellRatio) || !positiveTimestamp(row.timestamp))
      throw new Error("account-ratio row schema mismatch");
    return { buyRatio: row.buyRatio, sellRatio: row.sellRatio, timestamp: row.timestamp } as RatioRow;
  }).sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
}

export function requireFunding(result: BybitResult, symbol: string): FundingRow[] {
  return requireList(result, "funding").map((value) => {
    const row = objectRow(value, "funding");
    requireSymbol(row.symbol, symbol, "funding");
    if (!finiteString(row.fundingRate) || !positiveTimestamp(row.fundingRateTimestamp))
      throw new Error("funding row schema mismatch");
    return { fundingRate: row.fundingRate, fundingRateTimestamp: row.fundingRateTimestamp } as FundingRow;
  }).sort((a, b) => Number(b.fundingRateTimestamp) - Number(a.fundingRateTimestamp));
}

export function requireTrades(result: BybitResult, symbol: string): TradeRow[] {
  return requireList(result, "trades").map((value) => {
    const row = objectRow(value, "trades");
    requireSymbol(row.symbol, symbol, "trades");
    if (typeof row.execId !== "string" || !row.execId || !finiteString(row.price, true) || !finiteString(row.size) || Number(row.size) <= 0 ||
      (row.side !== "Buy" && row.side !== "Sell") || !positiveTimestamp(row.time)) throw new Error("trades row schema mismatch");
    return { execId: row.execId, price: row.price, size: row.size, side: row.side, time: row.time } as TradeRow;
  }).sort((a, b) => Number(b.time) - Number(a.time));
}

export function safeMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : fallback;
  return /Bybit HTTP \d{3}|schema mismatch|symbol mismatch|Insufficient history|history gap|incomplete history|unavailable/i.test(message) ? message : fallback;
}
