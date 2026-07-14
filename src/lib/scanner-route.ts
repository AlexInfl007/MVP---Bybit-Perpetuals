export type ScannerCandidateRow = {
  symbol: string;
  interval: string;
  price?: number;
  regime?: string;
  lower?: number;
  upper?: number;
  candidate: null | {
    setup: string;
    direction: "LONG" | "SHORT";
    accepted: boolean;
    score: number;
    riskReward: number;
    rejectionReasons: string[];
    stages: Array<{ stage: string; passed: boolean; reason: string }>;
  };
  validationStatus?: string;
  validationFailedGates?: string[];
  mtfStatus?: "aligned" | "mixed" | "conflict";
  mtfReasons?: string[];
  liveAllowed: boolean;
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
  strategyNotValidated: number;
  backtestRejected: number;
  profitabilityFiltered: number;
  liveEligible: number;
};

export function finalizeScannerRows(rawRows: ScannerCandidateRow[]) {
  return rawRows.map((row) => row.candidate
    ? { ...row, liveAllowed: row.liveAllowed && row.mtfStatus !== "conflict" }
    : { ...row, mtfStatus: "mixed" as const, mtfReasons: row.mtfReasons ?? ["No supported formation on the latest closed candle"] });
}

export function summarizeScannerDiagnostics(rows: ScannerCandidateRow[]): ScannerDiagnostics {
  return rows.reduce((counts, row) => {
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
  }, {
    scanned: 0,
    potentialSetups: 0,
    noFormation: 0,
    qualityRejected: 0,
    confirmedCandidates: 0,
    dataUnavailable: 0,
    higherTimeframeConflict: 0,
    weakVolume: 0,
    weakOiConfirmation: 0,
    poorRiskReward: 0,
    regimeMismatch: 0,
    excessiveVolatility: 0,
    insufficientVolatility: 0,
    strategyNotValidated: 0,
    backtestRejected: 0,
    profitabilityFiltered: 0,
    liveEligible: 0,
  });
}
