import { NextRequest, NextResponse } from "next/server";
import { rawToCandles, runAdvancedBacktest } from "@/lib/backtest-engine";
import type { RawCandle } from "@/lib/market";

const API = "https://api.bybit.com/v5/market/kline";
const symbols = new Set([
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "DOGEUSDT",
  "TONUSDT",
  "ADAUSDT",
]);
const intervals = new Set(["1", "5", "15", "60"]);
const intervalMs: Record<string, number> = {
  "1": 60000,
  "5": 300000,
  "15": 900000,
  "60": 3600000,
};

async function page(
  symbol: string,
  interval: string,
  end: number,
  attempt = 0,
): Promise<RawCandle[]> {
  try {
    const response = await fetch(
      `${API}?category=linear&symbol=${symbol}&interval=${interval}&end=${end}&limit=1000`,
      { next: { revalidate: 300 }, signal: AbortSignal.timeout(10000) },
    );
    if (!response.ok) throw new Error(`Bybit HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.retCode !== 0 || !Array.isArray(payload.result?.list))
      throw new Error(payload.retMsg || "Invalid Bybit history response");
    return payload.result.list as RawCandle[];
  } catch (error) {
    if (attempt >= 2) throw error;
    await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt));
    return page(symbol, interval, end, attempt + 1);
  }
}

export async function GET(request: NextRequest) {
  const symbol = request.nextUrl.searchParams.get("symbol") || "BTCUSDT",
    interval = request.nextUrl.searchParams.get("interval") || "15";
  if (!symbols.has(symbol) || !intervals.has(interval))
    return NextResponse.json(
      { error: "Unsupported backtest market" },
      { status: 400 },
    );
  const startedAt = Date.now(),
    rows = new Map<string, RawCandle>();
  try {
    let end =
      Math.floor(Date.now() / intervalMs[interval]) * intervalMs[interval] - 1;
    for (let index = 0; index < 3; index += 1) {
      const batch = await page(symbol, interval, end);
      if (!batch.length) break;
      for (const row of batch) rows.set(row[0], row);
      end = Math.min(...batch.map((row) => +row[0])) - 1;
    }
    const candles = rawToCandles([...rows.values()]);
    if (candles.length < 500)
      throw new Error(`Insufficient history: ${candles.length} candles`);
    const result = runAdvancedBacktest(symbol, interval, candles);
    return NextResponse.json(result, {
      headers: {
        "Cache-Control": "private, max-age=300",
        "Server-Timing": `history;dur=${Date.now() - startedAt}`,
      },
    });
  } catch (error) {
    console.error("[api/backtest] failed", {
      symbol,
      interval,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Backtest unavailable",
      },
      { status: 502 },
    );
  }
}
