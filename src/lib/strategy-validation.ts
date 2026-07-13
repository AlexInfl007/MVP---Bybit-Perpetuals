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
};

export function evaluateProfitability(result: AdvancedBacktestResult, checkedAt = Date.now()): ProfitabilityDecision {
  const positiveFolds = result.walkForward.filter((fold) => fold.test.expectancyR > 0).length;
  const independent = result.outOfSample;
  const positiveSensitivity = result.robustness.sensitivity.filter((scenario) => scenario.expectancyR > 0).length;
  const sensitivityRatio = result.robustness.sensitivity.length ? positiveSensitivity / result.robustness.sensitivity.length : 0;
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
  ];
  const sampleReady = gates[0].passed && gates[1].passed;
  const oosCorePassed = gates.slice(2, 6).every((gate) => gate.passed);
  const robustnessPassed = gates.slice(6).every((gate) => gate.passed);
  const status: StrategyValidationStatus = !sampleReady ? "VALIDATING" : !oosCorePassed ? "OOS_FAILED" : !robustnessPassed ? "UNSTABLE" : "WALK_FORWARD_PASSED";
  return { status, liveAllowed: status === "WALK_FORWARD_PASSED", checkedAt, gates };
}
