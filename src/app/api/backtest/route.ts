import { NextRequest, NextResponse } from "next/server";
import { rawToCandles, runAdvancedBacktest } from "@/lib/backtest-engine";
import { fetchBybit, requireCandleList, safeMessage } from "@/lib/bybit-client";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { INTERVAL_MS, isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";
import type { RawCandle } from "@/lib/market";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const limit = consumeRateLimit(requestKey(request, "backtest"), 8, 60_000);
  if (!limit.allowed) return NextResponse.json({ error: "Too many backtest requests" }, { status: 429, headers: { "Retry-After": String(Math.ceil((limit.resetAt - Date.now()) / 1_000)) } });
  const requestId = crypto.randomUUID();
  const symbol = (request.nextUrl.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
  const interval = request.nextUrl.searchParams.get("interval") || "15";
  if (!isSupportedSymbol(symbol) || !isSupportedInterval(interval))
    return NextResponse.json({ error: "Unsupported symbol or interval", requestId }, { status: 400 });
  const startedAt = Date.now();
  const rows = new Map<string, RawCandle>();
  try {
    let end = Math.floor(Date.now() / INTERVAL_MS[interval]) * INTERVAL_MS[interval] - 1;
    for (let index = 0; index < 4; index += 1) {
      const result = await fetchBybit(`kline?category=linear&symbol=${symbol}&interval=${interval}&end=${end}&limit=1000`);
      const batch = requireCandleList(result) as RawCandle[];
      if (!batch.length) break;
      for (const row of batch) rows.set(row[0], row);
      end = Math.min(...batch.map((row) => Number(row[0]))) - 1;
    }
    const candles = rawToCandles([...rows.values()], interval);
    if (candles.length < 500) throw new Error(`Insufficient history: ${candles.length} candles`);
    return NextResponse.json(runAdvancedBacktest(symbol, interval, candles), {
      headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=60", "Server-Timing": `history;dur=${Date.now() - startedAt}`, "X-Request-Id": requestId },
    });
  } catch (error) {
    console.error("[api/backtest] failed", { requestId, symbol, interval, durationMs: Date.now() - startedAt, error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: safeMessage(error, "Backtest unavailable"), requestId }, { status: 502, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } });
  }
}
