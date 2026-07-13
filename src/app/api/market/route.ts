import { NextRequest, NextResponse } from "next/server";

const API = "https://api.bybit.com/v5/market";
const allowedSymbols = new Set([
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "DOGEUSDT",
  "TONUSDT",
  "ADAUSDT",
]);
const allowedIntervals = new Set(["1", "5", "15", "60"]);

async function bybit(
  path: string,
  attempt = 0,
): Promise<{ list?: unknown[]; b?: string[][]; a?: string[][]; ts?: number }> {
  try {
    const response = await fetch(`${API}/${path}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Bybit HTTP ${response.status}`);
    const data = await response.json();
    if (data.retCode !== 0) throw new Error(data.retMsg || "Bybit API error");
    if (!data.result || typeof data.result !== "object")
      throw new Error("Bybit returned an empty result");
    return data.result;
  } catch (error) {
    if (attempt >= 2) throw error;
    await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
    return bybit(path, attempt + 1);
  }
}

export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  const symbol = request.nextUrl.searchParams.get("symbol") || "BTCUSDT";
  const interval = request.nextUrl.searchParams.get("interval") || "15";
  if (!allowedSymbols.has(symbol) || !allowedIntervals.has(interval))
    return NextResponse.json({ error: "Unsupported market" }, { status: 400 });
  try {
    const [klinesResult, orderbookResult, tickersResult, oiResult] =
      await Promise.allSettled([
        bybit(
          `kline?category=linear&symbol=${symbol}&interval=${interval}&limit=160`,
        ),
        bybit(`orderbook?category=linear&symbol=${symbol}&limit=25`),
        bybit(`tickers?category=linear&symbol=${symbol}`),
        bybit(
          `open-interest?category=linear&symbol=${symbol}&intervalTime=5min&limit=2`,
        ),
      ]);
    if (
      klinesResult.status === "rejected" ||
      tickersResult.status === "rejected"
    ) {
      throw new Error(
        `Essential Bybit data failed: ${klinesResult.status === "rejected" ? "klines" : "ticker"}`,
      );
    }
    if (
      !Array.isArray(klinesResult.value.list) ||
      !Array.isArray(tickersResult.value.list) ||
      !tickersResult.value.list[0]
    ) {
      throw new Error("Essential Bybit data failed validation");
    }
    const degraded = [
      orderbookResult.status === "rejected" ? "orderbook" : null,
      oiResult.status === "rejected" ? "open-interest" : null,
    ].filter(Boolean);
    if (degraded.length)
      console.warn("[api/market] partial response", {
        symbol,
        interval,
        degraded,
      });
    return NextResponse.json(
      {
        source: "Bybit public API",
        receivedAt: Date.now(),
        symbol,
        interval,
        klines: klinesResult.value.list ?? [],
        orderbook:
          orderbookResult.status === "fulfilled"
            ? orderbookResult.value
            : { b: [], a: [], ts: Date.now() },
        ticker: tickersResult.value.list?.[0] ?? {},
        oi: oiResult.status === "fulfilled" ? (oiResult.value.list ?? []) : [],
        degraded,
      },
      {
        headers: {
          "Cache-Control": "no-store",
          "Server-Timing": `bybit;dur=${Date.now() - startedAt}`,
        },
      },
    );
  } catch (error) {
    console.error("[api/market] request failed", {
      symbol,
      interval,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Market data unavailable",
      },
      { status: 502 },
    );
  }
}
