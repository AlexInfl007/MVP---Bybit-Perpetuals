import { calculateMetrics, type AdvancedBacktestResult, type BacktestMetrics } from "./backtest-engine.ts";
import { SETUP_IDS, type SetupId } from "./market.ts";
import { PROFITABILITY_FILTER_CONFIG, VALIDATION_THRESHOLDS } from "./strategy-config.ts";

export type StrategyValidationStatus =
  | "EXPERIMENTAL"
  | "VALIDATING"
  | "OOS_FAILED"
  | "OOS_PASSED"
  | "WALK_FORWARD_PASSED"
  | "UNSTABLE"
  | "DISABLED";

export type ValidationGate = { gate: string; passed: boolean; reason: string };
export type SetupEligibility = {
  status: StrategyValidationStatus;
  liveAllowed: boolean;
  gates: ValidationGate[];
  metrics: { train: BacktestMetrics; validation: BacktestMetrics; outOfSample: BacktestMetrics };
  crossMarket: { results: number; symbols: number; timeframes: number; positiveRatio: number };
  failedReasons: string[];
};
export type ProfitabilityDecision = {
  version: string;
  status: StrategyValidationStatus;
  liveAllowed: boolean;
  checkedAt: number;
  gates: ValidationGate[];
  crossMarket: { results: number; symbols: number; timeframes: number; positiveRatio: number };
  setupEligibility: Record<SetupId, SetupEligibility>;
  failedReasons: string[];
};

export function evaluateProfitability(result: AdvancedBacktestResult, checkedAt = Date.now(), peerResults: AdvancedBacktestResult[] = []): ProfitabilityDecision {
  const positiveFolds = result.walkForward.filter((fold) => fold.test.expectancyR > 0).length;
  const independent = result.outOfSample;
  const positiveSensitivity = result.robustness.sensitivity.filter((scenario) => scenario.expectancyR > 0).length;
  const sensitivityRatio = result.robustness.sensitivity.length ? positiveSensitivity / result.robustness.sensitivity.length : 0;
  const matrix = [result, ...peerResults.filter((peer) =>
    (peer.symbol !== result.symbol || peer.interval !== result.interval) &&
    peer.methodology.strategyVersion === result.methodology.strategyVersion &&
    peer.methodology.parameterVersion === result.methodology.parameterVersion &&
    peer.methodology.backtestVersion === result.methodology.backtestVersion)];
  const symbols = new Set(matrix.map((item) => item.symbol)).size;
  const timeframes = new Set(matrix.map((item) => item.interval)).size;
  const positiveMarkets = matrix.filter((item) => item.outOfSample.expectancyR > 0 && item.outOfSample.profitFactor >= VALIDATION_THRESHOLDS.minimumProfitFactor).length;
  const positiveMarketRatio = positiveMarkets / matrix.length;
  const trainToValidationDrop = result.train.expectancyR - result.validation.expectancyR;
  const validationToTestDrop = result.validation.expectancyR - independent.expectancyR;
  const trainToTestDrop = result.train.expectancyR - independent.expectancyR;
  const maximumDegradation = Math.max(0, trainToValidationDrop, validationToTestDrop, trainToTestDrop);
  const requiredStress = result.stressTests?.filter((scenario) => scenario.category !== "baseline") ?? [];
  const gates: ValidationGate[] = [
    { gate: "validation-sample", passed: result.validation.trades >= VALIDATION_THRESHOLDS.minimumValidationTrades, reason: `${result.validation.trades}/${VALIDATION_THRESHOLDS.minimumValidationTrades} validation trades` },
    { gate: "test-sample", passed: independent.trades >= VALIDATION_THRESHOLDS.minimumTestTrades, reason: `${independent.trades}/${VALIDATION_THRESHOLDS.minimumTestTrades} untouched-test trades` },
    { gate: "oos-expectancy", passed: independent.expectancyR > VALIDATION_THRESHOLDS.minimumExpectancyR, reason: `${independent.expectancyR.toFixed(3)}R untouched-test expectancy` },
    { gate: "confidence-interval", passed: !VALIDATION_THRESHOLDS.requirePositiveConfidenceLowerBound || independent.expectancyCiLow > 0, reason: `95% CI ${independent.expectancyCiLow.toFixed(3)}R to ${independent.expectancyCiHigh.toFixed(3)}R` },
    { gate: "profit-factor", passed: independent.profitFactor >= VALIDATION_THRESHOLDS.minimumProfitFactor, reason: `${independent.profitFactor.toFixed(2)} / ${VALIDATION_THRESHOLDS.minimumProfitFactor.toFixed(2)} minimum` },
    { gate: "drawdown", passed: independent.maxDrawdownR <= VALIDATION_THRESHOLDS.maximumDrawdownR, reason: `${independent.maxDrawdownR.toFixed(2)}R / ${VALIDATION_THRESHOLDS.maximumDrawdownR}R maximum` },
    { gate: "train-oos-degradation", passed: maximumDegradation <= VALIDATION_THRESHOLDS.maximumTrainToTestExpectancyDropR, reason: `train ${result.train.expectancyR.toFixed(3)}R → validation ${result.validation.expectancyR.toFixed(3)}R → test ${independent.expectancyR.toFixed(3)}R; maximum drop ${maximumDegradation.toFixed(3)}R / ${VALIDATION_THRESHOLDS.maximumTrainToTestExpectancyDropR.toFixed(3)}R` },
    { gate: "funding-history", passed: !VALIDATION_THRESHOLDS.requireCompleteFundingHistory || (result.assumptions.fundingIncluded && result.assumptions.fundingDataComplete), reason: `${result.assumptions.fundingRates} timestamped funding rates across ${result.assumptions.fundingPages} rate page(s) + ${result.assumptions.fundingMarkPricePages} mark-price page(s); coverage ${result.assumptions.fundingDataComplete ? "complete" : "incomplete"}` },
    { gate: "live-backtest-parity", passed: !VALIDATION_THRESHOLDS.requireHistoricalMultiTimeframeParity || result.assumptions.multiTimeframeIncluded, reason: result.assumptions.multiTimeframeIncluded ? "Historical test reproduced the live multi-timeframe rule" : "Historical test covers setup-timeframe rules only; live MTF publication remains disabled" },
    { gate: "walk-forward", passed: positiveFolds >= VALIDATION_THRESHOLDS.minimumPositiveWalkForwardFolds, reason: `${positiveFolds}/${result.walkForward.length} positive folds` },
    { gate: "period-stability", passed: result.robustness.positivePeriodRatio >= VALIDATION_THRESHOLDS.minimumPositivePeriodRatio, reason: `${(result.robustness.positivePeriodRatio * 100).toFixed(0)}% positive independent periods` },
    { gate: "month-stability", passed: independent.profitableMonths >= VALIDATION_THRESHOLDS.minimumProfitableMonths && independent.profitableMonthRatio >= VALIDATION_THRESHOLDS.minimumProfitableMonthRatio, reason: `${independent.profitableMonths}/${independent.totalMonths} profitable untouched-test months; ${(independent.profitableMonthRatio * 100).toFixed(0)}% / ${(VALIDATION_THRESHOLDS.minimumProfitableMonthRatio * 100).toFixed(0)}% minimum` },
    { gate: "profit-concentration", passed: result.robustness.topThreeProfitConcentration <= VALIDATION_THRESHOLDS.maximumTopThreeProfitConcentration, reason: `${(result.robustness.topThreeProfitConcentration * 100).toFixed(0)}% of gross wins from top three trades` },
    { gate: "cost-stress", passed: !VALIDATION_THRESHOLDS.requirePositiveStressedCosts || result.robustness.stressedCostExpectancyR > 0, reason: `${result.robustness.stressedCostExpectancyR.toFixed(3)}R expectancy at 1.5× costs` },
    { gate: "stress-suite", passed: requiredStress.length >= 8 && requiredStress.every((scenario) => scenario.passed) && !result.robustness.unstable, reason: `${requiredStress.filter((scenario) => scenario.passed).length}/${requiredStress.length} required adverse scenarios passed; unstable=${result.robustness.unstable}` },
    { gate: "sensitivity", passed: sensitivityRatio >= VALIDATION_THRESHOLDS.minimumPositiveSensitivityRatio, reason: `${positiveSensitivity}/${result.robustness.sensitivity.length} execution/target sensitivity scenarios positive` },
    { gate: "cross-symbol-coverage", passed: symbols >= VALIDATION_THRESHOLDS.minimumCrossSymbolResults, reason: `${symbols}/${VALIDATION_THRESHOLDS.minimumCrossSymbolResults} independently tested symbols in the versioned cache` },
    { gate: "cross-timeframe-coverage", passed: timeframes >= VALIDATION_THRESHOLDS.minimumCrossTimeframeResults, reason: `${timeframes}/${VALIDATION_THRESHOLDS.minimumCrossTimeframeResults} independently tested timeframes in the versioned cache` },
    { gate: "cross-market-stability", passed: positiveMarketRatio >= VALIDATION_THRESHOLDS.minimumPositiveCrossMarketRatio, reason: `${positiveMarkets}/${matrix.length} cached markets have positive OOS expectancy and required profit factor` },
  ];
  const sampleReady = gates[0].passed && gates[1].passed;
  const oosCorePassed = gates.slice(2, 6).every((gate) => gate.passed);
  const robustnessPassed = gates.slice(6).every((gate) => gate.passed);
  const aggregateStatus: StrategyValidationStatus = !sampleReady ? "VALIDATING" : !oosCorePassed ? "OOS_FAILED" : !robustnessPassed ? "UNSTABLE" : "WALK_FORWARD_PASSED";
  const setupEligibility = Object.fromEntries(SETUP_IDS.map((setup) => {
    const empty = calculateMetrics([]);
    const train = result.partitions.train.bySetup[setup] ?? empty;
    const validation = result.partitions.validation.bySetup[setup] ?? empty;
    const test = result.partitions.outOfSample.bySetup[setup] ?? empty;
    const setupRobustness = result.setupRobustness[setup];
    const positiveSetupFolds = result.walkForward.filter((fold) => {
      const foldMetrics = calculateMetrics(fold.test.tradeLog.filter((trade) => trade.setup === setup));
      return foldMetrics.trades > 0 && foldMetrics.expectancyR > 0;
    }).length;
    const positiveSetupSensitivity = setupRobustness.sensitivity.filter((scenario) => scenario.trades > 0 && scenario.expectancyR > 0).length;
    const setupSensitivityRatio = setupRobustness.sensitivity.length ? positiveSetupSensitivity / setupRobustness.sensitivity.length : 0;
    const setupMatrix = matrix.filter((market) => (market.partitions.outOfSample.bySetup[setup]?.trades ?? 0) >= VALIDATION_THRESHOLDS.minimumTestTrades);
    const setupSymbols = new Set(setupMatrix.map((market) => market.symbol)).size;
    const setupTimeframes = new Set(setupMatrix.map((market) => market.interval)).size;
    const positiveSetupMarkets = setupMatrix.filter((market) => {
      const metrics = market.partitions.outOfSample.bySetup[setup]!;
      return metrics.expectancyR > VALIDATION_THRESHOLDS.minimumExpectancyR && metrics.profitFactor >= VALIDATION_THRESHOLDS.minimumProfitFactor;
    }).length;
    const positiveSetupMarketRatio = setupMatrix.length ? positiveSetupMarkets / setupMatrix.length : 0;
    const setupDegradation = Math.max(0, train.expectancyR - validation.expectancyR, validation.expectancyR - test.expectancyR, train.expectancyR - test.expectancyR);
    const setupStress = result.setupStressTests?.[setup]?.filter((scenario) => scenario.category !== "baseline") ?? [];
    const setupGates: ValidationGate[] = [
      { gate: "validation-sample", passed: validation.trades >= VALIDATION_THRESHOLDS.minimumValidationTrades, reason: `${validation.trades}/${VALIDATION_THRESHOLDS.minimumValidationTrades} ${setup} validation trades` },
      { gate: "test-sample", passed: test.trades >= VALIDATION_THRESHOLDS.minimumTestTrades, reason: `${test.trades}/${VALIDATION_THRESHOLDS.minimumTestTrades} ${setup} untouched-test trades` },
      { gate: "oos-expectancy", passed: test.expectancyR > VALIDATION_THRESHOLDS.minimumExpectancyR, reason: `${test.expectancyR.toFixed(3)}R ${setup} untouched-test expectancy` },
      { gate: "confidence-interval", passed: !VALIDATION_THRESHOLDS.requirePositiveConfidenceLowerBound || test.expectancyCiLow > 0, reason: `${setup} 95% CI ${test.expectancyCiLow.toFixed(3)}R to ${test.expectancyCiHigh.toFixed(3)}R` },
      { gate: "profit-factor", passed: test.profitFactor >= VALIDATION_THRESHOLDS.minimumProfitFactor, reason: `${test.profitFactor.toFixed(2)} / ${VALIDATION_THRESHOLDS.minimumProfitFactor.toFixed(2)} minimum` },
      { gate: "drawdown", passed: test.maxDrawdownR <= VALIDATION_THRESHOLDS.maximumDrawdownR, reason: `${test.maxDrawdownR.toFixed(2)}R / ${VALIDATION_THRESHOLDS.maximumDrawdownR}R maximum` },
      { gate: "train-oos-degradation", passed: setupDegradation <= VALIDATION_THRESHOLDS.maximumTrainToTestExpectancyDropR, reason: `${setup} train ${train.expectancyR.toFixed(3)}R → validation ${validation.expectancyR.toFixed(3)}R → test ${test.expectancyR.toFixed(3)}R; maximum drop ${setupDegradation.toFixed(3)}R` },
      { gate: "funding-history", passed: !VALIDATION_THRESHOLDS.requireCompleteFundingHistory || (result.assumptions.fundingIncluded && result.assumptions.fundingDataComplete), reason: `${result.assumptions.fundingRates} funding rates; complete=${result.assumptions.fundingDataComplete}` },
      { gate: "live-backtest-parity", passed: !VALIDATION_THRESHOLDS.requireHistoricalMultiTimeframeParity || result.assumptions.multiTimeframeIncluded, reason: result.assumptions.multiTimeframeIncluded ? `${setup} historical test reproduced live MTF rules` : `${setup} historical test is setup-timeframe only; live publication disabled` },
      { gate: "walk-forward", passed: positiveSetupFolds >= VALIDATION_THRESHOLDS.minimumPositiveWalkForwardFolds, reason: `${positiveSetupFolds}/${result.walkForward.length} positive ${setup} folds` },
      { gate: "period-stability", passed: setupRobustness.positivePeriodRatio >= VALIDATION_THRESHOLDS.minimumPositivePeriodRatio, reason: `${(setupRobustness.positivePeriodRatio * 100).toFixed(0)}% positive independent ${setup} periods` },
      { gate: "month-stability", passed: test.profitableMonths >= VALIDATION_THRESHOLDS.minimumProfitableMonths && test.profitableMonthRatio >= VALIDATION_THRESHOLDS.minimumProfitableMonthRatio, reason: `${test.profitableMonths}/${test.totalMonths} profitable untouched-test months for ${setup}` },
      { gate: "profit-concentration", passed: setupRobustness.topThreeProfitConcentration <= VALIDATION_THRESHOLDS.maximumTopThreeProfitConcentration, reason: `${(setupRobustness.topThreeProfitConcentration * 100).toFixed(0)}% of ${setup} gross wins from top three trades` },
      { gate: "cost-stress", passed: !VALIDATION_THRESHOLDS.requirePositiveStressedCosts || setupRobustness.stressedCostExpectancyR > 0, reason: `${setupRobustness.stressedCostExpectancyR.toFixed(3)}R ${setup} expectancy at 1.5× costs` },
      { gate: "stress-suite", passed: setupStress.length >= 8 && setupStress.every((scenario) => scenario.passed) && !setupRobustness.unstable, reason: `${setupStress.filter((scenario) => scenario.passed).length}/${setupStress.length} required ${setup} adverse scenarios passed; unstable=${setupRobustness.unstable}` },
      { gate: "sensitivity", passed: setupSensitivityRatio >= VALIDATION_THRESHOLDS.minimumPositiveSensitivityRatio, reason: `${positiveSetupSensitivity}/${setupRobustness.sensitivity.length} positive ${setup} sensitivity scenarios` },
      { gate: "cross-symbol-coverage", passed: setupSymbols >= VALIDATION_THRESHOLDS.minimumCrossSymbolResults, reason: `${setupSymbols}/${VALIDATION_THRESHOLDS.minimumCrossSymbolResults} independently tested symbols for ${setup}` },
      { gate: "cross-timeframe-coverage", passed: setupTimeframes >= VALIDATION_THRESHOLDS.minimumCrossTimeframeResults, reason: `${setupTimeframes}/${VALIDATION_THRESHOLDS.minimumCrossTimeframeResults} independently tested timeframes for ${setup}` },
      { gate: "cross-market-stability", passed: positiveSetupMarketRatio >= VALIDATION_THRESHOLDS.minimumPositiveCrossMarketRatio, reason: `${positiveSetupMarkets}/${setupMatrix.length} sampled markets positive for ${setup}` },
    ];
    const setupSampleReady = setupGates[0].passed && setupGates[1].passed;
    const setupOosPassed = setupGates.slice(2, 7).every((gate) => gate.passed);
    const setupRobustnessPassed = setupGates.slice(7).every((gate) => gate.passed);
    const setupStatus: StrategyValidationStatus = !setupSampleReady ? "VALIDATING" : !setupOosPassed ? "OOS_FAILED" : !setupRobustnessPassed ? "UNSTABLE" : "WALK_FORWARD_PASSED";
    return [setup, { status: setupStatus, liveAllowed: setupStatus === "WALK_FORWARD_PASSED", gates: setupGates, metrics: { train, validation, outOfSample: test }, crossMarket: { results: setupMatrix.length, symbols: setupSymbols, timeframes: setupTimeframes, positiveRatio: positiveSetupMarketRatio }, failedReasons: setupGates.filter((gate) => !gate.passed).map((gate) => `${gate.gate}: ${gate.reason}`) }];
  })) as Record<SetupId, SetupEligibility>;
  const liveAllowed = SETUP_IDS.some((setup) => setupEligibility[setup].liveAllowed);
  const status = liveAllowed ? "WALK_FORWARD_PASSED" : aggregateStatus;
  return { version: PROFITABILITY_FILTER_CONFIG.version, status, liveAllowed, checkedAt, gates, crossMarket: { results: matrix.length, symbols, timeframes, positiveRatio: positiveMarketRatio }, setupEligibility, failedReasons: gates.filter((gate) => !gate.passed).map((gate) => `${gate.gate}: ${gate.reason}`) };
}
