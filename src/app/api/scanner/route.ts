import { NextRequest, NextResponse } from "next/server";
import { fetchBybit, requireCandleList, requireList, safeMessage } from "@/lib/bybit-client";
import { classifyRegime, detectCandidate, normalizeCandles, type Candle, type SetupId } from "@/lib/market";
import { fetchHistoricalCandles, type HistoryPurpose } from "@/lib/historical-data";
import { buildMultiTimeframeAnalysis } from "@/lib/multi-timeframe";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { DATA_WINDOWS, SUPPORTED_SYMBOLS, TIMEFRAME_PLANS, isSupportedInterval, type SupportedInterval, type SupportedSymbol } from "@/lib/strategy-config";
import { getCachedValidation, validationCacheKey } from "@/lib/validation-cache";
import { listCachedValidations } from "@/lib/validation-cache";
import { evaluateProfitability } from "@/lib/strategy-validation";

type ScanTask = { symbol: SupportedSymbol; interval: SupportedInterval };
type ScanRow = {
  symbol: string; interval: SupportedInterval; price?: number; regime?: string; lower?: number; upper?: number;
  candidate: null | { setup: SetupId; direction: "LONG" | "SHORT"; accepted: boolean; score: number; riskReward: number; rejectionReasons: string[]; stages: Array<{ stage: string; passed: boolean; reason: string }> };
  validationStatus?: string; validationFailedGates?: string[]; mtfStatus?: "aligned" | "mixed" | "conflict"; mtfReasons?: string[]; liveAllowed: boolean; closedThrough?: number; error: string | null;
};

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(requestKey(request, "scanner"), 12, 60_000);
  if (!rate.allowed) return NextResponse.json({ error: "Too many scanner requests" }, { status: 429 });
  const requested = (request.nextUrl.searchParams.get("intervals") || "5,15,60").split(",").filter(isSupportedInterval);
  const intervals = requested.length ? [...new Set(requested)].slice(0, 3) : ["15" as const];
  const tasks: ScanTask[] = SUPPORTED_SYMBOLS.flatMap((symbol) => intervals.map((interval) => ({ symbol, interval })));
  try {
    const rawRows = await mapConcurrent(tasks, 4, scanMarket);
    const rows = rawRows.map((row) => row.candidate
      ? { ...row, liveAllowed: row.liveAllowed && row.mtfStatus !== "conflict" }
      : { ...row, mtfStatus: "mixed" as const, mtfReasons: row.mtfReasons ?? ["No supported formation on the latest closed candle"] });
    const diagnostics = rows.reduce((counts, row) => {
      counts.scanned += 1;
      if (row.error) counts.dataUnavailable += 1;
      else if (!row.candidate) counts.noFormation += 1;
      else {
        counts.potentialSetups += 1;
        if (!row.candidate.accepted) counts.qualityRejected += 1;
        if (row.candidate.rejectionReasons.some((reason) => reason.startsWith("risk:"))) counts.poorRiskReward += 1;
        if (row.candidate.rejectionReasons.some((reason) => reason.startsWith("volume:"))) counts.weakVolume += 1;
        if (row.candidate.rejectionReasons.some((reason) => reason.startsWith("regime:"))) counts.regimeMismatch += 1;
        const volatilityReason = row.candidate.rejectionReasons.find((reason) => reason.startsWith("volatility:"));
        if (volatilityReason) {
          const atrPercent = Number(volatilityReason.match(/ATR ([\d.]+)%/)?.[1] || 0);
          if (atrPercent > 4) counts.excessiveVolatility += 1;
          else counts.insufficientVolatility += 1;
        }
        if (row.mtfStatus === "conflict") counts.higherTimeframeConflict += 1;
        if (row.validationStatus === "NOT_VALIDATED") counts.strategyNotValidated += 1;
        if (row.validationStatus === "OOS_FAILED" || row.validationStatus === "UNSTABLE") counts.backtestRejected += 1;
        if (!row.liveAllowed) counts.profitabilityFiltered += 1;
        if (row.candidate.accepted && row.mtfStatus !== "conflict") counts.confirmedCandidates += 1;
        if (row.liveAllowed) counts.liveEligible += 1;
      }
      return counts;
    }, { scanned: 0, potentialSetups: 0, noFormation: 0, qualityRejected: 0, confirmedCandidates: 0, dataUnavailable: 0, higherTimeframeConflict: 0, weakVolume: 0, weakOiConfirmation: 0, poorRiskReward: 0, regimeMismatch: 0, excessiveVolatility: 0, insufficientVolatility: 0, strategyNotValidated: 0, backtestRejected: 0, profitabilityFiltered: 0, liveEligible: 0 });
    return NextResponse.json({ generatedAt: Date.now(), intervals, rows, diagnostics }, {
      headers: { "Cache-Control": "private, max-age=15, stale-while-revalidate=30" },
    });
  } catch (error) {
    return NextResponse.json({ error: safeMessage(error, "Scanner unavailable") }, { status: 502 });
  }
}

async function scanMarket({ symbol, interval }: ScanTask): Promise<ScanRow> {
  try {
    const [klineResult, tickerResult, mtf] = await Promise.all([
      fetchBybit(`kline?category=linear&symbol=${symbol}&interval=${interval}&limit=500`, 2),
      fetchBybit(`tickers?category=linear&symbol=${symbol}`, 2),
      loadScannerMultiTimeframe(symbol, interval),
    ]);
    const normalized = normalizeCandles(requireCandleList(klineResult) as Parameters<typeof normalizeCandles>[0], interval, Date.now(), true);
    const ticker = requireList(tickerResult, "ticker")[0];
    if (!ticker || normalized.candles.length < 60) throw new Error("Insufficient scanner data");
    const candidate = detectCandidate(normalized.candles);
    const last = normalized.candles.at(-1)!;
    const range = normalized.candles.slice(-48);
    const cached = getCachedValidation(validationCacheKey(symbol, interval, DATA_WINDOWS.backtestMin));
    const cachedDecision = cached ? evaluateProfitability(cached.result, Date.now(), listCachedValidations().filter((item) => item !== cached).map((item) => item.result)) : null;
    const setupDecision = candidate ? cachedDecision?.setupEligibility[candidate.setup] : null;
    return {
      symbol, interval, price: Number(ticker.lastPrice || last.c), regime: candidate?.regime ?? classifyRegime(normalized.candles),
      lower: Math.min(...range.map((candle) => candle.l)), upper: Math.max(...range.map((candle) => candle.h)),
      candidate: candidate ? { setup: candidate.setup, direction: candidate.direction, accepted: candidate.accepted, score: candidate.score, riskReward: candidate.riskReward, rejectionReasons: candidate.rejectionReasons, stages: candidate.stages } : null,
      validationStatus: setupDecision?.status ?? (candidate ? "NOT_VALIDATED" : cachedDecision?.status ?? "NOT_VALIDATED"),
      validationFailedGates: setupDecision?.gates.filter((gate) => !gate.passed).map((gate) => gate.gate) ?? [],
      mtfStatus: mtf.alignment,
      mtfReasons: mtf.reasons,
      liveAllowed: setupDecision?.liveAllowed === true,
      closedThrough: last.t,
      error: null,
    };
  } catch (error) {
    return { symbol, interval, error: safeMessage(error, "Data unavailable"), candidate: null, liveAllowed: false };
  }
}

async function loadScannerMultiTimeframe(symbol: SupportedSymbol, interval: SupportedInterval) {
  const plan = TIMEFRAME_PLANS[interval];
  const timeframes = [...new Set([...plan.context, plan.setup, plan.confirmation])];
  const datasets = new Map<SupportedInterval, Candle[]>();
  const histories = await Promise.all(timeframes.map(async (timeframe) => {
    const purpose: HistoryPurpose = timeframe === plan.setup
      ? "live-medium"
      : timeframe === plan.confirmation
        ? "live-local"
        : "live-macro";
    return [timeframe, await fetchHistoricalCandles({ symbol, interval: timeframe, purpose })] as const;
  }));
  for (const [timeframe, history] of histories) datasets.set(timeframe, history.candles);
  return buildMultiTimeframeAnalysis(interval, datasets);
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
