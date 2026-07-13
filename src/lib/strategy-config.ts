export const SUPPORTED_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "DOGEUSDT",
  "TONUSDT",
  "ADAUSDT",
] as const;

export const SUPPORTED_INTERVALS = ["1", "5", "15", "60"] as const;

export type SupportedSymbol = (typeof SUPPORTED_SYMBOLS)[number];
export type SupportedInterval = (typeof SUPPORTED_INTERVALS)[number];

export const INTERVAL_MS: Record<SupportedInterval, number> = {
  "1": 60_000,
  "5": 300_000,
  "15": 900_000,
  "60": 3_600_000,
};

export const OI_INTERVAL: Record<SupportedInterval, string> = {
  "1": "5min",
  "5": "5min",
  "15": "15min",
  "60": "1h",
};

export const RATIO_PERIOD: Record<SupportedInterval, string> = {
  "1": "5min",
  "5": "5min",
  "15": "15min",
  "60": "1h",
};

export const STRATEGY = {
  version: "2.0.0",
  parameterVersion: "2026-07-13",
  historyWindow: 30,
  regimeWindow: 50,
  atrPeriod: 14,
  fastEma: 20,
  slowEma: 50,
  minVolumeRatio: 1.2,
  breakoutVolumeRatio: 1.5,
  minAtrPercent: 0.12,
  maxAtrPercent: 4,
  targetR: 2,
  stopAtrMultiple: 1.2,
  maxHoldingCandles: 12,
  minRiskReward: 1.8,
  feeBpsPerSide: 6,
  slippageBpsPerSide: 2,
  spreadBpsPerSide: 1,
  liveQualityThreshold: 70,
  staleAfterMs: 20_000,
  maxGapRatio: 0.05,
} as const;

export function isSupportedSymbol(value: string): value is SupportedSymbol {
  return (SUPPORTED_SYMBOLS as readonly string[]).includes(value);
}

export function isSupportedInterval(value: string): value is SupportedInterval {
  return (SUPPORTED_INTERVALS as readonly string[]).includes(value);
}
