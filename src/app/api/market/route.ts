import { NextRequest, NextResponse } from "next/server.js";
import { fetchBybit, safeMessage } from "@/lib/bybit-client";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { assembleMarketSnapshot } from "@/lib/market-route";
import { OI_INTERVAL, RATIO_PERIOD, isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";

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
      fetchBybit(`kline?category=linear&symbol=${symbol}&interval=${interval}&limit=500`, 3, request.signal),
      fetchBybit(`orderbook?category=linear&symbol=${symbol}&limit=50`, 3, request.signal),
      fetchBybit(`tickers?category=linear&symbol=${symbol}`, 3, request.signal),
      fetchBybit(`open-interest?category=linear&symbol=${symbol}&intervalTime=${OI_INTERVAL[interval]}&limit=3`, 3, request.signal),
      fetchBybit(`account-ratio?category=linear&symbol=${symbol}&period=${RATIO_PERIOD[interval]}&limit=3`, 3, request.signal),
      fetchBybit(`funding/history?category=linear&symbol=${symbol}&limit=3`, 3, request.signal),
      fetchBybit(`recent-trade?category=linear&symbol=${symbol}&limit=60`, 3, request.signal),
    ]);
    const receivedAt = Date.now();
    const payload = assembleMarketSnapshot(results, symbol, interval, receivedAt);
    if (payload.degraded.length) console.warn("[api/market] partial", { requestId, symbol, interval, degraded: payload.degraded });
    return NextResponse.json({ ...payload, requestId }, { headers: { "Cache-Control": "no-store", "Server-Timing": `bybit;dur=${Date.now() - startedAt}`, "X-Request-Id": requestId, "X-RateLimit-Remaining": String(limit.remaining) } });
  } catch (error) {
    console.error("[api/market] failed", { requestId, symbol, interval, durationMs: Date.now() - startedAt, error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: safeMessage(error, "Market data unavailable"), requestId }, { status: 502, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } });
  }
}
