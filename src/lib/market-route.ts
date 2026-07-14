import { requireCandleList, requireList, type BybitResult } from "./bybit-client.ts";

const fulfilled = (result: PromiseSettledResult<BybitResult>) => result.status === "fulfilled" ? result.value : null;
const health = (ok: boolean, updatedAt: number, message?: string) => ({ status: ok ? "live" as const : "degraded" as const, updatedAt: ok ? updatedAt : null, ...(message ? { message } : {}) });

export function assembleMarketSnapshot(results: PromiseSettledResult<BybitResult>[], symbol: string, interval: string, receivedAt: number) {
  const [klinesResult, bookResult, tickerResult, oiResult, ratioResult, fundingResult, tradesResult] = results.map(fulfilled);
  if (!klinesResult || !tickerResult) throw new Error(`Essential Bybit data unavailable: ${!klinesResult ? "klines" : "ticker"}`);
  const klines = requireCandleList(klinesResult);
  const tickers = requireList(tickerResult, "ticker");
  if (!tickers[0]) throw new Error("ticker list schema mismatch");
  const bookValid = Boolean(bookResult && Array.isArray(bookResult.b) && Array.isArray(bookResult.a));
  const oi = oiResult ? requireList(oiResult, "open-interest") : [];
  const ratio = ratioResult ? requireList(ratioResult, "account-ratio") : [];
  const funding = fundingResult ? requireList(fundingResult, "funding") : [];
  const trades = tradesResult ? requireList(tradesResult, "trades") : [];
  const degraded = [!bookValid && "orderbook", !oiResult && "open-interest", !ratioResult && "long-short-ratio", !fundingResult && "funding-history", !tradesResult && "public-trades"].filter((value): value is string => Boolean(value));
  return {
    source: "Bybit V5 public REST",
    receivedAt,
    symbol,
    interval,
    status: degraded.length ? "degraded" as const : "live" as const,
    degraded,
    klines,
    orderbook: bookValid ? { b: bookResult!.b, a: bookResult!.a, ts: Number(bookResult!.ts || receivedAt) } : { b: [], a: [], ts: receivedAt },
    ticker: tickers[0],
    oi,
    ratio,
    funding,
    trades,
    liquidations: [],
    health: {
      klines: health(true, receivedAt),
      ticker: health(true, receivedAt),
      orderbook: health(bookValid, receivedAt, bookValid ? undefined : "Unavailable"),
      openInterest: health(Boolean(oiResult), receivedAt, oiResult ? undefined : "Unavailable"),
      longShortRatio: health(Boolean(ratioResult), receivedAt, ratioResult ? undefined : "Unavailable"),
      funding: health(Boolean(fundingResult), receivedAt, fundingResult ? undefined : "Unavailable"),
      trades: health(Boolean(tradesResult), receivedAt, tradesResult ? undefined : "Unavailable"),
    },
  };
}
