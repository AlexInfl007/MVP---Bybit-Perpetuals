import { NextRequest, NextResponse } from "next/server.js";
import { safeMessage } from "@/lib/bybit-client";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";
import { fetchLiveMarketSnapshot } from "@/lib/live-market";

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
    const payload = await fetchLiveMarketSnapshot(symbol, interval, request.signal);
    if (payload.degraded.length) console.warn("[api/market] partial", { requestId, symbol, interval, degraded: payload.degraded });
    return NextResponse.json({ ...payload, requestId }, { headers: { "Cache-Control": "no-store", "Server-Timing": `bybit;dur=${Date.now() - startedAt}`, "X-Request-Id": requestId, "X-RateLimit-Remaining": String(limit.remaining) } });
  } catch (error) {
    console.error("[api/market] failed", { requestId, symbol, interval, durationMs: Date.now() - startedAt, error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: safeMessage(error, "Market data unavailable"), requestId }, { status: 502, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } });
  }
}
