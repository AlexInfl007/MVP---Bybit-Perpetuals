export type ScannerCandidateStatus = "DATA_UNAVAILABLE" | "NO_SETUP" | "REJECTED" | "CONFIRMED" | "FILTERED" | "ELIGIBLE";
export type ScannerRiskStatus = "ACCOUNT_CONTEXT_REQUIRED" | "BLOCKED" | "APPROVED";
export type ScannerDataStatus = "LIVE" | "STALE" | "INSUFFICIENT" | "UNAVAILABLE";
export type ScannerFormationStatus = "DATA_UNAVAILABLE" | "NO_SETUP" | "REJECTED" | "CONFIRMED";
export type ScannerRejectionCode =
  | "STALE_DATA"
  | "INSUFFICIENT_DATA"
  | "DATA_UNAVAILABLE"
  | "NO_VALID_SETUP"
  | "REGIME_MISMATCH"
  | "HIGHER_TIMEFRAME_CONFLICT"
  | "WEAK_VOLUME_CONFIRMATION"
  | "WEAK_OI_CONFIRMATION"
  | "POOR_RISK_REWARD"
  | "LOW_SAMPLE_SIZE"
  | "NEGATIVE_OOS_EXPECTANCY"
  | "EXCESSIVE_DRAWDOWN"
  | "UNSTABLE_PARAMETERS"
  | "STRATEGY_NOT_VALIDATED"
  | "QUALITY_GATE_FAILED"
  | "RISK_NOT_APPROVED";

export type ScannerRejection = { code: ScannerRejectionCode; reason: string };

export type ScannerDataAssessment = {
  status: ScannerDataStatus;
  reason: string;
  latestClosedAt: number | null;
  ageMs: number | null;
};

export type ScannerValidationReference = {
  calculatedAt: number;
  result: {
    symbol: string;
    interval: string;
    candles: number;
    methodology?: { strategyVersion?: string; parameterVersion?: string; backtestVersion?: string };
  };
  decision?: { setupEligibility?: unknown };
};

export type ScannerHistoricalStats = {
  trades: number;
  expectancyR: number;
  profitFactor: number;
  maxDrawdownR: number;
  expectancyCiLow: number;
  expectancyCiHigh: number;
  checkedAt: number;
};

export type ScannerProfitabilityFilter = {
  version: string;
  status: "ELIGIBLE" | "FILTERED";
  liveAllowed: boolean;
  gates: Array<{ gate: string; label: string; passed: boolean; reason: string; evidence: string[] }>;
  failedReasons: string[];
};

export type ScannerCandidateRow = {
  symbol: string;
  interval: string;
  price?: number;
  regime?: string;
  lower?: number;
  upper?: number;
  candidate: null | {
    setup: string;
    family?: string;
    direction: "LONG" | "SHORT";
    accepted: boolean;
    score: number;
    riskReward: number;
    rejectionReasons: string[];
    stages: Array<{ stage: string; passed: boolean; reason: string }>;
  };
  validationStatus?: string;
  validationFailedGates?: string[];
  historical?: ScannerHistoricalStats;
  mtfStatus?: "aligned" | "mixed" | "conflict";
  mtfAllowed?: boolean;
  mtfReasons?: string[];
  profitabilityFilter?: ScannerProfitabilityFilter;
  profitabilityAllowed?: boolean;
  riskStatus?: ScannerRiskStatus;
  riskReasons?: string[];
  liveAllowed: boolean;
  dataStatus?: ScannerDataStatus;
  dataReason?: string;
  dataAgeMs?: number | null;
  formationStatus?: ScannerFormationStatus;
  status?: ScannerCandidateStatus;
  rejections?: ScannerRejection[];
  rejectionReasons?: string[];
  closedThrough?: number;
  error: string | null;
};

export type ScannerDiagnostics = {
  scanned: number;
  potentialSetups: number;
  noFormation: number;
  qualityRejected: number;
  confirmedCandidates: number;
  dataUnavailable: number;
  staleData: number;
  insufficientData: number;
  higherTimeframeConflict: number;
  weakVolume: number;
  weakOiConfirmation: number;
  poorRiskReward: number;
  regimeMismatch: number;
  excessiveVolatility: number;
  insufficientVolatility: number;
  insufficientSample: number;
  negativeOosExpectancy: number;
  excessiveDrawdown: number;
  unstableParameters: number;
  strategyNotValidated: number;
  backtestRejected: number;
  profitabilityFiltered: number;
  riskFiltered: number;
  liveEligible: number;
};

const unstableGates = ["train-oos-degradation", "walk-forward", "period-stability", "month-stability", "profit-concentration", "cost-stress", "stress-suite", "sensitivity", "cross-symbol-coverage", "cross-timeframe-coverage", "cross-market-stability"];

function validationRejection(gate: string): ScannerRejection {
  if (gate === "validation-sample" || gate === "test-sample") return { code: "LOW_SAMPLE_SIZE", reason: `Low sample size: ${gate}` };
  if (gate === "oos-expectancy" || gate === "confidence-interval" || gate === "profit-factor") return { code: "NEGATIVE_OOS_EXPECTANCY", reason: `Negative OOS evidence: ${gate}` };
  if (gate === "drawdown") return { code: "EXCESSIVE_DRAWDOWN", reason: `Excessive drawdown: ${gate}` };
  if (unstableGates.includes(gate)) return { code: "UNSTABLE_PARAMETERS", reason: `Unstable parameters/evidence: ${gate}` };
  return { code: "STRATEGY_NOT_VALIDATED", reason: `Strategy not validated: ${gate}` };
}

function candidateRejection(reason: string): ScannerRejection {
  const normalized = reason.toLowerCase();
  if (normalized.startsWith("regime:")) return { code: "REGIME_MISMATCH", reason: `Regime mismatch: ${reason.slice(reason.indexOf(":") + 1).trim()}` };
  if (normalized.startsWith("volume:")) return { code: "WEAK_VOLUME_CONFIRMATION", reason: `Weak volume confirmation: ${reason.slice(reason.indexOf(":") + 1).trim()}` };
  if (normalized.includes("open interest") || normalized.includes("oi confirmation")) return { code: "WEAK_OI_CONFIRMATION", reason: `Weak OI confirmation: ${reason}` };
  if (normalized.startsWith("risk-reward:") || normalized.startsWith("risk:")) return { code: "POOR_RISK_REWARD", reason: `Poor risk/reward: ${reason.slice(reason.indexOf(":") + 1).trim()}` };
  return { code: "QUALITY_GATE_FAILED", reason };
}

function profitabilityFilterRejection(gate: ScannerProfitabilityFilter["gates"][number]): ScannerRejection {
  const code: ScannerRejectionCode = gate.gate === "data-current" ? "STALE_DATA"
    : gate.gate === "regime-match" ? "REGIME_MISMATCH"
      : gate.gate === "higher-timeframe" ? "HIGHER_TIMEFRAME_CONFLICT"
        : gate.gate === "risk-reward" ? "POOR_RISK_REWARD"
          : gate.gate === "historical-sample" ? "LOW_SAMPLE_SIZE"
            : gate.gate === "independent-expectancy" || gate.gate === "profit-factor-drawdown" ? "NEGATIVE_OOS_EXPECTANCY"
              : gate.gate === "parameter-stability" || gate.gate === "period-stability" || gate.gate === "asset-month-independence" || gate.gate === "cost-resilience" || gate.gate === "stress-resilience" ? "UNSTABLE_PARAMETERS"
                : "QUALITY_GATE_FAILED";
  return { code, reason: `${gate.label}: ${gate.reason}` };
}

function uniqueRejections(rejections: ScannerRejection[]) {
  const seen = new Set<string>();
  return rejections.filter((item) => {
    const key = `${item.code}:${item.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function assessScannerData({
  candleCount,
  minimumCandles,
  duplicates,
  invalid,
  gaps,
  latestOpenTime,
  intervalMs,
  now,
  maximumAgeIntervals,
}: {
  candleCount: number;
  minimumCandles: number;
  duplicates: number;
  invalid: number;
  gaps: number;
  latestOpenTime?: number;
  intervalMs: number;
  now: number;
  maximumAgeIntervals: number;
}): ScannerDataAssessment {
  const latestClosedAt = latestOpenTime === undefined ? null : latestOpenTime + intervalMs;
  const ageMs = latestClosedAt === null ? null : Math.max(0, now - latestClosedAt);
  if (candleCount < minimumCandles || duplicates > 0 || invalid > 0 || gaps > 0) {
    return {
      status: "INSUFFICIENT",
      reason: `Insufficient data: ${candleCount}/${minimumCandles} closed candles, ${gaps} gaps, ${duplicates} duplicates, ${invalid} invalid rows`,
      latestClosedAt,
      ageMs,
    };
  }
  if (latestClosedAt === null || ageMs === null || ageMs > intervalMs * maximumAgeIntervals) {
    return {
      status: "STALE",
      reason: ageMs === null ? "Stale data: latest closed candle timestamp unavailable" : `Stale data: latest closed candle is ${Math.round(ageMs / 1_000)}s old`,
      latestClosedAt,
      ageMs,
    };
  }
  return { status: "LIVE", reason: "Closed-candle data is current and continuous", latestClosedAt, ageMs };
}

export function selectScannerValidation<T extends ScannerValidationReference>(
  items: T[],
  target: { symbol: string; interval: string; candles: number; strategyVersion: string; parameterVersion: string; backtestVersion: string },
): T | null {
  return items
    .filter((item) => item.result.symbol === target.symbol && item.result.interval === target.interval && item.result.candles === target.candles)
    .filter((item) => item.result.methodology?.strategyVersion === target.strategyVersion && item.result.methodology.parameterVersion === target.parameterVersion && item.result.methodology.backtestVersion === target.backtestVersion)
    .filter((item) => Boolean(item.decision?.setupEligibility))
    .sort((left, right) => right.calculatedAt - left.calculatedAt)[0] ?? null;
}

export function finalizeScannerRows(rawRows: ScannerCandidateRow[]): ScannerCandidateRow[] {
  return rawRows.map((row) => {
    const mtfAllowed = row.mtfAllowed ?? row.mtfStatus !== "conflict";
    const dataStatus = row.dataStatus ?? (row.error ? "UNAVAILABLE" : "LIVE");
    const rejections = uniqueRejections([
      ...(dataStatus === "STALE" ? [{ code: "STALE_DATA" as const, reason: row.dataReason ?? "Stale data" }] : []),
      ...(dataStatus === "INSUFFICIENT" ? [{ code: "INSUFFICIENT_DATA" as const, reason: row.dataReason ?? "Insufficient data" }] : []),
      ...(dataStatus === "UNAVAILABLE" ? [{ code: "DATA_UNAVAILABLE" as const, reason: row.dataReason ?? row.error ?? "Data unavailable" }] : []),
      ...(dataStatus === "LIVE" && !row.candidate ? [{ code: "NO_VALID_SETUP" as const, reason: "No valid setup on the latest closed candle" }] : []),
      ...((row.candidate?.rejectionReasons ?? []).map(candidateRejection)),
      ...(row.candidate && !mtfAllowed ? (row.mtfReasons?.map((reason) => ({ code: "HIGHER_TIMEFRAME_CONFLICT" as const, reason: `Higher timeframe conflict: ${reason}` })) ?? [{ code: "HIGHER_TIMEFRAME_CONFLICT" as const, reason: "Higher timeframe conflict" }]) : []),
      ...((row.profitabilityFilter?.gates ?? []).filter((gate) => !gate.passed).map(profitabilityFilterRejection)),
      ...((row.validationFailedGates ?? []).map(validationRejection)),
      ...(row.candidate && row.validationStatus === "NOT_VALIDATED" ? [{ code: "STRATEGY_NOT_VALIDATED" as const, reason: "Strategy not validated: no setup-specific historical evidence" }] : []),
      ...(row.candidate?.accepted && row.profitabilityAllowed && row.riskStatus !== "APPROVED"
        ? (row.riskReasons?.map((reason) => ({ code: "RISK_NOT_APPROVED" as const, reason: `Risk not approved: ${reason}` })) ?? [{ code: "RISK_NOT_APPROVED" as const, reason: "Risk not approved: real account context is required before publication" }])
        : []),
    ]);
    const dataUsable = dataStatus === "LIVE";
    const formationStatus: ScannerFormationStatus = !dataUsable ? "DATA_UNAVAILABLE"
      : !row.candidate ? "NO_SETUP"
        : row.candidate.accepted && mtfAllowed ? "CONFIRMED" : "REJECTED";
    const liveAllowed = Boolean(dataUsable && row.candidate?.accepted && mtfAllowed && row.profitabilityAllowed && row.riskStatus === "APPROVED" && row.liveAllowed);
    const status: ScannerCandidateStatus = !dataUsable ? "DATA_UNAVAILABLE"
      : !row.candidate ? "NO_SETUP"
        : !row.candidate.accepted ? "REJECTED"
          : liveAllowed ? "ELIGIBLE" : "FILTERED";
    return {
      ...row,
      mtfAllowed,
      mtfStatus: row.candidate ? row.mtfStatus : "mixed",
      mtfReasons: row.candidate ? row.mtfReasons : row.mtfReasons ?? ["No supported formation on the latest closed candle"],
      dataStatus,
      formationStatus,
      liveAllowed,
      status,
      rejections,
      rejectionReasons: rejections.map((item) => item.reason),
    };
  });
}

export function summarizeScannerDiagnostics(rows: ScannerCandidateRow[]): ScannerDiagnostics {
  return rows.reduce((counts, row) => {
    counts.scanned += 1;
    if (row.dataStatus && row.dataStatus !== "LIVE" || row.error) {
      counts.dataUnavailable += 1;
      if (row.dataStatus === "STALE") counts.staleData += 1;
      if (row.dataStatus === "INSUFFICIENT") counts.insufficientData += 1;
    }
    else if (!row.candidate) counts.noFormation += 1;
    else {
      counts.potentialSetups += 1;
      if (!row.candidate.accepted) counts.qualityRejected += 1;
      if (row.candidate.rejectionReasons.some((reason) => reason.startsWith("risk-reward:") || reason.startsWith("risk:"))) counts.poorRiskReward += 1;
      if (row.candidate.rejectionReasons.some((reason) => reason.startsWith("volume:"))) counts.weakVolume += 1;
      if (row.candidate.rejectionReasons.some((reason) => reason.toLowerCase().includes("open interest") || reason.toLowerCase().includes("oi confirmation"))) counts.weakOiConfirmation += 1;
      if (row.candidate.rejectionReasons.some((reason) => reason.startsWith("regime:"))) counts.regimeMismatch += 1;
      const volatilityReason = row.candidate.rejectionReasons.find((reason) => reason.startsWith("volatility:"));
      if (volatilityReason) {
        const atrPercent = Number(volatilityReason.match(/ATR ([\d.]+)%/)?.[1] || 0);
        if (atrPercent > 4) counts.excessiveVolatility += 1;
        else counts.insufficientVolatility += 1;
      }
      if (row.mtfAllowed === false || row.mtfStatus === "conflict") counts.higherTimeframeConflict += 1;
      const gates = row.validationFailedGates ?? [];
      if (gates.some((gate) => gate === "validation-sample" || gate === "test-sample")) counts.insufficientSample += 1;
      if (gates.some((gate) => gate === "oos-expectancy" || gate === "confidence-interval" || gate === "profit-factor")) counts.negativeOosExpectancy += 1;
      if (gates.includes("drawdown")) counts.excessiveDrawdown += 1;
      if (gates.some((gate) => unstableGates.includes(gate))) counts.unstableParameters += 1;
      if (row.validationStatus === "NOT_VALIDATED" || row.validationStatus === "VALIDATING") counts.strategyNotValidated += 1;
      if (row.validationStatus === "OOS_FAILED" || row.validationStatus === "UNSTABLE") counts.backtestRejected += 1;
      if (row.candidate.accepted && (row.mtfAllowed ?? row.mtfStatus !== "conflict")) counts.confirmedCandidates += 1;
      if (row.candidate.accepted && !row.profitabilityAllowed) counts.profitabilityFiltered += 1;
      if (row.candidate.accepted && row.profitabilityAllowed && row.riskStatus !== "APPROVED") counts.riskFiltered += 1;
      if (row.liveAllowed) counts.liveEligible += 1;
    }
    return counts;
  }, {
    scanned: 0, potentialSetups: 0, noFormation: 0, qualityRejected: 0, confirmedCandidates: 0,
    dataUnavailable: 0, staleData: 0, insufficientData: 0, higherTimeframeConflict: 0, weakVolume: 0, weakOiConfirmation: 0,
    poorRiskReward: 0, regimeMismatch: 0, excessiveVolatility: 0, insufficientVolatility: 0,
    insufficientSample: 0, negativeOosExpectancy: 0, excessiveDrawdown: 0, unstableParameters: 0,
    strategyNotValidated: 0, backtestRejected: 0, profitabilityFiltered: 0, riskFiltered: 0, liveEligible: 0,
  });
}
