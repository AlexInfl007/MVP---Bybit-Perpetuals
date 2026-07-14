import { NextRequest, NextResponse } from "next/server";
import { fetchBybit, requireCandleList, requireTicker, safeMessage } from "@/lib/bybit-client";
import { classifyRegime, detectCandidate, normalizeCandles, type Candle, type SetupId } from "@/lib/market";
import { fetchHistoricalCandles, type HistoryPurpose } from "@/lib/historical-data";
import { buildMultiTimeframeAnalysis } from "@/lib/multi-timeframe";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { finalizeScannerRows, summarizeScannerDiagnostics, type ScannerCandidateRow } from "@/lib/scanner-route";
import { DATA_WINDOWS, SUPPORTED_SYMBOLS, TIMEFRAME_PLANS, isSupportedInterval, type SupportedInterval, type SupportedSymbol } from "@/lib/strategy-config";
import { getCachedValidation, validationCacheKey } from "@/lib/validation-cache";
import { listCachedValidations } from "@/lib/validation-cache";
import { evaluateProfitability } from "@/lib/strategy-validation";

type ScanTask = { symbol: SupportedSymbol; interval: SupportedInterval };
type ScanRow = ScannerCandidateRow & { interval: SupportedInterval; candidate: null | { setup: SetupId; family: string; direction: "LONG" | "SHORT"; accepted: boolean; score: number; riskReward: number; rejectionReasons: string[]; stages: Array<{ stage: string; passed: boolean; reason: string }> } };

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(requestKey(request, "scanner"), 12, 60_000);
  if (!rate.allowed) return NextResponse.json({ error: "Too many scanner requests" }, { status: 429 });
  const requested = (request.nextUrl.searchParams.get("intervals") || "5,15,60").split(",").filter(isSupportedInterval);
  const intervals = requested.length ? [...new Set(requested)].slice(0, 3) : ["15" as const];
  const tasks: ScanTask[] = SUPPORTED_SYMBOLS.flatMap((symbol) => intervals.map((interval) => ({ symbol, interval })));
  try {
    const rawRows = await mapConcurrent(tasks, 4, (task) => scanMarket(task, request.signal), request.signal);
    const rows = finalizeScannerRows(rawRows);
    const diagnostics = summarizeScannerDiagnostics(rows);
    return NextResponse.json({ generatedAt: Date.now(), intervals, rows, diagnostics }, {
      headers: { "Cache-Control": "private, max-age=15, stale-while-revalidate=30" },
    });
  } catch (error) {
    return NextResponse.json({ error: safeMessage(error, "Scanner unavailable") }, { status: 502 });
  }
}

async function scanMarket({ symbol, interval }: ScanTask, signal?: AbortSignal): Promise<ScanRow> {
  try {
    const [klineResult, tickerResult, mtf] = await Promise.all([
      fetchBybit(`kline?category=linear&symbol=${symbol}&interval=${interval}&limit=500`, 2, signal),
      fetchBybit(`tickers?category=linear&symbol=${symbol}`, 2, signal),
      loadScannerMultiTimeframe(symbol, interval, signal),
    ]);
    const normalized = normalizeCandles(requireCandleList(klineResult, symbol) as Parameters<typeof normalizeCandles>[0], interval, Date.now(), true);
    const ticker = requireTicker(tickerResult, symbol);
    if (normalized.candles.length < 60 || normalized.gaps > 0 || normalized.invalid > 0) throw new Error("Insufficient scanner data");
    const candidate = detectCandidate(normalized.candles);
    const last = normalized.candles.at(-1)!;
    const range = normalized.candles.slice(-48);
    const cached = await getCachedValidation(validationCacheKey(symbol, interval, DATA_WINDOWS.backtestMin));
    const cachedDecision = cached ? evaluateProfitability(cached.result, Date.now(), (await listCachedValidations()).filter((item) => item !== cached).map((item) => item.result)) : null;
    const setupDecision = candidate ? cachedDecision?.setupEligibility[candidate.setup] : null;
    return {
      symbol, interval, price: Number(ticker.lastPrice || last.c), regime: candidate?.regime ?? classifyRegime(normalized.candles),
      lower: Math.min(...range.map((candle) => candle.l)), upper: Math.max(...range.map((candle) => candle.h)),
      candidate: candidate ? { setup: candidate.setup, family: candidate.strategy.family, direction: candidate.direction, accepted: candidate.accepted, score: candidate.score, riskReward: candidate.riskReward, rejectionReasons: candidate.rejectionReasons, stages: candidate.stages } : null,
      validationStatus: setupDecision?.status ?? (candidate ? "NOT_VALIDATED" : cachedDecision?.status ?? "NOT_VALIDATED"),
      validationFailedGates: setupDecision?.gates.filter((gate) => !gate.passed).map((gate) => gate.gate) ?? [],
      historical: setupDecision ? {
        trades: setupDecision.metrics.outOfSample.trades,
        expectancyR: setupDecision.metrics.outOfSample.expectancyR,
        profitFactor: setupDecision.metrics.outOfSample.profitFactor,
        maxDrawdownR: setupDecision.metrics.outOfSample.maxDrawdownR,
        expectancyCiLow: setupDecision.metrics.outOfSample.expectancyCiLow,
        expectancyCiHigh: setupDecision.metrics.outOfSample.expectancyCiHigh,
        checkedAt: cachedDecision!.checkedAt,
      } : undefined,
      mtfStatus: mtf.alignment,
      mtfAllowed: mtf.allowed,
      mtfReasons: mtf.reasons,
      profitabilityAllowed: setupDecision?.liveAllowed === true,
      riskStatus: "ACCOUNT_CONTEXT_REQUIRED",
      riskReasons: ["Scanner has no authenticated real account snapshot; use the independent Risk Engine before publication"],
      liveAllowed: false,
      closedThrough: last.t,
      error: null,
    };
  } catch (error) {
    return { symbol, interval, error: safeMessage(error, "Data unavailable"), candidate: null, liveAllowed: false };
  }
}

async function loadScannerMultiTimeframe(symbol: SupportedSymbol, interval: SupportedInterval, signal?: AbortSignal) {
  const plan = TIMEFRAME_PLANS[interval];
  const timeframes = [...new Set([...plan.context, plan.setup, plan.confirmation])];
  const datasets = new Map<SupportedInterval, Candle[]>();
  const histories = await Promise.all(timeframes.map(async (timeframe) => {
    const purpose: HistoryPurpose = timeframe === plan.setup
      ? "live-medium"
      : timeframe === plan.confirmation
        ? "live-local"
        : "live-macro";
    return [timeframe, await fetchHistoricalCandles({ symbol, interval: timeframe, purpose, signal })] as const;
  }));
  for (const [timeframe, history] of histories) datasets.set(timeframe, history.candles);
  return buildMultiTimeframeAnalysis(interval, datasets);
}

async function mapConcurrent<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>, signal?: AbortSignal): Promise<R[]> {
  const output = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      signal?.throwIfAborted();
      const index = cursor++;
      output[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return output;
}
