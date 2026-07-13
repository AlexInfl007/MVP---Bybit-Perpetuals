import { NextRequest, NextResponse } from "next/server";
import { fetchBybit, requireCandleList, requireList, safeMessage, type BybitResult } from "@/lib/bybit-client";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { OI_INTERVAL, RATIO_PERIOD, isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";

const fulfilled = (result: PromiseSettledResult<BybitResult>) => result.status === "fulfilled" ? result.value : null;
const health = (ok: boolean, updatedAt: number, message?: string) => ({ status: ok ? "live" : "degraded", updatedAt: ok ? updatedAt : null, ...(message ? { message } : {}) });

export async function GET(request: NextRequest) {
  const limit = consumeRateLimit(requestKey(request, "market"), 90, 60_000);
  if (!limit.allowed)
    return NextResponse.json({ error: "Too many market requests" }, { status: 429, headers: { "Retry-After": String(Math.ceil((limit.resetAt - Date.now()) / 1_000)) } });
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  const symbol = (request.nextUrl.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
  const interval = request.nextUrl.searchParams.get("interval") || "15";
  if (!isSupportedSymbol(symbol) || !isSupportedInterval(interval))
    return NextResponse.json({ error: "Unsupported symbol or interval", requestId }, { status: 400 });
  try {
    const results = await Promise.allSettled([
      fetchBybit(`kline?category=linear&symbol=${symbol}&interval=${interval}&limit=500`),
      fetchBybit(`orderbook?category=linear&symbol=${symbol}&limit=50`),
      fetchBybit(`tickers?category=linear&symbol=${symbol}`),
      fetchBybit(`open-interest?category=linear&symbol=${symbol}&intervalTime=${OI_INTERVAL[interval]}&limit=3`),
      fetchBybit(`account-ratio?category=linear&symbol=${symbol}&period=${RATIO_PERIOD[interval]}&limit=3`),
      fetchBybit(`funding/history?category=linear&symbol=${symbol}&limit=3`),
      fetchBybit(`recent-trade?category=linear&symbol=${symbol}&limit=60`),
    ]);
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
    const receivedAt = Date.now();
    if (degraded.length) console.warn("[api/market] partial", { requestId, symbol, interval, degraded });
    return NextResponse.json({
      source: "Bybit V5 public REST", receivedAt, symbol, interval,
      status: degraded.length ? "degraded" : "live", degraded, klines,
      orderbook: bookValid ? { b: bookResult!.b, a: bookResult!.a, ts: Number(bookResult!.ts || receivedAt) } : { b: [], a: [], ts: receivedAt },
      ticker: tickers[0], oi, ratio, funding, trades,
      liquidations: [],
      health: {
        klines: health(true, receivedAt), ticker: health(true, receivedAt),
        orderbook: health(bookValid, receivedAt, bookValid ? undefined : "Unavailable"),
        openInterest: health(Boolean(oiResult), receivedAt, oiResult ? undefined : "Unavailable"),
        longShortRatio: health(Boolean(ratioResult), receivedAt, ratioResult ? undefined : "Unavailable"),
        funding: health(Boolean(fundingResult), receivedAt, fundingResult ? undefined : "Unavailable"),
        trades: health(Boolean(tradesResult), receivedAt, tradesResult ? undefined : "Unavailable"),
      },
      requestId,
    }, { headers: { "Cache-Control": "no-store", "Server-Timing": `bybit;dur=${Date.now() - startedAt}`, "X-Request-Id": requestId, "X-RateLimit-Remaining": String(limit.remaining) } });
  } catch (error) {
    console.error("[api/market] failed", { requestId, symbol, interval, durationMs: Date.now() - startedAt, error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: safeMessage(error, "Market data unavailable"), requestId }, { status: 502, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } });
  }
}
