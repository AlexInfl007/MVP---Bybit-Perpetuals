import { NextRequest, NextResponse } from "next/server";
import { fetchHistoricalCandles, type HistoryPurpose } from "@/lib/historical-data";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";
import { safeMessage } from "@/lib/bybit-client";

export const maxDuration = 30;

const HISTORY_PURPOSES = new Set<HistoryPurpose>(["visible", "live-local", "live-medium", "live-macro", "backtest"]);

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(requestKey(request, "history"), 40, 60_000);
  if (!rate.allowed)
    return NextResponse.json({ error: "Too many history requests" }, { status: 429 });
  const symbol = (request.nextUrl.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
  const interval = request.nextUrl.searchParams.get("interval") || "15";
  const purposeValue = request.nextUrl.searchParams.get("purpose") || "visible";
  const purpose = HISTORY_PURPOSES.has(purposeValue as HistoryPurpose) ? purposeValue as HistoryPurpose : null;
  const count = Number(request.nextUrl.searchParams.get("count") || request.nextUrl.searchParams.get("limit") || 0);
  const end = Number(request.nextUrl.searchParams.get("end") || 0) || undefined;
  if (!isSupportedSymbol(symbol) || !isSupportedInterval(interval) || !purpose || !Number.isFinite(count) || count < 0)
    return NextResponse.json({ error: "Unsupported symbol, interval, purpose or count" }, { status: 400 });
  try {
    const history = await fetchHistoricalCandles({ symbol, interval, purpose, requested: count, end, signal: request.signal });
    return NextResponse.json(history, {
      headers: { "Cache-Control": purpose === "visible" ? "public, s-maxage=15, stale-while-revalidate=30" : "private, no-store" },
    });
  } catch (error) {
    return NextResponse.json({ error: safeMessage(error, "History unavailable") }, { status: 502 });
  }
}
