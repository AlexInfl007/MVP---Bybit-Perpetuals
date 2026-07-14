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
  const rate = consumeRateLimit(requestKey(request, "validation"), 6, 60_000);
  if (!rate.allowed) return NextResponse.json({ error: "Too many validation requests" }, { status: 429 });
  const symbol = (request.nextUrl.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
  const interval = request.nextUrl.searchParams.get("interval") || "15";
  const requested = Math.max(DATA_WINDOWS.backtestMin, Number(request.nextUrl.searchParams.get("candles") || DATA_WINDOWS.backtestMin));
  if (!isSupportedSymbol(symbol) || !isSupportedInterval(interval))
    return NextResponse.json({ error: "Unsupported symbol or interval" }, { status: 400 });
  const key = validationCacheKey(symbol, interval, requested);
  try {
    let cached = await getCachedValidation(key);
    if (!cached) {
      const history = await fetchHistoricalCandles({ symbol, interval, purpose: "backtest", requested, signal: request.signal });
      const candles = rawToCandles(history.candles.map((item) => [
        String(item.t), String(item.o), String(item.h), String(item.l), String(item.c), String(item.v), String(item.turnover || 0),
      ]), interval);
      const { result } = await runFundedBacktest(symbol, interval, candles, request.signal);
      const calculatedAt = Date.now();
      const peers = (await listCachedValidations(calculatedAt)).map((item) => item.result);
      cached = await setCachedValidation(key, { result, decision: evaluateProfitability(result, calculatedAt, peers), calculatedAt });
    }
    const { result, calculatedAt } = cached;
    const peers = (await listCachedValidations()).filter((item) => item !== cached).map((item) => item.result);
    const decision = evaluateProfitability(result, Date.now(), peers);
    await setCachedValidation(key, { ...cached, decision });
    return NextResponse.json({
      symbol, interval, strategyVersion: result.methodology.strategyVersion,
      parameterVersion: result.methodology.parameterVersion,
      backtestVersion: result.methodology.backtestVersion,
      calculatedAt, decision,
      evidence: {
        candles: result.candles, from: result.from, to: result.to, train: result.train,
        validation: result.validation, outOfSample: result.outOfSample, assumptions: result.assumptions,
        walkForward: result.walkForward, walkForwardSummary: result.walkForwardSummary,
        robustness: result.robustness, stressTests: result.stressTests, setupStressTests: result.setupStressTests,
        bySetup: result.partitions.outOfSample.bySetup,
        byRegime: result.partitions.outOfSample.byRegime, byDirection: result.partitions.outOfSample.byDirection,
      },
    }, { headers: { "Cache-Control": "private, max-age=30" } });
  } catch (error) {
    return NextResponse.json({ error: safeMessage(error, "Strategy validation unavailable") }, { status: 502 });
  }
}
