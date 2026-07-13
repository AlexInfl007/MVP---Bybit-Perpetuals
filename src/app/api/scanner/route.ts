import { NextRequest, NextResponse } from "next/server";
import { fetchBybit, requireCandleList, requireList, safeMessage } from "@/lib/bybit-client";
import { classifyRegime, detectCandidate, normalizeCandles } from "@/lib/market";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { DATA_WINDOWS, SUPPORTED_SYMBOLS, isSupportedInterval, type SupportedInterval } from "@/lib/strategy-config";
import { getCachedValidation, validationCacheKey } from "@/lib/validation-cache";

type ScanTask = { symbol: string; interval: SupportedInterval };

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(requestKey(request, "scanner"), 12, 60_000);
  if (!rate.allowed) return NextResponse.json({ error: "Too many scanner requests" }, { status: 429 });
  const requested = (request.nextUrl.searchParams.get("intervals") || "5,15,60").split(",").filter(isSupportedInterval);
  const intervals = requested.length ? [...new Set(requested)].slice(0, 3) : ["15" as const];
  const tasks: ScanTask[] = SUPPORTED_SYMBOLS.flatMap((symbol) => intervals.map((interval) => ({ symbol, interval })));
  try {
    const rows = await mapConcurrent(tasks, 4, scanMarket);
    const diagnostics = rows.reduce((counts, row) => {
      counts.scanned += 1;
      if (row.error) counts.dataUnavailable += 1;
      else if (!row.candidate) counts.noFormation += 1;
      else if (!row.candidate.accepted) counts.qualityRejected += 1;
      else if (!row.liveAllowed) counts.profitabilityFiltered += 1;
      else counts.liveEligible += 1;
      return counts;
    }, { scanned: 0, dataUnavailable: 0, noFormation: 0, qualityRejected: 0, profitabilityFiltered: 0, liveEligible: 0 });
    return NextResponse.json({ generatedAt: Date.now(), intervals, rows, diagnostics }, {
      headers: { "Cache-Control": "private, max-age=15, stale-while-revalidate=30" },
    });
  } catch (error) {
    return NextResponse.json({ error: safeMessage(error, "Scanner unavailable") }, { status: 502 });
  }
}

async function scanMarket({ symbol, interval }: ScanTask) {
  try {
    const [klineResult, tickerResult] = await Promise.all([
      fetchBybit(`kline?category=linear&symbol=${symbol}&interval=${interval}&limit=500`, 2),
      fetchBybit(`tickers?category=linear&symbol=${symbol}`, 2),
    ]);
    const normalized = normalizeCandles(requireCandleList(klineResult) as Parameters<typeof normalizeCandles>[0], interval, Date.now(), true);
    const ticker = requireList(tickerResult, "ticker")[0];
    if (!ticker || normalized.candles.length < 60) throw new Error("Insufficient scanner data");
    const candidate = detectCandidate(normalized.candles);
    const last = normalized.candles.at(-1)!;
    const range = normalized.candles.slice(-48);
    const cached = getCachedValidation(validationCacheKey(symbol, interval, DATA_WINDOWS.backtestMin));
    return {
      symbol, interval, price: Number(ticker.lastPrice || last.c), regime: candidate?.regime ?? classifyRegime(normalized.candles),
      lower: Math.min(...range.map((candle) => candle.l)), upper: Math.max(...range.map((candle) => candle.h)),
      candidate: candidate ? { setup: candidate.setup, direction: candidate.direction, accepted: candidate.accepted, score: candidate.score, rejectionReasons: candidate.rejectionReasons } : null,
      validationStatus: cached?.decision.status ?? "NOT_VALIDATED",
      liveAllowed: cached?.decision.liveAllowed === true,
      closedThrough: last.t,
      error: null,
    };
  } catch (error) {
    return { symbol, interval, error: safeMessage(error, "Data unavailable"), candidate: null, liveAllowed: false };
  }
}

async function mapConcurrent<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const output = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      output[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return output;
}
