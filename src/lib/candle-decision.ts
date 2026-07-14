import { detectLiquidityLevels, type LiquidityLevel } from "./liquidity-analysis.ts";
import { detectMarketStructure, type StructureEvent } from "./market-explanation.ts";
import { atr, classifyRegime, detectCandidate, type Candle, type Market, type PipelineStage } from "./market.ts";
import { INTERVAL_MS, isSupportedInterval } from "./strategy-config.ts";

export type TimestampedEvidence = {
  status: "available" | "unavailable";
  value: string | null;
  timestamp: number | null;
  source: string;
  explanation: string;
};

export type CandleDecisionSnapshot = {
  timestamp: number;
  closedThrough: number;
  candle: Candle;
  index: number;
  timeframe: string;
  relativeVolume: number;
  averageVolume: number;
  atr: number;
  atrPercent: number;
  regime: ReturnType<typeof classifyRegime>;
  structureEvents: StructureEvent[];
  nearestLiquidity: LiquidityLevel[];
  strategy: ReturnType<typeof detectCandidate>;
  strategyConditions: PipelineStage[];
  external: {
    openInterest: TimestampedEvidence;
    funding: TimestampedEvidence;
    orderFlow: TimestampedEvidence;
    liquidations: TimestampedEvidence;
  };
  interpretation: string[];
};

export function buildCandleDecisionSnapshot(
  candles: Candle[],
  selectedIndex: number,
  timeframe: string,
  market?: Market | null,
): CandleDecisionSnapshot | null {
  if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= candles.length || !isSupportedInterval(timeframe)) return null;
  const history = candles.slice(0, selectedIndex + 1);
  const candle = history.at(-1)!;
  const previous = history.slice(Math.max(0, history.length - 31), -1);
  const averageVolume = previous.reduce((sum, item) => sum + item.v, 0) / Math.max(1, previous.length);
  const relativeVolume = candle.v / (averageVolume || 1);
  const currentAtr = atr(history).at(-1) || 0;
  const regime = classifyRegime(history);
  const structureEvents = detectMarketStructure(history).filter((event) => event.timestamp <= candle.t).slice(-8);
  const nearestLiquidity = detectLiquidityLevels(history, timeframe, null, 12)
    .sort((a, b) => a.distancePercent - b.distancePercent)
    .slice(0, 4);
  const strategy = detectCandidate(history);
  const strategyConditions: PipelineStage[] = strategy?.stages ?? [
    { stage: "formation", passed: false, reason: "No supported setup on this closed candle" },
  ];
  const external = buildExternalEvidence(candle, timeframe, market);
  const latestStructure = structureEvents.at(-1);
  const interpretation = [
    `${candle.c >= candle.o ? "Bullish" : "Bearish"} closed candle with ${relativeVolume.toFixed(2)}x relative volume`,
    `ATR ${currentAtr.toFixed(4)} (${(currentAtr / candle.c * 100).toFixed(2)}% of close); regime ${regime}`,
    latestStructure ? `${latestStructure.type.replaceAll("_", " ")}: ${latestStructure.explanation}; confirmed at ${latestStructure.confirmedAt}` : "No confirmed recent structural event using data available by this close",
    nearestLiquidity[0] ? `Nearest ${nearestLiquidity[0].hypothesis}: ${nearestLiquidity[0].label} at ${nearestLiquidity[0].price}` : "No relevant liquidity hypothesis in the bounded historical window",
    external.liquidations.status === "available" ? `Liquidation context: ${external.liquidations.explanation}` : "No aligned liquidation event in the bounded historical snapshot",
    strategy ? `${strategy.setup} ${strategy.accepted ? "passed" : "failed"} its closed-candle gates` : "No valid setup; the search is not extended backward to force a formation",
  ];
  return {
    timestamp: candle.t,
    closedThrough: candle.t,
    candle,
    index: selectedIndex,
    timeframe,
    relativeVolume,
    averageVolume,
    atr: currentAtr,
    atrPercent: currentAtr / candle.c * 100,
    regime,
    structureEvents,
    nearestLiquidity,
    strategy,
    strategyConditions,
    external,
    interpretation,
  };
}

function unavailable(source: string, explanation: string): TimestampedEvidence {
  return { status: "unavailable", value: null, timestamp: null, source, explanation };
}

function buildExternalEvidence(candle: Candle, timeframe: string, market?: Market | null): CandleDecisionSnapshot["external"] {
  if (!market) return {
    openInterest: unavailable("Bybit open-interest history", "No timestamped market snapshot was supplied"),
    funding: unavailable("Bybit funding history", "No timestamped market snapshot was supplied"),
    orderFlow: unavailable("Bybit public trades", "No timestamped market snapshot was supplied"),
    liquidations: unavailable("Bybit public liquidations", "No timestamped market snapshot was supplied"),
  };
  const step = INTERVAL_MS[timeframe as keyof typeof INTERVAL_MS];
  const closeTime = candle.t + step;
  const oi = market.oi.map((item) => ({ value: Number(item.openInterest), timestamp: Number(item.timestamp) }))
    .filter((item) => Number.isFinite(item.value) && item.timestamp >= candle.t && item.timestamp <= closeTime)
    .sort((a, b) => a.timestamp - b.timestamp);
  const oiEvidence = oi.length >= 2
    ? { status: "available" as const, value: `${((oi.at(-1)!.value / oi[0].value - 1) * 100).toFixed(3)}%`, timestamp: oi.at(-1)!.timestamp, source: "Bybit open-interest history", explanation: `OI ${oi[0].value} to ${oi.at(-1)!.value} inside the selected candle` }
    : unavailable("Bybit open-interest history", "No two OI observations are timestamp-aligned inside this candle");
  const funding = market.funding.map((item) => ({ value: Number(item.fundingRate), timestamp: Number(item.fundingRateTimestamp) }))
    .filter((item) => Number.isFinite(item.value) && item.timestamp <= closeTime && closeTime - item.timestamp <= 8 * 60 * 60 * 1_000)
    .sort((a, b) => a.timestamp - b.timestamp).at(-1);
  const fundingEvidence = funding
    ? { status: "available" as const, value: `${(funding.value * 100).toFixed(4)}%`, timestamp: funding.timestamp, source: "Bybit funding history", explanation: "Latest published funding known by the selected candle close" }
    : unavailable("Bybit funding history", "No funding record known by this candle close is present in the bounded snapshot");
  const trades = market.trades.map((trade) => ({ side: trade.side, size: Number(trade.size), timestamp: Number(trade.time) }))
    .filter((trade) => Number.isFinite(trade.size) && trade.timestamp >= candle.t && trade.timestamp <= closeTime);
  const buys = trades.filter((trade) => trade.side === "Buy").reduce((sum, trade) => sum + trade.size, 0);
  const sells = trades.filter((trade) => trade.side === "Sell").reduce((sum, trade) => sum + trade.size, 0);
  const orderFlowEvidence = trades.length
    ? { status: "available" as const, value: `${((buys - sells) / (buys + sells || 1) * 100).toFixed(1)}%`, timestamp: Math.max(...trades.map((trade) => trade.timestamp)), source: "Bybit recent public trades", explanation: `${trades.length} executions aligned to the selected candle; historical coverage is bounded` }
    : unavailable("Bybit recent public trades", "Bybit recent-trade snapshot does not cover this historical candle");
  const liquidations = market.liquidations
    .map((item) => ({ side: item.side, size: Number(item.size), timestamp: Number(item.time) }))
    .filter((item) => Number.isFinite(item.size) && item.timestamp >= candle.t && item.timestamp <= closeTime);
  const liquidationBuys = liquidations.filter((item) => item.side === "Buy").reduce((sum, item) => sum + item.size, 0);
  const liquidationSells = liquidations.filter((item) => item.side === "Sell").reduce((sum, item) => sum + item.size, 0);
  const liquidationEvidence = liquidations.length
    ? {
        status: "available" as const,
        value: `${liquidations.length} evt · net ${((liquidationBuys - liquidationSells)).toFixed(2)}`,
        timestamp: Math.max(...liquidations.map((item) => item.timestamp)),
        source: "Bybit public liquidations",
        explanation: `${liquidations.length} liquidation events aligned to the selected candle; + means more buy-side liquidations, - means more sell-side liquidations`,
      }
    : unavailable("Bybit public liquidations", "No liquidation event in the bounded snapshot aligns to this candle");
  return { openInterest: oiEvidence, funding: fundingEvidence, orderFlow: orderFlowEvidence, liquidations: liquidationEvidence };
}
