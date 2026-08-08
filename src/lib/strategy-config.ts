export const SUPPORTED_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "DOGEUSDT",
  "LINKUSDT",
  "ADAUSDT",
] as const;

export const SUPPORTED_INTERVALS = ["1", "5", "15", "60", "240", "D"] as const;

// Live routes accept every active Bybit linear perpetual selected from /api/instruments.
// The static list remains the deliberately bounded scanner/validation rotation.
export type SupportedSymbol = string;
export type SupportedInterval = (typeof SUPPORTED_INTERVALS)[number];

export const INTERVAL_MS: Record<SupportedInterval, number> = {
  "1": 60_000,
  "5": 300_000,
  "15": 900_000,
  "60": 3_600_000,
  "240": 14_400_000,
  "D": 86_400_000,
};

export const OI_INTERVAL: Record<SupportedInterval, string> = {
  "1": "5min",
  "5": "5min",
  "15": "15min",
  "60": "1h",
  "240": "4h",
  "D": "1d",
};

export const RATIO_PERIOD: Record<SupportedInterval, string> = {
  "1": "5min",
  "5": "5min",
  "15": "15min",
  "60": "1h",
  "240": "4h",
  "D": "1d",
};

export const DATA_WINDOWS = {
  visibleInitial: 900,
  visiblePage: 1_000,
  visibleClientMax: 5_000,
  liveLocal: 500,
  liveMedium: 2_000,
  liveMacro: 7_500,
  backtestDefault: 30_000,
  backtestMin: 15_000,
  backtestMax: 50_000,
  backtestContextMax: 150_000,
  bybitPageSize: 1_000,
  historyConcurrency: 4,
} as const;

export const OPPORTUNITY_SCANNER_CONFIG = {
  version: "2026-07-14-phase10-v1",
  defaultIntervals: ["5", "15", "60"] as const,
  maximumRequestedIntervals: 3,
  concurrency: 4,
  minimumClosedCandles: 60,
  maximumClosedCandleAgeIntervals: 2,
} as const;

export const BACKTEST_CONFIG = {
  version: "2026-07-14-phase6-v1",
  trainPercent: 60,
  validationPercent: 20,
  testPercent: 20,
  walkForwardFolds: 3,
  walkForwardInitialTrainPercent: 45,
  walkForwardStepPercent: 15,
  walkForwardTestPercent: 15,
  bootstrapTrials: 500,
  minimumIndependentTrades: 15,
  minimumRiskAdjustedTrades: 30,
  stress: {
    feeMultipliers: [1.5, 2] as const,
    slippageMultipliers: [1.5, 2] as const,
    adverseFundingMultiplier: 2,
    combinedFeeMultiplier: 1.5,
    combinedSlippageMultiplier: 2,
    combinedSpreadMultiplier: 1.5,
  },
} as const;

export type TimeframePlan = {
  context: readonly SupportedInterval[];
  setup: SupportedInterval;
  confirmation: SupportedInterval;
};

export const TIMEFRAME_PLANS: Record<SupportedInterval, TimeframePlan> = {
  "1": { context: ["15", "5"], setup: "1", confirmation: "1" },
  "5": { context: ["60", "15"], setup: "5", confirmation: "1" },
  "15": { context: ["240", "60"], setup: "15", confirmation: "5" },
  "60": { context: ["240"], setup: "60", confirmation: "15" },
  "240": { context: ["240"], setup: "240", confirmation: "60" },
  "D": { context: ["D"], setup: "D", confirmation: "240" },
};

export const STRATEGY = {
  version: "2.2.0",
  parameterVersion: "2026-07-14-phase5-strategy-v1",
  historyWindow: 30,
  regimeWindow: 50,
  atrPeriod: 14,
  fastEma: 20,
  slowEma: 50,
  minVolumeRatio: 1.2,
  breakoutVolumeRatio: 1.5,
  retestVolumeRatio: 0.9,
  pullbackVolumeRatio: 0.85,
  pullbackAtrTolerance: 0.35,
  rangeReversionVolumeRatio: 0.8,
  rangeBoundaryAtrTolerance: 0.35,
  rangeMinimumAtrWidth: 2,
  rangeMaximumAtrWidth: 12,
  minAtrPercent: 0.12,
  maxAtrPercent: 4,
  targetR: 2,
  stopAtrMultiple: 1.2,
  maxHoldingCandles: 12,
  maxEntryDriftR: 0.5,
  minRiskReward: 1.8,
  feeBpsPerSide: 6,
  slippageBpsPerSide: 2,
  spreadBpsPerSide: 1,
  liveQualityThreshold: 70,
  staleAfterMs: 20_000,
  maxGapRatio: 0.05,
} as const;

export const EXPLANATION_CONFIG = {
  version: "2026-07-14-phase4-v1",
  structure: {
    pivotRadius: 3,
    lookback: 300,
    expansionAtrRatio: 1.35,
    compressionAtrRatio: 0.7,
    impulseEfficiency: 0.65,
    consolidationEfficiency: 0.3,
  },
  liquidity: {
    atrTolerance: 0.18,
    minimumPriceTolerance: 0.00035,
    volumeSpikeRatio: 2.2,
    orderbookClusterRatio: 2.5,
    compressionAtrWidth: 4,
    minimumRelevance: 25,
  },
  regime: {
    expansionAtrRatio: 1.25,
    persistenceScorePerCandle: 3.5,
  },
  flow: {
    imbalanceThreshold: 0.08,
    absorptionVolumeRatio: 1.5,
    absorptionMaximumBodyFraction: 0.3,
    exhaustionVolumeRatio: 1.8,
    exhaustionMinimumBodyFraction: 0.65,
    divergencePricePercent: 0.3,
    divergenceMaximumVolumeRatio: 0.8,
  },
} as const;

export const VALIDATION_THRESHOLDS = {
  minimumValidationTrades: 15,
  minimumTestTrades: 15,
  minimumExpectancyR: 0,
  minimumProfitFactor: 1.15,
  maximumDrawdownR: 12,
  minimumPositiveWalkForwardFolds: 2,
  minimumPositivePeriodRatio: 0.5,
  minimumProfitableMonths: 2,
  minimumProfitableMonthRatio: 0.5,
  maximumTopThreeProfitConcentration: 0.65,
  requirePositiveConfidenceLowerBound: true,
  requirePositiveStressedCosts: true,
  minimumPositiveSensitivityRatio: 0.6,
  minimumCrossSymbolResults: 3,
  minimumCrossTimeframeResults: 2,
  minimumPositiveCrossMarketRatio: 0.5,
  maximumTrainToTestExpectancyDropR: 0.5,
  requireCompleteFundingHistory: true,
  requireHistoricalMultiTimeframeParity: true,
  cacheTtlMs: 24 * 60 * 60_000,
} as const;

export const PROFITABILITY_FILTER_CONFIG = {
  version: "2026-07-14-phase11-v1",
} as const;

export const RISK_CONFIG = {
  version: "2026-07-14-phase7-v1",
  riskPerTradePercent: 0.5,
  maximumTotalOpenRiskPercent: 2,
  maximumSimultaneousPositions: 4,
  maximumSymbolExposurePercent: 30,
  maximumDirectionalExposurePercent: 60,
  maximumCorrelatedExposurePercent: 50,
  dailyLossLimitPercent: 2,
  weeklyLossLimitPercent: 4,
  maximumDrawdownPercent: 10,
  cooldownAfterConsecutiveLosses: 3,
  cooldownMs: 4 * 60 * 60_000,
  maximumLeverage: 5,
  minimumNetRiskReward: 1.5,
  conservativeBufferBps: 2,
  maximumObservedSlippageBps: 10,
} as const;

export const PAPER_TRADING_CONFIG = {
  version: "2026-07-14-phase8-v1",
  minimumCompletedTrades: 30,
  minimumObservationDays: 14,
  minimumExpectancyR: 0,
  minimumProfitFactor: 1.1,
  maximumDrawdownR: 8,
  maximumAverageSlippageBps: 6,
  maximumEntryDriftR: 0.5,
  maximumObservationGapMs: 5 * 60_000,
} as const;

export const DEGRADATION_CONFIG = {
  version: "2026-07-14-phase8-v1",
  rollingTrades: 20,
  minimumTradesForDecision: 10,
  maximumDrawdownVsOosMultiplier: 1.25,
  maximumSlippageVsModelMultiplier: 1.5,
  pauseSlippageVsModelMultiplier: 2,
  minimumSignalFrequencyRatio: 0.5,
  maximumSignalFrequencyRatio: 2,
  minimumFrequencyObservationDays: 7,
  maximumFeatureDriftScore: 0.35,
  minimumDataQuality: 70,
} as const;

export function isSupportedSymbol(value: string): value is SupportedSymbol {
  // Bybit names USDT linear perpetuals with a USDT suffix, while a number of
  // USDC linear perpetuals use the PERP suffix (their settleCoin remains USDC).
  return /^[A-Z0-9]{3,32}$/.test(value) && (value.endsWith("USDT") || value.endsWith("USDC") || value.endsWith("PERP"));
}

export function isSupportedInterval(value: string): value is SupportedInterval {
  return (SUPPORTED_INTERVALS as readonly string[]).includes(value);
}
