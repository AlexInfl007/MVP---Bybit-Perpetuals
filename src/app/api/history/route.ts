import { NextRequest, NextResponse } from "next/server";
import { fetchHistoricalCandles } from "@/lib/historical-data";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";
import { safeMessage } from "@/lib/bybit-client";

export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(requestKey(request, "history"), 40, 60_000);
  if (!rate.allowed)
    return NextResponse.json({ error: "Too many history requests" }, { status: 429 });
  const symbol = (request.nextUrl.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
  const interval = request.nextUrl.searchParams.get("interval") || "15";
  const count = Number(request.nextUrl.searchParams.get("count") || 0);
  const end = Number(request.nextUrl.searchParams.get("end") || 0) || undefined;
  if (!isSupportedSymbol(symbol) || !isSupportedInterval(interval))
    return NextResponse.json({ error: "Unsupported symbol or interval" }, { status: 400 });
  try {
    const history = await fetchHistoricalCandles({ symbol, interval, purpose: "visible", requested: count, end });
    return NextResponse.json(history, {
      headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30" },
    });
  } catch (error) {
    return NextResponse.json({ error: safeMessage(error, "History unavailable") }, { status: 502 });
  }
}
