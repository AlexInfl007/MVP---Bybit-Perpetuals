import { NextRequest, NextResponse } from "next/server";
import { fetchBybit, requireCandleList, requireTicker, safeMessage } from "@/lib/bybit-client";
import { classifyRegime, detectCandidate, materializeExecutionPlan, normalizeCandles, type Candle, type SetupId } from "@/lib/market";
import { fetchHistoricalCandles, type HistoryPurpose } from "@/lib/historical-data";
import { buildMultiTimeframeAnalysis } from "@/lib/multi-timeframe";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { assessScannerData, finalizeScannerRows, selectScannerValidation, summarizeScannerDiagnostics, type ScannerCandidateRow } from "@/lib/scanner-route";
import { BACKTEST_CONFIG, DATA_WINDOWS, INTERVAL_MS, OPPORTUNITY_SCANNER_CONFIG, STRATEGY, SUPPORTED_SYMBOLS, TIMEFRAME_PLANS, isSupportedInterval, type SupportedInterval, type SupportedSymbol } from "@/lib/strategy-config";
import { listCachedValidations, type CachedValidation } from "@/lib/validation-cache";
import { evaluateLiveProfitabilityFilter } from "@/lib/profitability-filter";

type ScanTask = { symbol: SupportedSymbol; interval: SupportedInterval };
type ScanRow = ScannerCandidateRow & { interval: SupportedInterval; candidate: null | { setup: SetupId; family: string; direction: "LONG" | "SHORT"; accepted: boolean; score: number; riskReward: number; rejectionReasons: string[]; stages: Array<{ stage: string; passed: boolean; reason: string }> } };

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(requestKey(request, "scanner"), 12, 60_000);
  if (!rate.allowed) return NextResponse.json({ error: "Too many scanner requests" }, { status: 429 });
  const requested = (request.nextUrl.searchParams.get("intervals") || OPPORTUNITY_SCANNER_CONFIG.defaultIntervals.join(",")).split(",").filter(isSupportedInterval);
  const intervals = requested.length ? [...new Set(requested)].slice(0, OPPORTUNITY_SCANNER_CONFIG.maximumRequestedIntervals) : ["15" as const];
  const tasks: ScanTask[] = SUPPORTED_SYMBOLS.flatMap((symbol) => intervals.map((interval) => ({ symbol, interval })));
  try {
    const now = Date.now();
    const validations = await listCachedValidations(now);
    const rawRows = await mapConcurrent(tasks, OPPORTUNITY_SCANNER_CONFIG.concurrency, (task) => scanMarket(task, validations, now, request.signal), request.signal);
    const rows = finalizeScannerRows(rawRows);
    const diagnostics = summarizeScannerDiagnostics(rows);
    return NextResponse.json({ generatedAt: Date.now(), scannerVersion: OPPORTUNITY_SCANNER_CONFIG.version, intervals, rows, diagnostics }, {
      headers: { "Cache-Control": "private, max-age=15, stale-while-revalidate=30" },
    });
  } catch (error) {
    return NextResponse.json({ error: safeMessage(error, "Scanner unavailable") }, { status: 502 });
  }
}

async function scanMarket({ symbol, interval }: ScanTask, validations: CachedValidation[], now: number, signal?: AbortSignal): Promise<ScanRow> {
  try {
    const [klineResult, tickerResult, mtf] = await Promise.all([
      fetchBybit(`kline?category=linear&symbol=${symbol}&interval=${interval}&limit=500`, 2, signal),
      fetchBybit(`tickers?category=linear&symbol=${symbol}`, 2, signal),
      loadScannerMultiTimeframe(symbol, interval, signal),
    ]);
    const normalized = normalizeCandles(requireCandleList(klineResult, symbol) as Parameters<typeof normalizeCandles>[0], interval, now, true);
    const ticker = requireTicker(tickerResult, symbol);
    const last = normalized.candles.at(-1);
    const data = assessScannerData({
      candleCount: normalized.candles.length,
      minimumCandles: OPPORTUNITY_SCANNER_CONFIG.minimumClosedCandles,
      duplicates: normalized.duplicates,
      invalid: normalized.invalid,
      gaps: normalized.gaps,
      latestOpenTime: last?.t,
      intervalMs: INTERVAL_MS[interval],
      now,
      maximumAgeIntervals: OPPORTUNITY_SCANNER_CONFIG.maximumClosedCandleAgeIntervals,
    });
    if (data.status !== "LIVE") {
      const range = normalized.candles.slice(-48);
      return {
        symbol,
        interval,
        price: Number(ticker.lastPrice),
        regime: normalized.candles.length >= OPPORTUNITY_SCANNER_CONFIG.minimumClosedCandles ? classifyRegime(normalized.candles) : "UNCERTAIN",
        lower: range.length ? Math.min(...range.map((candle) => candle.l)) : undefined,
        upper: range.length ? Math.max(...range.map((candle) => candle.h)) : undefined,
        candidate: null,
        dataStatus: data.status,
        dataReason: data.reason,
        dataAgeMs: data.ageMs,
        liveAllowed: false,
        closedThrough: data.latestClosedAt ?? undefined,
        error: null,
      };
    }
    const candidate = detectCandidate(normalized.candles);
    const range = normalized.candles.slice(-48);
    const cached = selectScannerValidation(validations, {
      symbol, interval, candles: DATA_WINDOWS.backtestMin,
      strategyVersion: STRATEGY.version,
      parameterVersion: STRATEGY.parameterVersion,
      backtestVersion: BACKTEST_CONFIG.version,
    });
    const cachedDecision = cached?.decision ?? null;
    const setupDecision = candidate ? cachedDecision?.setupEligibility[candidate.setup] : null;
    const livePlan = candidate ? materializeExecutionPlan(candidate, Number(ticker.lastPrice)) : null;
    const regimeStage = candidate?.stages.find((stage) => stage.stage === "regime");
    const riskRewardStage = candidate?.stages.find((stage) => stage.stage === "risk-reward");
    const profitabilityFilter = candidate ? evaluateLiveProfitabilityFilter({
      checkedAt: now,
      data: { current: data.status === "LIVE", reason: data.reason },
      closedCandle: {
        used: Boolean(last && last.t + INTERVAL_MS[interval] <= now),
        reason: last ? `Decision candle closed at ${new Date(last.t + INTERVAL_MS[interval]).toISOString()}` : "No closed decision candle is available",
      },
      regime: { matched: regimeStage?.passed === true, reason: regimeStage?.reason ?? "Strategy regime evidence is unavailable" },
      higherTimeframe: { conflictFree: mtf.allowed, reason: `${mtf.verdict}: ${mtf.reasons.join(" · ")}` },
      executionPlan: livePlan,
      riskReward: { acceptable: riskRewardStage?.passed === true, reason: riskRewardStage?.reason ?? "Risk/reward evidence is unavailable" },
      setupEligibility: setupDecision ?? null,
    }) : null;
    return {
      symbol, interval, price: Number(ticker.lastPrice), regime: candidate?.regime ?? classifyRegime(normalized.candles),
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
      profitabilityFilter: profitabilityFilter ?? undefined,
      profitabilityAllowed: profitabilityFilter?.liveAllowed === true,
      riskStatus: "ACCOUNT_CONTEXT_REQUIRED",
      riskReasons: ["Scanner has no authenticated real account snapshot; use the independent Risk Engine before publication"],
      dataStatus: data.status,
      dataReason: data.reason,
      dataAgeMs: data.ageMs,
      liveAllowed: false,
      closedThrough: data.latestClosedAt ?? undefined,
      error: null,
    };
  } catch (error) {
    console.error("[api/scanner] market failed", { symbol, interval, error: error instanceof Error ? error.message : String(error) });
    const reason = safeMessage(error, "Data unavailable");
    return { symbol, interval, error: reason, dataStatus: "UNAVAILABLE", dataReason: reason, candidate: null, liveAllowed: false };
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
