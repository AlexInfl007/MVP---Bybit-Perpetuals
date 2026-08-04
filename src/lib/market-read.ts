export type MarketReadDirection = "BULLISH" | "BEARISH" | "BALANCED" | "INSUFFICIENT";

/** Converts explainability pressure into a descriptive state, never a price forecast. */
export function deriveMarketRead(bullish: number, bearish: number, dataQuality: number, evidenceAgreement: number): MarketReadDirection {
  if (![bullish, bearish, dataQuality, evidenceAgreement].every(Number.isFinite) || dataQuality < 55 || evidenceAgreement < 40) return "INSUFFICIENT";
  const balance = bullish - bearish;
  return balance >= 12 ? "BULLISH" : balance <= -12 ? "BEARISH" : "BALANCED";
}
