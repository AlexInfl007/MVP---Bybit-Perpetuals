import { NextResponse } from "next/server";
import { BACKTEST_CONFIG, STRATEGY, VALIDATION_THRESHOLDS } from "@/lib/strategy-config";
import { evaluateProfitability } from "@/lib/strategy-validation";
import { getValidationCacheStats, listCachedValidations } from "@/lib/validation-cache";

export async function GET() {
  const cached = (await listCachedValidations()).filter((item) =>
    item.result.methodology.strategyVersion === STRATEGY.version &&
    item.result.methodology.parameterVersion === STRATEGY.parameterVersion &&
    item.result.methodology.backtestVersion === BACKTEST_CONFIG.version);
  const rows = cached.map((item) => {
    const peers = cached.filter((peer) => peer !== item).map((peer) => peer.result);
    const decision = evaluateProfitability(item.result, Date.now(), peers);
    return {
      symbol: item.result.symbol,
      interval: item.result.interval,
      strategyVersion: item.result.methodology.strategyVersion,
      parameterVersion: item.result.methodology.parameterVersion,
      backtestVersion: item.result.methodology.backtestVersion,
      calculatedAt: item.calculatedAt,
      status: decision.status,
      liveAllowed: decision.liveAllowed,
      candles: item.result.candles,
      outOfSample: {
        trades: item.result.outOfSample.trades,
        expectancyR: item.result.outOfSample.expectancyR,
        profitFactor: item.result.outOfSample.profitFactor,
        maxDrawdownR: item.result.outOfSample.maxDrawdownR,
        expectancyCiLow: item.result.outOfSample.expectancyCiLow,
        expectancyCiHigh: item.result.outOfSample.expectancyCiHigh,
      },
      failedGates: decision.gates.filter((gate) => !gate.passed),
      setupEligibility: Object.fromEntries(Object.entries(decision.setupEligibility).map(([setup, eligibility]) => [setup, {
        status: eligibility.status,
        liveAllowed: eligibility.liveAllowed,
        trades: eligibility.metrics.outOfSample.trades,
        expectancyR: eligibility.metrics.outOfSample.expectancyR,
        profitFactor: eligibility.metrics.outOfSample.profitFactor,
        failedGates: eligibility.gates.filter((gate) => !gate.passed).map((gate) => gate.gate),
      }])),
    };
  });
  const symbols = new Set(rows.map((row) => row.symbol)).size;
  const timeframes = new Set(rows.map((row) => row.interval)).size;
  const positive = rows.filter((row) => row.outOfSample.expectancyR > 0 && row.outOfSample.profitFactor >= VALIDATION_THRESHOLDS.minimumProfitFactor).length;
  return NextResponse.json({
    generatedAt: Date.now(),
    coverage: {
      results: rows.length,
      symbols,
      timeframes,
      positive,
      positiveRatio: rows.length ? positive / rows.length : 0,
      requiredSymbols: VALIDATION_THRESHOLDS.minimumCrossSymbolResults,
      requiredTimeframes: VALIDATION_THRESHOLDS.minimumCrossTimeframeResults,
      requiredPositiveRatio: VALIDATION_THRESHOLDS.minimumPositiveCrossMarketRatio,
    },
    cache: await getValidationCacheStats(),
    rows,
  }, { headers: { "Cache-Control": "private, max-age=30" } });
}
