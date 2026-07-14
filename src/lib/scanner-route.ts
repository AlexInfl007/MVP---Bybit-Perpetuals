export type ScannerCandidateStatus = "DATA_UNAVAILABLE" | "NO_SETUP" | "REJECTED" | "CONFIRMED" | "FILTERED" | "ELIGIBLE";
export type ScannerRiskStatus = "ACCOUNT_CONTEXT_REQUIRED" | "BLOCKED" | "APPROVED";

export type ScannerHistoricalStats = {
  trades: number;
  expectancyR: number;
  profitFactor: number;
  maxDrawdownR: number;
  expectancyCiLow: number;
  expectancyCiHigh: number;
  checkedAt: number;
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
  profitabilityAllowed?: boolean;
  riskStatus?: ScannerRiskStatus;
  riskReasons?: string[];
  liveAllowed: boolean;
  status?: ScannerCandidateStatus;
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

function validationReason(gate: string) {
  if (gate === "validation-sample" || gate === "test-sample") return `low sample: ${gate}`;
  if (gate === "oos-expectancy" || gate === "confidence-interval" || gate === "profit-factor") return `negative OOS evidence: ${gate}`;
  if (gate === "drawdown") return `excessive drawdown: ${gate}`;
  if (["train-oos-degradation", "walk-forward", "period-stability", "month-stability", "profit-concentration", "cost-stress", "stress-suite", "sensitivity", "cross-symbol-coverage", "cross-timeframe-coverage", "cross-market-stability"].includes(gate)) return `unstable parameters/evidence: ${gate}`;
  return `not validated: ${gate}`;
}

export function finalizeScannerRows(rawRows: ScannerCandidateRow[]): ScannerCandidateRow[] {
  return rawRows.map((row) => {
    const mtfAllowed = row.mtfAllowed ?? row.mtfStatus !== "conflict";
    const rejectionReasons = [
      ...(row.error ? [`data unavailable: ${row.error}`] : []),
      ...(!row.error && !row.candidate ? ["no setup: no supported formation on the latest closed candle"] : []),
      ...(row.candidate?.rejectionReasons ?? []),
      ...(row.candidate && !mtfAllowed ? (row.mtfReasons?.map((reason) => `HTF conflict: ${reason}`) ?? ["HTF conflict"]) : []),
      ...((row.validationFailedGates ?? []).map(validationReason)),
      ...(row.candidate && row.validationStatus === "NOT_VALIDATED" ? ["not validated: no setup-specific historical evidence"] : []),
      ...(row.candidate?.accepted && row.profitabilityAllowed && row.riskStatus !== "APPROVED"
        ? (row.riskReasons?.map((reason) => `risk: ${reason}`) ?? ["risk: real account context is required before publication"])
        : []),
    ];
    const liveAllowed = Boolean(!row.error && row.candidate?.accepted && mtfAllowed && row.profitabilityAllowed && row.riskStatus === "APPROVED" && row.liveAllowed);
    const status: ScannerCandidateStatus = row.error ? "DATA_UNAVAILABLE"
      : !row.candidate ? "NO_SETUP"
        : !row.candidate.accepted ? "REJECTED"
          : liveAllowed ? "ELIGIBLE" : "FILTERED";
    return {
      ...row,
      mtfAllowed,
      mtfStatus: row.candidate ? row.mtfStatus : "mixed",
      mtfReasons: row.candidate ? row.mtfReasons : row.mtfReasons ?? ["No supported formation on the latest closed candle"],
      liveAllowed,
      status,
      rejectionReasons,
    };
  });
}

export function summarizeScannerDiagnostics(rows: ScannerCandidateRow[]): ScannerDiagnostics {
  return rows.reduce((counts, row) => {
    counts.scanned += 1;
    if (row.error) counts.dataUnavailable += 1;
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
      if (gates.some((gate) => ["train-oos-degradation", "walk-forward", "period-stability", "month-stability", "profit-concentration", "cost-stress", "stress-suite", "sensitivity", "cross-symbol-coverage", "cross-timeframe-coverage", "cross-market-stability"].includes(gate))) counts.unstableParameters += 1;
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
    dataUnavailable: 0, higherTimeframeConflict: 0, weakVolume: 0, weakOiConfirmation: 0,
    poorRiskReward: 0, regimeMismatch: 0, excessiveVolatility: 0, insufficientVolatility: 0,
    insufficientSample: 0, negativeOosExpectancy: 0, excessiveDrawdown: 0, unstableParameters: 0,
    strategyNotValidated: 0, backtestRejected: 0, profitabilityFiltered: 0, riskFiltered: 0, liveEligible: 0,
  });
}
