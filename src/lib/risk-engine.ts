import type { ExecutionPlan, TradeDirection } from "./market.ts";
import { RISK_CONFIG, STRATEGY } from "./strategy-config.ts";

export type OpenRiskPosition = {
  symbol: string;
  direction: TradeDirection;
  quantity: number;
  entry: number;
  currentPrice: number;
  stop: number;
  correlationGroup: string;
};

export type AccountRiskState = {
  equity: number;
  peakEquity: number;
  availableMargin: number;
  leverage: number;
  maintenanceMarginRate: number;
  dailyPnl: number;
  weeklyPnl: number;
  consecutiveLosses: number;
  lastLossAt: number | null;
  openPositions: OpenRiskPosition[];
};

export type RiskRequest = {
  symbol: string;
  correlationGroup: string;
  plan: ExecutionPlan;
  account: AccountRiskState;
  profitabilityApproved: boolean;
  criticalDataHealthy: boolean;
  executionHealthy: boolean;
  observedSlippageBps: number;
  estimatedFundingRate?: number;
  fundingSettlements?: number;
  now?: number;
};

export type RiskGate = { gate: string; passed: boolean; reason: string };

export type RiskDecision = {
  version: string;
  allowed: boolean;
  status: "APPROVED" | "BLOCKED";
  reasons: string[];
  gates: RiskGate[];
  calculatedAt: number;
  calculations: {
    monetaryRisk: number;
    riskPercent: number;
    rawStopDistance: number;
    effectiveStopDistance: number;
    positionSize: number;
    positionNotional: number;
    expectedNetProfit: number;
    expectedNetLoss: number;
    netRiskReward: number;
    marginRequired: number;
    liquidationPrice: number;
    liquidationDistancePercent: number;
    totalOpenRiskPercent: number;
    totalOpenExposurePercent: number;
    symbolExposurePercent: number;
    directionalExposurePercent: number;
    correlatedExposurePercent: number;
    dailyDrawdownPercent: number;
    weeklyDrawdownPercent: number;
    accountDrawdownPercent: number;
  };
};

const finite = (value: number) => Number.isFinite(value);
const positive = (value: number) => finite(value) && value > 0;
const percent = (value: number, equity: number) => equity > 0 ? value / equity * 100 : Number.POSITIVE_INFINITY;
const round = (value: number) => finite(value) ? Number(value.toFixed(10)) : 0;

export function evaluateRisk(request: RiskRequest): RiskDecision {
  const now = request.now ?? Date.now();
  const { account, plan } = request;
  const validAccount = positive(account.equity) && positive(account.peakEquity) && account.peakEquity >= account.equity &&
    finite(account.availableMargin) && account.availableMargin >= 0 && positive(account.leverage) &&
    account.leverage <= RISK_CONFIG.maximumLeverage && finite(account.maintenanceMarginRate) &&
    account.maintenanceMarginRate >= 0 && account.maintenanceMarginRate < 1 && finite(account.dailyPnl) &&
    finite(account.weeklyPnl) && Number.isInteger(account.consecutiveLosses) && account.consecutiveLosses >= 0;
  const validPlan = positive(plan.entry) && positive(plan.stop) && positive(plan.target) && plan.entry !== plan.stop &&
    (plan.direction === "LONG" ? plan.stop < plan.entry && plan.target > plan.entry : plan.stop > plan.entry && plan.target < plan.entry);
  const validPositions = account.openPositions.every((position) => positive(position.quantity) && positive(position.entry) &&
    positive(position.currentPrice) && positive(position.stop) && Boolean(position.symbol) && Boolean(position.correlationGroup));
  const safeEquity = positive(account.equity) ? account.equity : 0;
  const rawStopDistance = validPlan ? Math.abs(plan.entry - plan.stop) : 0;
  const roundTripExecutionBps = 2 * (STRATEGY.feeBpsPerSide + STRATEGY.slippageBpsPerSide + STRATEGY.spreadBpsPerSide);
  const fundingRate = Math.abs(request.estimatedFundingRate ?? 0) * Math.max(0, request.fundingSettlements ?? 0);
  const executionDistance = validPlan ? plan.entry * (roundTripExecutionBps + RISK_CONFIG.conservativeBufferBps) / 10_000 : 0;
  const fundingDistance = validPlan ? plan.entry * fundingRate : 0;
  const effectiveStopDistance = rawStopDistance + executionDistance + fundingDistance;
  const openRisk = account.openPositions.reduce((sum, position) => sum + Math.abs(position.currentPrice - position.stop) * position.quantity, 0);
  const maximumOpenRisk = safeEquity * RISK_CONFIG.maximumTotalOpenRiskPercent / 100;
  const policyRisk = safeEquity * RISK_CONFIG.riskPerTradePercent / 100;
  const monetaryRisk = Math.max(0, Math.min(policyRisk, maximumOpenRisk - openRisk));
  const positionSize = effectiveStopDistance > 0 ? monetaryRisk / effectiveStopDistance : 0;
  const positionNotional = validPlan ? positionSize * plan.entry : 0;
  const exitCosts = positionNotional * roundTripExecutionBps / 10_000;
  const fundingCost = positionNotional * fundingRate;
  const expectedNetProfit = validPlan ? Math.abs(plan.target - plan.entry) * positionSize - exitCosts - fundingCost : 0;
  const expectedNetLoss = effectiveStopDistance * positionSize;
  const netRiskReward = expectedNetLoss > 0 ? expectedNetProfit / expectedNetLoss : 0;
  const marginRequired = account.leverage > 0 ? positionNotional / account.leverage : Number.POSITIVE_INFINITY;
  const liquidationPrice = validPlan && account.leverage > 0
    ? plan.direction === "LONG"
      ? plan.entry * (1 - 1 / account.leverage + account.maintenanceMarginRate)
      : plan.entry * (1 + 1 / account.leverage - account.maintenanceMarginRate)
    : 0;
  const liquidationDistancePercent = validPlan ? Math.abs(plan.entry - liquidationPrice) / plan.entry * 100 : 0;
  const existingNotional = account.openPositions.reduce((sum, position) => sum + position.currentPrice * position.quantity, 0);
  const matchingNotional = (predicate: (position: OpenRiskPosition) => boolean) => account.openPositions
    .filter(predicate).reduce((sum, position) => sum + position.currentPrice * position.quantity, 0);
  const totalOpenRiskPercent = percent(openRisk + monetaryRisk, safeEquity);
  const totalOpenExposurePercent = percent(existingNotional + positionNotional, safeEquity);
  const symbolExposurePercent = percent(matchingNotional((position) => position.symbol === request.symbol) + positionNotional, safeEquity);
  const directionalExposurePercent = percent(matchingNotional((position) => position.direction === plan.direction) + positionNotional, safeEquity);
  const correlatedExposurePercent = percent(matchingNotional((position) => position.correlationGroup === request.correlationGroup) + positionNotional, safeEquity);
  const dailyDrawdownPercent = percent(Math.max(0, -account.dailyPnl), safeEquity);
  const weeklyDrawdownPercent = percent(Math.max(0, -account.weeklyPnl), safeEquity);
  const accountDrawdownPercent = account.peakEquity > 0 ? Math.max(0, account.peakEquity - account.equity) / account.peakEquity * 100 : Number.POSITIVE_INFINITY;
  const cooldownActive = account.consecutiveLosses >= RISK_CONFIG.cooldownAfterConsecutiveLosses &&
    (account.lastLossAt === null || now - account.lastLossAt < RISK_CONFIG.cooldownMs);
  const stopBeforeLiquidation = validPlan && (plan.direction === "LONG" ? plan.stop > liquidationPrice : plan.stop < liquidationPrice);
  const gates: RiskGate[] = [
    { gate: "account-input", passed: validAccount && validPositions, reason: validAccount && validPositions ? "Account and open-position snapshot is valid" : "Real equity, margin, loss and open-position inputs are incomplete or invalid" },
    { gate: "leverage", passed: positive(account.leverage) && account.leverage <= RISK_CONFIG.maximumLeverage, reason: `${account.leverage}× / ${RISK_CONFIG.maximumLeverage}× maximum; leverage never increases allowed risk` },
    { gate: "execution-plan", passed: validPlan, reason: validPlan ? "Entry, stop and target form a valid immutable plan" : "Entry, stop or target is invalid" },
    { gate: "profitability-filter", passed: request.profitabilityApproved, reason: request.profitabilityApproved ? "Setup passed independent profitability evidence" : "Setup has not passed the Profitability Filter" },
    { gate: "data-quality", passed: request.criticalDataHealthy, reason: request.criticalDataHealthy ? "Critical market data is healthy" : "Critical market data is stale, incomplete or unavailable" },
    { gate: "execution-quality", passed: request.executionHealthy && request.observedSlippageBps <= RISK_CONFIG.maximumObservedSlippageBps, reason: `${request.observedSlippageBps.toFixed(2)} bps observed slippage / ${RISK_CONFIG.maximumObservedSlippageBps} bps maximum` },
    { gate: "risk-per-trade", passed: monetaryRisk > 0 && percent(monetaryRisk, safeEquity) <= RISK_CONFIG.riskPerTradePercent, reason: `${percent(monetaryRisk, safeEquity).toFixed(3)}% / ${RISK_CONFIG.riskPerTradePercent}% maximum` },
    { gate: "total-open-risk", passed: totalOpenRiskPercent <= RISK_CONFIG.maximumTotalOpenRiskPercent, reason: `${totalOpenRiskPercent.toFixed(3)}% / ${RISK_CONFIG.maximumTotalOpenRiskPercent}% maximum` },
    { gate: "simultaneous-positions", passed: account.openPositions.length + 1 <= RISK_CONFIG.maximumSimultaneousPositions, reason: `${account.openPositions.length + 1}/${RISK_CONFIG.maximumSimultaneousPositions} positions including candidate` },
    { gate: "symbol-exposure", passed: symbolExposurePercent <= RISK_CONFIG.maximumSymbolExposurePercent, reason: `${symbolExposurePercent.toFixed(2)}% / ${RISK_CONFIG.maximumSymbolExposurePercent}% maximum` },
    { gate: "directional-exposure", passed: directionalExposurePercent <= RISK_CONFIG.maximumDirectionalExposurePercent, reason: `${directionalExposurePercent.toFixed(2)}% / ${RISK_CONFIG.maximumDirectionalExposurePercent}% maximum` },
    { gate: "correlated-exposure", passed: correlatedExposurePercent <= RISK_CONFIG.maximumCorrelatedExposurePercent, reason: `${correlatedExposurePercent.toFixed(2)}% / ${RISK_CONFIG.maximumCorrelatedExposurePercent}% maximum` },
    { gate: "daily-loss", passed: dailyDrawdownPercent < RISK_CONFIG.dailyLossLimitPercent, reason: `${dailyDrawdownPercent.toFixed(2)}% / ${RISK_CONFIG.dailyLossLimitPercent}% limit` },
    { gate: "weekly-loss", passed: weeklyDrawdownPercent < RISK_CONFIG.weeklyLossLimitPercent, reason: `${weeklyDrawdownPercent.toFixed(2)}% / ${RISK_CONFIG.weeklyLossLimitPercent}% limit` },
    { gate: "maximum-drawdown", passed: accountDrawdownPercent < RISK_CONFIG.maximumDrawdownPercent, reason: `${accountDrawdownPercent.toFixed(2)}% / ${RISK_CONFIG.maximumDrawdownPercent}% limit` },
    { gate: "loss-cooldown", passed: !cooldownActive, reason: cooldownActive ? `Cooldown remains active after ${account.consecutiveLosses} consecutive losses` : `${account.consecutiveLosses} consecutive losses; no cooldown` },
    { gate: "margin", passed: marginRequired <= account.availableMargin, reason: `${marginRequired.toFixed(2)} required / ${account.availableMargin.toFixed(2)} available` },
    { gate: "liquidation-distance", passed: stopBeforeLiquidation, reason: stopBeforeLiquidation ? `Stop precedes modelled liquidation price ${liquidationPrice.toFixed(8)}` : "Modelled liquidation price is inside or before the stop" },
    { gate: "net-risk-reward", passed: netRiskReward >= RISK_CONFIG.minimumNetRiskReward, reason: `${netRiskReward.toFixed(3)} / ${RISK_CONFIG.minimumNetRiskReward} minimum after costs` },
  ];
  const reasons = gates.filter((gate) => !gate.passed).map((gate) => `${gate.gate}: ${gate.reason}`);
  return {
    version: RISK_CONFIG.version,
    allowed: reasons.length === 0,
    status: reasons.length === 0 ? "APPROVED" : "BLOCKED",
    reasons,
    gates,
    calculatedAt: now,
    calculations: {
      monetaryRisk: round(monetaryRisk), riskPercent: round(percent(monetaryRisk, safeEquity)),
      rawStopDistance: round(rawStopDistance), effectiveStopDistance: round(effectiveStopDistance),
      positionSize: round(positionSize), positionNotional: round(positionNotional),
      expectedNetProfit: round(expectedNetProfit), expectedNetLoss: round(expectedNetLoss), netRiskReward: round(netRiskReward),
      marginRequired: round(marginRequired), liquidationPrice: round(liquidationPrice), liquidationDistancePercent: round(liquidationDistancePercent),
      totalOpenRiskPercent: round(totalOpenRiskPercent), totalOpenExposurePercent: round(totalOpenExposurePercent),
      symbolExposurePercent: round(symbolExposurePercent), directionalExposurePercent: round(directionalExposurePercent),
      correlatedExposurePercent: round(correlatedExposurePercent), dailyDrawdownPercent: round(dailyDrawdownPercent),
      weeklyDrawdownPercent: round(weeklyDrawdownPercent), accountDrawdownPercent: round(accountDrawdownPercent),
    },
  };
}

export function conservativeCryptoCorrelationGroup() {
  return "CRYPTO_MARKET";
}
