import { NextRequest, NextResponse } from "next/server";
import { safeMessage } from "@/lib/bybit-client";
import { fetchHistoricalCandles, type HistoryPurpose } from "@/lib/historical-data";
import { buildMultiTimeframeAnalysis } from "@/lib/multi-timeframe";
import type { Candle } from "@/lib/market";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { TIMEFRAME_PLANS, isSupportedInterval, isSupportedSymbol, type SupportedInterval } from "@/lib/strategy-config";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(requestKey(request, "analysis"), 12, 60_000);
  if (!rate.allowed) return NextResponse.json({ error: "Too many analysis requests" }, { status: 429 });
  const symbol = (request.nextUrl.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
  const interval = request.nextUrl.searchParams.get("interval") || "15";
  if (!isSupportedSymbol(symbol) || !isSupportedInterval(interval))
    return NextResponse.json({ error: "Unsupported symbol or interval" }, { status: 400 });
  const plan = TIMEFRAME_PLANS[interval];
  const timeframes = [...new Set([...plan.context, plan.setup, plan.confirmation])];
  try {
    const histories = await Promise.all(timeframes.map(async (timeframe) => {
      const purpose: HistoryPurpose = timeframe === plan.setup ? "live-medium" :
        timeframe === plan.confirmation ? "live-local" : "live-macro";
      return [timeframe, await fetchHistoricalCandles({ symbol, interval: timeframe, purpose, signal: request.signal })] as const;
    }));
    const datasets = new Map<SupportedInterval, Candle[]>();
    for (const [timeframe, history] of histories) datasets.set(timeframe, history.candles);
    return NextResponse.json({ ...buildMultiTimeframeAnalysis(interval, datasets), symbol }, {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" },
    });
  } catch (error) {
    return NextResponse.json({ error: safeMessage(error, "Multi-timeframe analysis unavailable") }, { status: 502 });
  }
}
