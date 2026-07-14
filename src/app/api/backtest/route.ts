import { NextRequest, NextResponse } from "next/server";
import { rawToCandles } from "@/lib/backtest-engine";
import { safeMessage } from "@/lib/bybit-client";
import { fetchHistoricalCandles } from "@/lib/historical-data";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { DATA_WINDOWS, isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";
import { evaluateProfitability } from "@/lib/strategy-validation";
import { getCachedValidation, listCachedValidations, setCachedValidation, validationCacheKey } from "@/lib/validation-cache";
import { runFundedBacktest } from "@/lib/funded-backtest";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const limit = consumeRateLimit(requestKey(request, "backtest"), 8, 60_000);
  if (!limit.allowed) return NextResponse.json({ error: "Too many backtest requests" }, { status: 429, headers: { "Retry-After": String(Math.ceil((limit.resetAt - Date.now()) / 1_000)) } });
  const requestId = crypto.randomUUID();
  const symbol = (request.nextUrl.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
  const interval = request.nextUrl.searchParams.get("interval") || "15";
  const requested = Number(request.nextUrl.searchParams.get("candles") || DATA_WINDOWS.backtestDefault);
  if (!isSupportedSymbol(symbol) || !isSupportedInterval(interval))
    return NextResponse.json({ error: "Unsupported symbol or interval", requestId }, { status: 400 });
  const startedAt = Date.now();
  try {
    const cacheKey = validationCacheKey(symbol, interval, requested);
    const cached = request.nextUrl.searchParams.get("refresh") === "1" ? null : await getCachedValidation(cacheKey);
    if (cached) {
      const peers = (await listCachedValidations()).filter((item) => item !== cached).map((item) => item.result);
      const decision = evaluateProfitability(cached.result, Date.now(), peers);
      await setCachedValidation(cacheKey, { ...cached, decision });
      return NextResponse.json({ ...cached.result, profitability: decision, cache: { status: "hit", calculatedAt: cached.calculatedAt } }, {
        headers: { "Cache-Control": "private, max-age=30", "X-Validation-Cache": "hit" },
      });
    }
    const history = await fetchHistoricalCandles({ symbol, interval, purpose: "backtest", requested, signal: request.signal });
    const candles = rawToCandles(history.candles.map((item) => [
      String(item.t), String(item.o), String(item.h), String(item.l), String(item.c), String(item.v), String(item.turnover || 0),
    ]), interval);
    if (candles.length < 500) throw new Error(`Insufficient history: ${candles.length} candles`);
    const { result, funding, mtf } = await runFundedBacktest(symbol, interval, candles, request.signal);
    const calculatedAt = Date.now();
    const peers = (await listCachedValidations(calculatedAt)).map((item) => item.result);
    const decision = evaluateProfitability(result, calculatedAt, peers);
    await setCachedValidation(cacheKey, { result, decision, calculatedAt });
    return NextResponse.json({ ...result, profitability: decision, cache: { status: "miss", calculatedAt }, history: {
      requested: history.requested, loaded: candles.length, pages: history.pages,
      oldestTimestamp: history.oldestTimestamp, newestTimestamp: history.newestTimestamp,
    }, funding: { loaded: funding.points.length, ratePages: funding.pages, markPricePages: funding.markPricePages, complete: funding.complete, source: funding.source }, mtf }, {
      headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=60", "Server-Timing": `history;dur=${Date.now() - startedAt}`, "X-Request-Id": requestId },
    });
  } catch (error) {
    console.error("[api/backtest] failed", { requestId, symbol, interval, durationMs: Date.now() - startedAt, error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: safeMessage(error, "Backtest unavailable"), requestId }, { status: 502, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } });
  }
}
