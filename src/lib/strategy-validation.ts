import type { AdvancedBacktestResult } from "./backtest-engine.ts";
import { VALIDATION_THRESHOLDS } from "./strategy-config.ts";

export type StrategyValidationStatus =
  | "EXPERIMENTAL"
  | "VALIDATING"
  | "OOS_FAILED"
  | "OOS_PASSED"
  | "WALK_FORWARD_PASSED"
  | "UNSTABLE"
  | "DISABLED";

export type ValidationGate = { gate: string; passed: boolean; reason: string };
export type ProfitabilityDecision = {
  status: StrategyValidationStatus;
  liveAllowed: boolean;
  checkedAt: number;
  gates: ValidationGate[];
  crossMarket: { results: number; symbols: number; timeframes: number; positiveRatio: number };
};

export function evaluateProfitability(result: AdvancedBacktestResult, checkedAt = Date.now(), peerResults: AdvancedBacktestResult[] = []): ProfitabilityDecision {
  const positiveFolds = result.walkForward.filter((fold) => fold.test.expectancyR > 0).length;
  const independent = result.outOfSample;
  const positiveSensitivity = result.robustness.sensitivity.filter((scenario) => scenario.expectancyR > 0).length;
  const sensitivityRatio = result.robustness.sensitivity.length ? positiveSensitivity / result.robustness.sensitivity.length : 0;
  const matrix = [result, ...peerResults.filter((peer) => peer.symbol !== result.symbol || peer.interval !== result.interval)];
  const symbols = new Set(matrix.map((item) => item.symbol)).size;
  const timeframes = new Set(matrix.map((item) => item.interval)).size;
  const positiveMarkets = matrix.filter((item) => item.outOfSample.expectancyR > 0 && item.outOfSample.profitFactor >= VALIDATION_THRESHOLDS.minimumProfitFactor).length;
  const positiveMarketRatio = positiveMarkets / matrix.length;
  const gates: ValidationGate[] = [
    { gate: "validation-sample", passed: result.validation.trades >= VALIDATION_THRESHOLDS.minimumValidationTrades, reason: `${result.validation.trades}/${VALIDATION_THRESHOLDS.minimumValidationTrades} validation trades` },
    { gate: "test-sample", passed: independent.trades >= VALIDATION_THRESHOLDS.minimumTestTrades, reason: `${independent.trades}/${VALIDATION_THRESHOLDS.minimumTestTrades} untouched-test trades` },
    { gate: "oos-expectancy", passed: independent.expectancyR > VALIDATION_THRESHOLDS.minimumExpectancyR, reason: `${independent.expectancyR.toFixed(3)}R untouched-test expectancy` },
    { gate: "confidence-interval", passed: !VALIDATION_THRESHOLDS.requirePositiveConfidenceLowerBound || independent.expectancyCiLow > 0, reason: `95% CI ${independent.expectancyCiLow.toFixed(3)}R to ${independent.expectancyCiHigh.toFixed(3)}R` },
    { gate: "profit-factor", passed: independent.profitFactor >= VALIDATION_THRESHOLDS.minimumProfitFactor, reason: `${independent.profitFactor.toFixed(2)} / ${VALIDATION_THRESHOLDS.minimumProfitFactor.toFixed(2)} minimum` },
    { gate: "drawdown", passed: independent.maxDrawdownR <= VALIDATION_THRESHOLDS.maximumDrawdownR, reason: `${independent.maxDrawdownR.toFixed(2)}R / ${VALIDATION_THRESHOLDS.maximumDrawdownR}R maximum` },
    { gate: "walk-forward", passed: positiveFolds >= VALIDATION_THRESHOLDS.minimumPositiveWalkForwardFolds, reason: `${positiveFolds}/${result.walkForward.length} positive folds` },
    { gate: "period-stability", passed: result.robustness.positivePeriodRatio >= VALIDATION_THRESHOLDS.minimumPositivePeriodRatio, reason: `${(result.robustness.positivePeriodRatio * 100).toFixed(0)}% positive independent periods` },
    { gate: "profit-concentration", passed: result.robustness.topThreeProfitConcentration <= VALIDATION_THRESHOLDS.maximumTopThreeProfitConcentration, reason: `${(result.robustness.topThreeProfitConcentration * 100).toFixed(0)}% of gross wins from top three trades` },
    { gate: "cost-stress", passed: !VALIDATION_THRESHOLDS.requirePositiveStressedCosts || result.robustness.stressedCostExpectancyR > 0, reason: `${result.robustness.stressedCostExpectancyR.toFixed(3)}R expectancy at 1.5× costs` },
    { gate: "sensitivity", passed: sensitivityRatio >= VALIDATION_THRESHOLDS.minimumPositiveSensitivityRatio, reason: `${positiveSensitivity}/${result.robustness.sensitivity.length} execution/target sensitivity scenarios positive` },
    { gate: "cross-symbol-coverage", passed: symbols >= VALIDATION_THRESHOLDS.minimumCrossSymbolResults, reason: `${symbols}/${VALIDATION_THRESHOLDS.minimumCrossSymbolResults} independently tested symbols in the versioned cache` },
    { gate: "cross-timeframe-coverage", passed: timeframes >= VALIDATION_THRESHOLDS.minimumCrossTimeframeResults, reason: `${timeframes}/${VALIDATION_THRESHOLDS.minimumCrossTimeframeResults} independently tested timeframes in the versioned cache` },
    { gate: "cross-market-stability", passed: positiveMarketRatio >= VALIDATION_THRESHOLDS.minimumPositiveCrossMarketRatio, reason: `${positiveMarkets}/${matrix.length} cached markets have positive OOS expectancy and required profit factor` },
  ];
  const sampleReady = gates[0].passed && gates[1].passed;
  const oosCorePassed = gates.slice(2, 6).every((gate) => gate.passed);
  const robustnessPassed = gates.slice(6).every((gate) => gate.passed);
  const status: StrategyValidationStatus = !sampleReady ? "VALIDATING" : !oosCorePassed ? "OOS_FAILED" : !robustnessPassed ? "UNSTABLE" : "WALK_FORWARD_PASSED";
  return { status, liveAllowed: status === "WALK_FORWARD_PASSED", checkedAt, gates, crossMarket: { results: matrix.length, symbols, timeframes, positiveRatio: positiveMarketRatio } };
}
