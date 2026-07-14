import { NextRequest, NextResponse } from "next/server";
import { getHistoryCacheStatus } from "@/lib/history-cache";
import { DATA_WINDOWS, isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";
import { getCachedValidation, getValidationCacheStats, validationCacheKey } from "@/lib/validation-cache";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const symbol = (request.nextUrl.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
  const interval = request.nextUrl.searchParams.get("interval") || "15";
  if (!isSupportedSymbol(symbol) || !isSupportedInterval(interval))
    return NextResponse.json({ error: "Unsupported symbol or interval" }, { status: 400 });
  const exact = await getCachedValidation(validationCacheKey(symbol, interval, DATA_WINDOWS.backtestMin));
  return NextResponse.json({
    symbol,
    interval,
    history: await getHistoryCacheStatus(symbol, interval),
    validation: {
      ...await getValidationCacheStats(),
      exact: exact ? { calculatedAt: exact.calculatedAt, status: exact.decision.status, liveAllowed: exact.decision.liveAllowed, candles: exact.result.candles } : null,
    },
  }, { headers: { "Cache-Control": "private, max-age=10" } });
}
