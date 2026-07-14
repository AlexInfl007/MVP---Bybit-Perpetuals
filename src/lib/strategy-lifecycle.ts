import type { StrategyValidationStatus } from "./strategy-validation.ts";
import type { DegradationReport, PaperQualification } from "./paper-trading.ts";

export const STRATEGY_LIFECYCLE_STATUSES = [
  "RESEARCH", "BACKTESTING", "OOS_FAILED", "OOS_PASSED", "WALK_FORWARD_PASSED", "PAPER_TRADING",
  "PAPER_FAILED", "LIMITED_LIVE", "LIVE_APPROVED", "DEGRADED", "PAUSED", "DISABLED",
] as const;
export type StrategyLifecycleStatus = (typeof STRATEGY_LIFECYCLE_STATUSES)[number];
export type StrategyLifecycleDecision = { status: StrategyLifecycleStatus; liveAllowed: boolean; reasons: string[] };

export function deriveStrategyLifecycle({ validationStatus, profitabilityApproved, qualification, degradation }: {
  validationStatus: StrategyValidationStatus;
  profitabilityApproved: boolean;
  qualification: PaperQualification;
  degradation: DegradationReport;
}): StrategyLifecycleDecision {
  if (!profitabilityApproved) {
    if (validationStatus === "DISABLED") return { status: "DISABLED", liveAllowed: false, reasons: ["Strategy is disabled by validation policy"] };
    if (validationStatus === "OOS_FAILED" || validationStatus === "UNSTABLE") return { status: "OOS_FAILED", liveAllowed: false, reasons: ["Independent OOS/robustness evidence failed"] };
    return { status: "BACKTESTING", liveAllowed: false, reasons: ["Independent validation is incomplete"] };
  }
  if (degradation.status === "PAUSED") return { status: "PAUSED", liveAllowed: false, reasons: degradation.reasons };
  const sampleGate = qualification.gates.find((gate) => gate.gate === "paper-sample");
  const periodGate = qualification.gates.find((gate) => gate.gate === "observation-period");
  if (!sampleGate?.passed || !periodGate?.passed)
    return { status: "PAPER_TRADING", liveAllowed: false, reasons: qualification.gates.filter((gate) => !gate.passed).map((gate) => `${gate.gate}: ${gate.reason}`) };
  if (degradation.status === "DEGRADED") return { status: "DEGRADED", liveAllowed: false, reasons: degradation.reasons };
  if (!qualification.passed)
    return { status: "PAPER_FAILED", liveAllowed: false, reasons: qualification.gates.filter((gate) => !gate.passed).map((gate) => `${gate.gate}: ${gate.reason}`) };
  return { status: "LIMITED_LIVE", liveAllowed: false, reasons: ["Paper evidence passed; explicit controlled approval is still required before any live use"] };
}

export function canTransitionStrategy(from: StrategyLifecycleStatus, to: StrategyLifecycleStatus) {
  if (to === "LIVE_APPROVED") return from === "LIMITED_LIVE";
  const allowed: Record<StrategyLifecycleStatus, readonly StrategyLifecycleStatus[]> = {
    RESEARCH: ["BACKTESTING", "DISABLED"], BACKTESTING: ["OOS_FAILED", "OOS_PASSED", "DISABLED"],
    OOS_FAILED: ["BACKTESTING", "DISABLED"], OOS_PASSED: ["WALK_FORWARD_PASSED", "OOS_FAILED", "DISABLED"],
    WALK_FORWARD_PASSED: ["PAPER_TRADING", "OOS_FAILED", "DISABLED"], PAPER_TRADING: ["PAPER_FAILED", "LIMITED_LIVE", "PAUSED", "DISABLED"],
    PAPER_FAILED: ["PAPER_TRADING", "DISABLED"], LIMITED_LIVE: ["LIVE_APPROVED", "DEGRADED", "PAUSED", "DISABLED"],
    LIVE_APPROVED: ["DEGRADED", "PAUSED", "DISABLED"], DEGRADED: ["LIMITED_LIVE", "PAUSED", "DISABLED"],
    PAUSED: ["PAPER_TRADING", "LIMITED_LIVE", "DISABLED"], DISABLED: [],
  };
  return allowed[from].includes(to);
}
