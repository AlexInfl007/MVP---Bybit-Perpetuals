import {
  requireAccountRatio,
  requireCandleList,
  requireFunding,
  requireOpenInterest,
  requireOrderbook,
  requireTicker,
  requireTrades,
  type BybitResult,
} from "./bybit-client.ts";
import { normalizeCandles, type Market } from "./market.ts";
import { INTERVAL_MS, STRATEGY, isSupportedInterval } from "./strategy-config.ts";

const fulfilled = (result: PromiseSettledResult<BybitResult>) => result.status === "fulfilled" ? result.value : null;
const health = (ok: boolean, updatedAt: number | null, message?: string) => ({
  status: ok ? "live" as const : "degraded" as const,
  updatedAt: ok ? updatedAt : null,
  ...(message ? { message } : {}),
});
const messageOf = (error: unknown) => error instanceof Error ? error.message : "Unavailable";
const fresh = (timestamp: number, receivedAt: number, maximumAge: number) =>
  Number.isFinite(timestamp) && timestamp > 0 && timestamp <= receivedAt + 60_000 && receivedAt - timestamp <= maximumAge;

type OptionalSource<T> = { data: T; ok: boolean; updatedAt: number | null; message?: string };

function optional<T>(parse: () => T, empty: T, timestampOf: (value: T) => number | null, receivedAt: number, maximumAge: number): OptionalSource<T> {
  try {
    const data = parse();
    const updatedAt = timestampOf(data);
    if (updatedAt === null) return { data: empty, ok: false, updatedAt: null, message: "Empty source" };
    if (!fresh(updatedAt, receivedAt, maximumAge)) return { data: empty, ok: false, updatedAt, message: `Stale source timestamp ${updatedAt}` };
    return { data, ok: true, updatedAt };
  } catch (error) {
    return { data: empty, ok: false, updatedAt: null, message: messageOf(error) };
  }
}

export function assembleMarketSnapshot(results: PromiseSettledResult<BybitResult>[], symbol: string, interval: string, receivedAt: number): Market {
  if (!isSupportedInterval(interval)) throw new Error("Unsupported market interval");
  const [klinesResult, bookResult, tickerResult, oiResult, ratioResult, fundingResult, tradesResult] = results.map(fulfilled);
  if (!klinesResult || !tickerResult) throw new Error(`Essential Bybit data unavailable: ${!klinesResult ? "klines" : "ticker"}`);
  const klines = requireCandleList(klinesResult, symbol);
  const ticker = requireTicker(tickerResult, symbol);
  const step = INTERVAL_MS[interval];
  const normalized = normalizeCandles(klines, interval, receivedAt, true);
  const lastClosed = normalized.candles.at(-1);
  if (!lastClosed) throw new Error("Essential Bybit data unavailable: no closed kline");
  if (normalized.invalid > 0 || normalized.gaps > 0) throw new Error(`Essential Bybit data unavailable: ${normalized.invalid} invalid rows, ${normalized.gaps} history gaps`);
  const closedAt = lastClosed.t + step;
  if (!fresh(closedAt, receivedAt, step * 2)) throw new Error("Essential Bybit data unavailable: stale klines");

  const book = optional(
    () => requireOrderbook(bookResult ?? {}, symbol),
    { b: [] as string[][], a: [] as string[][], ts: receivedAt },
    (value) => value.b.length && value.a.length ? value.ts : null,
    receivedAt,
    STRATEGY.staleAfterMs,
  );
  const oi = optional(
    () => requireOpenInterest(oiResult ?? {}, symbol),
    [] as Market["oi"],
    (value) => value[0] ? Number(value[0].timestamp) : null,
    receivedAt,
    Math.max(step * 2, 10 * 60_000),
  );
  const ratio = optional(
    () => requireAccountRatio(ratioResult ?? {}, symbol),
    [] as Market["ratio"],
    (value) => value[0] ? Number(value[0].timestamp) : null,
    receivedAt,
    Math.max(step * 2, 10 * 60_000),
  );
  const funding = optional(
    () => requireFunding(fundingResult ?? {}, symbol),
    [] as Market["funding"],
    (value) => value[0] ? Number(value[0].fundingRateTimestamp) : null,
    receivedAt,
    9 * 60 * 60_000,
  );
  const trades = optional(
    () => requireTrades(tradesResult ?? {}, symbol),
    [] as Market["trades"],
    (value) => value[0] ? Number(value[0].time) : null,
    receivedAt,
    2 * 60_000,
  );
  const sources = [
    ["orderbook", book],
    ["open-interest", oi],
    ["long-short-ratio", ratio],
    ["funding-history", funding],
    ["public-trades", trades],
  ] as const;
  const degraded = sources.filter(([, source]) => !source.ok).map(([name]) => name);
  return {
    source: "Bybit V5 public REST",
    receivedAt,
    symbol,
    interval,
    status: degraded.length ? "degraded" : "live",
    degraded,
    klines,
    orderbook: book.data,
    ticker,
    oi: oi.data,
    ratio: ratio.data,
    funding: funding.data,
    trades: trades.data,
    liquidations: [],
    health: {
      klines: health(true, closedAt),
      ticker: health(true, receivedAt),
      orderbook: health(book.ok, book.updatedAt, book.message),
      openInterest: health(oi.ok, oi.updatedAt, oi.message),
      longShortRatio: health(ratio.ok, ratio.updatedAt, ratio.message),
      funding: health(funding.ok, funding.updatedAt, funding.message),
      trades: health(trades.ok, trades.updatedAt, trades.message),
    },
  };
}
