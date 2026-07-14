import type { ExecutionPlan } from "./market.ts";
import type { SetupEligibility, ValidationGate } from "./strategy-validation.ts";
import { PROFITABILITY_FILTER_CONFIG, STRATEGY } from "./strategy-config.ts";

export type ProfitabilityFilterGateId =
  | "data-current"
  | "closed-candle"
  | "regime-match"
  | "higher-timeframe"
  | "execution-plan"
  | "risk-reward"
  | "historical-sample"
  | "independent-expectancy"
  | "profit-factor-drawdown"
  | "period-stability"
  | "asset-month-independence"
  | "parameter-stability"
  | "cost-resilience"
  | "stress-resilience";

export type ProfitabilityFilterGate = {
  gate: ProfitabilityFilterGateId;
  label: string;
  passed: boolean;
  reason: string;
  evidence: string[];
};

export type ProfitabilityFilterDecision = {
  version: string;
  status: "ELIGIBLE" | "FILTERED";
  liveAllowed: boolean;
  checkedAt: number;
  gates: ProfitabilityFilterGate[];
  failedReasons: string[];
};

export type ProfitabilityFilterInput = {
  checkedAt?: number;
  data: { current: boolean; reason: string };
  closedCandle: { used: boolean; reason: string };
  regime: { matched: boolean; reason: string };
  higherTimeframe: { conflictFree: boolean; reason: string };
  executionPlan: ExecutionPlan | null;
  riskReward: { acceptable: boolean; reason: string };
  setupEligibility: SetupEligibility | null;
};

const historicalGroups: Record<Exclude<ProfitabilityFilterGateId,
  "data-current" | "closed-candle" | "regime-match" | "higher-timeframe" | "execution-plan" | "risk-reward">, string[]> = {
  "historical-sample": ["validation-sample", "test-sample", "live-backtest-parity"],
  "independent-expectancy": ["oos-expectancy", "confidence-interval"],
  "profit-factor-drawdown": ["profit-factor", "drawdown"],
  "period-stability": ["train-oos-degradation", "walk-forward", "period-stability"],
  "asset-month-independence": ["month-stability", "profit-concentration", "cross-symbol-coverage", "cross-timeframe-coverage", "cross-market-stability"],
  "parameter-stability": ["sensitivity"],
  "cost-resilience": ["funding-history", "cost-stress"],
  "stress-resilience": ["stress-suite"],
};

const labels: Record<ProfitabilityFilterGateId, string> = {
  "data-current": "Current data",
  "closed-candle": "Closed-candle decision",
  "regime-match": "Strategy regime match",
  "higher-timeframe": "No critical higher-timeframe conflict",
  "execution-plan": "Known entry, stop and target",
  "risk-reward": "Acceptable risk/reward",
  "historical-sample": "Sufficient historical sample",
  "independent-expectancy": "Positive independent net expectancy",
  "profit-factor-drawdown": "Profit factor and drawdown",
  "period-stability": "Period stability",
  "asset-month-independence": "Asset and month independence",
  "parameter-stability": "Parameter stability",
  "cost-resilience": "Edge after all costs",
  "stress-resilience": "Stress-test resilience",
};

function runtimeGate(gate: ProfitabilityFilterGateId, passed: boolean, reason: string): ProfitabilityFilterGate {
  return { gate, label: labels[gate], passed, reason, evidence: [reason] };
}

function historicalGate(gate: keyof typeof historicalGroups, eligibility: SetupEligibility | null): ProfitabilityFilterGate {
  const expected = historicalGroups[gate];
  if (!eligibility) {
    const reason = "No compatible setup-specific independent validation is available";
    return { gate, label: labels[gate], passed: false, reason, evidence: [reason] };
  }
  const evidence = expected.map((name) => eligibility.gates.find((item) => item.gate === name))
    .filter((item): item is ValidationGate => Boolean(item));
  const missing = expected.filter((name) => !evidence.some((item) => item.gate === name));
  const failures = evidence.filter((item) => !item.passed);
  const passed = missing.length === 0 && failures.length === 0;
  const details = [
    ...failures.map((item) => `${item.gate}: ${item.reason}`),
    ...missing.map((name) => `${name}: validation evidence missing`),
  ];
  return {
    gate,
    label: labels[gate],
    passed,
    reason: passed ? evidence.map((item) => `${item.gate}: ${item.reason}`).join("; ") : details.join("; "),
    evidence: evidence.map((item) => `${item.gate}: ${item.reason}`).concat(missing.map((name) => `${name}: validation evidence missing`)),
  };
}

function validExecutionPlan(plan: ExecutionPlan | null) {
  if (!plan) return false;
  const values = [plan.entry, plan.stop, plan.target, plan.riskReward];
  if (!values.every((value) => Number.isFinite(value) && value > 0)) return false;
  return plan.direction === "LONG"
    ? plan.stop < plan.entry && plan.target > plan.entry
    : plan.stop > plan.entry && plan.target < plan.entry;
}

export function evaluateLiveProfitabilityFilter(input: ProfitabilityFilterInput): ProfitabilityFilterDecision {
  const planKnown = validExecutionPlan(input.executionPlan);
  const planReason = planKnown && input.executionPlan
    ? `${input.executionPlan.direction} entry ${input.executionPlan.entry}, stop ${input.executionPlan.stop}, target ${input.executionPlan.target}`
    : "Entry, stop and target are not all known and directionally valid before publication";
  const gates: ProfitabilityFilterGate[] = [
    runtimeGate("data-current", input.data.current, input.data.reason),
    runtimeGate("closed-candle", input.closedCandle.used, input.closedCandle.reason),
    runtimeGate("regime-match", input.regime.matched, input.regime.reason),
    runtimeGate("higher-timeframe", input.higherTimeframe.conflictFree, input.higherTimeframe.reason),
    runtimeGate("execution-plan", planKnown, planReason),
    runtimeGate("risk-reward", Boolean(input.riskReward.acceptable && input.executionPlan && input.executionPlan.riskReward >= STRATEGY.minRiskReward), input.riskReward.reason),
    historicalGate("historical-sample", input.setupEligibility),
    historicalGate("independent-expectancy", input.setupEligibility),
    historicalGate("profit-factor-drawdown", input.setupEligibility),
    historicalGate("period-stability", input.setupEligibility),
    historicalGate("asset-month-independence", input.setupEligibility),
    historicalGate("parameter-stability", input.setupEligibility),
    historicalGate("cost-resilience", input.setupEligibility),
    historicalGate("stress-resilience", input.setupEligibility),
  ];
  const unknownFailures = input.setupEligibility?.gates.filter((item) => !item.passed && !Object.values(historicalGroups).flat().includes(item.gate)) ?? [];
  if (unknownFailures.length) {
    const sample = gates.find((item) => item.gate === "historical-sample")!;
    const unknownEvidence = unknownFailures.map((item) => `${item.gate}: ${item.reason}`);
    sample.passed = false;
    sample.evidence.push(...unknownEvidence);
    sample.reason = [sample.reason, ...unknownEvidence].filter(Boolean).join("; ");
  }
  const liveAllowed = gates.every((gate) => gate.passed) && input.setupEligibility?.liveAllowed === true;
  if (!liveAllowed && gates.every((gate) => gate.passed)) {
    const sample = gates.find((item) => item.gate === "historical-sample")!;
    sample.passed = false;
    sample.reason = "Setup validation did not grant profitability eligibility";
    sample.evidence.push(sample.reason);
  }
  return {
    version: PROFITABILITY_FILTER_CONFIG.version,
    status: liveAllowed ? "ELIGIBLE" : "FILTERED",
    liveAllowed,
    checkedAt: input.checkedAt ?? Date.now(),
    gates,
    failedReasons: gates.filter((gate) => !gate.passed).map((gate) => `${gate.label}: ${gate.reason}`),
  };
}
