import { NextRequest, NextResponse } from "next/server";
import { rawToCandles } from "@/lib/backtest-engine";
import { safeMessage } from "@/lib/bybit-client";
import { fetchHistoricalCandles } from "@/lib/historical-data";
import { DATA_WINDOWS, SUPPORTED_SYMBOLS, isSupportedInterval, isSupportedSymbol, type SupportedInterval } from "@/lib/strategy-config";
import { evaluateProfitability } from "@/lib/strategy-validation";
import { listCachedValidations, setCachedValidation, validationCacheKey } from "@/lib/validation-cache";
import { runFundedBacktest } from "@/lib/funded-backtest";

export const runtime = "nodejs";
export const maxDuration = 60;

const scheduledIntervals: SupportedInterval[] = ["5", "15", "60"];

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const authorized = process.env.NODE_ENV !== "production" || Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
  if (!authorized) return NextResponse.json({ error: "Unauthorized validation recompute" }, { status: 401 });
  const rotation = SUPPORTED_SYMBOLS.flatMap((symbol) => scheduledIntervals.map((interval) => ({ symbol, interval })));
  const scheduled = rotation[Math.floor(Date.now() / 86_400_000) % rotation.length];
  const requestedSymbol = (request.nextUrl.searchParams.get("symbol") || scheduled.symbol).toUpperCase();
  const requestedInterval = request.nextUrl.searchParams.get("interval") || scheduled.interval;
  if (!isSupportedSymbol(requestedSymbol) || !isSupportedInterval(requestedInterval))
    return NextResponse.json({ error: "Unsupported symbol or interval" }, { status: 400 });
  try {
    const history = await fetchHistoricalCandles({ symbol: requestedSymbol, interval: requestedInterval, purpose: "backtest", requested: DATA_WINDOWS.backtestMin, signal: request.signal });
    const candles = rawToCandles(history.candles.map((item) => [
      String(item.t), String(item.o), String(item.h), String(item.l), String(item.c), String(item.v), String(item.turnover || 0),
    ]), requestedInterval);
    const { result } = await runFundedBacktest(requestedSymbol, requestedInterval, candles, request.signal);
    const calculatedAt = Date.now();
    const peers = (await listCachedValidations(calculatedAt)).map((item) => item.result);
    const decision = evaluateProfitability(result, calculatedAt, peers);
    await setCachedValidation(validationCacheKey(requestedSymbol, requestedInterval, DATA_WINDOWS.backtestMin), { result, decision, calculatedAt });
    return NextResponse.json({
      symbol: requestedSymbol, interval: requestedInterval, calculatedAt, candles: candles.length,
      status: decision.status, liveAllowed: decision.liveAllowed, crossMarket: decision.crossMarket,
      outOfSample: { trades: result.outOfSample.trades, expectancyR: result.outOfSample.expectancyR, profitFactor: result.outOfSample.profitFactor, maxDrawdownR: result.outOfSample.maxDrawdownR },
      nextScheduled: rotation[(rotation.indexOf(scheduled) + 1) % rotation.length],
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: safeMessage(error, "Validation recompute failed") }, { status: 502 });
  }
}
