import { atr, classifyRegime, detectCandidate, type Candle, type Market, type MarketRegime } from "./market.ts";
import type { LiquidityLevel } from "./liquidity-analysis.ts";
import type { MultiTimeframeAnalysis } from "./multi-timeframe.ts";

export type StructureEventType =
  | "HIGHER_HIGH" | "HIGHER_LOW" | "LOWER_HIGH" | "LOWER_LOW"
  | "BREAK_OF_STRUCTURE" | "CHANGE_OF_CHARACTER" | "FAILED_BREAKOUT"
  | "IMPULSE" | "CORRECTION" | "CONSOLIDATION" | "VOLATILITY_COMPRESSION" | "VOLATILITY_EXPANSION";

export type StructureEvent = {
  id: string;
  type: StructureEventType;
  direction: "bullish" | "bearish" | "neutral";
  timestamp: number;
  price: number;
  referenceTimestamp?: number;
  referencePrice?: number;
  explanation: string;
};

export type ExplanationFactor = {
  id: string;
  category: "structure" | "liquidity" | "volume" | "open-interest" | "funding" | "order-flow" | "volatility" | "multi-timeframe" | "data";
  direction: "bullish" | "bearish" | "neutral";
  name: string;
  value: string;
  weight: number;
  timeframe: string;
  timestamp: number;
  explanation: string;
  state: "active" | "weakening" | "invalidated";
  evidence: string[];
};

export type PriceTarget = {
  price: number;
  distancePercent: number;
  type: "liquidity" | "structure" | "volatility" | "invalidation" | "higher-timeframe";
  timeframe: string;
  reason: string;
  timestamp: number;
};

export type ExplanationScoreComponent = {
  component: "structure" | "liquidity" | "regime" | "volume" | "openInterest" | "funding" | "orderFlow" | "multiTimeframe" | "riskReward" | "historicalStability" | "dataQuality";
  score: number;
  weight: number;
  contribution: number;
  reason: string;
};

export type ExplanationState = {
  liquidity: {
    bias: "upper-pull" | "lower-pull" | "balanced" | "unavailable";
    summary: string;
    nearestUpper: PriceTarget | null;
    nearestLower: PriceTarget | null;
  };
  openInterest: {
    state: "opening" | "covering" | "flat" | "unavailable";
    summary: string;
    changePercent: number | null;
  };
  funding: {
    state: "crowded-longs" | "crowded-shorts" | "neutral";
    summary: string;
    ratePercent: number;
  };
  orderFlow: {
    state: "aggressive-buying" | "aggressive-selling" | "balanced" | "unavailable";
    summary: string;
    tradeImbalancePercent: number | null;
    bookImbalancePercent: number | null;
  };
};

export type MarketExplanation = {
  generatedAt: number;
  closedThrough: number;
  timeframe: string;
  regime: MarketRegime;
  shortTermImpulse: "up" | "down" | "flat";
  higherTimeframeTrend: "bullish" | "bearish" | "mixed" | "unavailable";
  volatilityState: "compressed" | "normal" | "expanding" | "anomalous";
  oiInterpretation: string;
  fundingInterpretation: string;
  orderFlowInterpretation: string;
  structureEvents: StructureEvent[];
  bullishFactors: ExplanationFactor[];
  bearishFactors: ExplanationFactor[];
  neutralFactors: ExplanationFactor[];
  pressure: { bullish: number; bearish: number; neutral: number; dataQuality: number; confidence: number };
  contradictions: string[];
  states: ExplanationState;
  scenarioInvalidation: PriceTarget | null;
  targets: PriceTarget[];
  scoreComponents: ExplanationScoreComponent[];
  summary: string;
};

type Pivot = { index: number; timestamp: number; price: number; side: "high" | "low" };

export function detectMarketStructure(candles: Candle[], lookback = 300): StructureEvent[] {
  if (candles.length < 12) return [];
  const start = Math.max(3, candles.length - lookback);
  const pivots: Pivot[] = [];
  for (let index = start; index < candles.length - 3; index += 1) {
    const current = candles[index];
    const left = candles.slice(index - 3, index);
    const right = candles.slice(index + 1, index + 4);
    if (left.every((item) => current.h > item.h) && right.every((item) => current.h >= item.h))
      pivots.push({ index, timestamp: current.t, price: current.h, side: "high" });
    if (left.every((item) => current.l < item.l) && right.every((item) => current.l <= item.l))
      pivots.push({ index, timestamp: current.t, price: current.l, side: "low" });
  }
  const events: StructureEvent[] = [];
  for (const side of ["high", "low"] as const) {
    const sameSide = pivots.filter((pivot) => pivot.side === side);
    for (let index = 1; index < sameSide.length; index += 1) {
      const previous = sameSide[index - 1];
      const current = sameSide[index];
      const higher = current.price > previous.price;
      const type: StructureEventType = side === "high"
        ? higher ? "HIGHER_HIGH" : "LOWER_HIGH"
        : higher ? "HIGHER_LOW" : "LOWER_LOW";
      const direction = type === "HIGHER_HIGH" || type === "HIGHER_LOW" ? "bullish" : "bearish";
      events.push({
        id: `${type}:${current.timestamp}`,
        type,
        direction,
        timestamp: current.timestamp,
        price: current.price,
        referenceTimestamp: previous.timestamp,
        referencePrice: previous.price,
        explanation: `${type.replaceAll("_", " ")} at ${current.price}; previous ${side} ${previous.price}`,
      });
    }
  }
  const latestHigh = pivots.filter((pivot) => pivot.side === "high").at(-1);
  const latestLow = pivots.filter((pivot) => pivot.side === "low").at(-1);
  const latest = candles.at(-1)!;
  const recentDirectional = events
    .filter((event) => ["HIGHER_HIGH", "HIGHER_LOW", "LOWER_HIGH", "LOWER_LOW"].includes(event.type))
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-4);
  const priorBias = recentDirectional.filter((event) => event.direction === "bullish").length >= 3
    ? "bullish"
    : recentDirectional.filter((event) => event.direction === "bearish").length >= 3
      ? "bearish"
      : "neutral";
  if (latestHigh && latest.t > latestHigh.timestamp && latest.c > latestHigh.price)
    events.push({
      id: `BOS:UP:${latest.t}`,
      type: priorBias === "bearish" ? "CHANGE_OF_CHARACTER" : "BREAK_OF_STRUCTURE",
      direction: "bullish",
      timestamp: latest.t,
      price: latest.c,
      referenceTimestamp: latestHigh.timestamp,
      referencePrice: latestHigh.price,
      explanation: `${priorBias === "bearish" ? "Bullish change of character: " : ""}closed above confirmed swing high ${latestHigh.price}`,
    });
  if (latestLow && latest.t > latestLow.timestamp && latest.c < latestLow.price)
    events.push({
      id: `BOS:DOWN:${latest.t}`,
      type: priorBias === "bullish" ? "CHANGE_OF_CHARACTER" : "BREAK_OF_STRUCTURE",
      direction: "bearish",
      timestamp: latest.t,
      price: latest.c,
      referenceTimestamp: latestLow.timestamp,
      referencePrice: latestLow.price,
      explanation: `${priorBias === "bullish" ? "Bearish change of character: " : ""}closed below confirmed swing low ${latestLow.price}`,
    });
  if (latestHigh && latest.h > latestHigh.price && latest.c < latestHigh.price)
    events.push({
      id: `FAILED:HIGH:${latest.t}`,
      type: "FAILED_BREAKOUT",
      direction: "bearish",
      timestamp: latest.t,
      price: latestHigh.price,
      referenceTimestamp: latestHigh.timestamp,
      referencePrice: latestHigh.price,
      explanation: "Traded above a confirmed high but closed back below it",
    });
  if (latestLow && latest.l < latestLow.price && latest.c > latestLow.price)
    events.push({
      id: `FAILED:LOW:${latest.t}`,
      type: "FAILED_BREAKOUT",
      direction: "bullish",
      timestamp: latest.t,
      price: latestLow.price,
      referenceTimestamp: latestLow.timestamp,
      referencePrice: latestLow.price,
      explanation: "Traded below a confirmed low but closed back above it",
    });
  const volatility = atr(candles);
  const recentAtr = volatility.at(-1) || 0;
  const baselineWindow = volatility.slice(-50, -10);
  const baseline = baselineWindow.reduce((sum, value) => sum + value, 0) / Math.max(1, baselineWindow.length);
  const atrRatio = baseline > 0 ? recentAtr / baseline : 1;
  if (atrRatio > 1.35) events.push({ id: `EXPANSION:${latest.t}`, type: "VOLATILITY_EXPANSION", direction: "neutral", timestamp: latest.t, price: latest.c, explanation: `ATR ${atrRatio.toFixed(2)}x its recent baseline` });
  if (atrRatio < 0.7) events.push({ id: `COMPRESSION:${latest.t}`, type: "VOLATILITY_COMPRESSION", direction: "neutral", timestamp: latest.t, price: latest.c, explanation: `ATR ${atrRatio.toFixed(2)}x its recent baseline` });
  const movementWindow = candles.slice(-8);
  const netMove = latest.c - movementWindow[0].o;
  const path = movementWindow.reduce((sum, candle) => sum + Math.abs(candle.c - candle.o), 0);
  const efficiency = path > 0 ? Math.abs(netMove) / path : 0;
  if (efficiency >= 0.65 && Math.abs(netMove) >= recentAtr * 1.5) {
    events.push({
      id: `IMPULSE:${latest.t}`,
      type: "IMPULSE",
      direction: netMove > 0 ? "bullish" : "bearish",
      timestamp: latest.t,
      price: latest.c,
      referenceTimestamp: movementWindow[0].t,
      referencePrice: movementWindow[0].o,
      explanation: `${netMove > 0 ? "Bullish" : "Bearish"} impulse with ${(efficiency * 100).toFixed(0)}% directional efficiency`,
    });
  } else if (efficiency <= 0.3 && path <= recentAtr * 5) {
    events.push({
      id: `CONSOLIDATION:${latest.t}`,
      type: "CONSOLIDATION",
      direction: "neutral",
      timestamp: latest.t,
      price: latest.c,
      referenceTimestamp: movementWindow[0].t,
      referencePrice: movementWindow[0].o,
      explanation: `Overlapping price action with ${(efficiency * 100).toFixed(0)}% directional efficiency`,
    });
  } else if (priorBias !== "neutral" && ((priorBias === "bullish" && netMove < 0) || (priorBias === "bearish" && netMove > 0))) {
    events.push({
      id: `CORRECTION:${latest.t}`,
      type: "CORRECTION",
      direction: netMove > 0 ? "bullish" : "bearish",
      timestamp: latest.t,
      price: latest.c,
      referenceTimestamp: movementWindow[0].t,
      referencePrice: movementWindow[0].o,
      explanation: `Counter-trend correction inside the prior ${priorBias} structure`,
    });
  }
  return events.sort((a, b) => a.timestamp - b.timestamp).slice(-40);
}

const factor = (input: Omit<ExplanationFactor, "id">): ExplanationFactor => ({ ...input, id: `${input.category}:${input.direction}:${input.timestamp}:${input.name}` });
const clamp = (value: number) => Math.max(0, Math.min(100, value));

export function explainMarket({ candles, market, levels, mtf, validation }: {
  candles: Candle[];
  market: Market | null;
  levels: LiquidityLevel[];
  mtf?: MultiTimeframeAnalysis | null;
  validation?: { status: string; liveAllowed: boolean; expectancyR: number; expectancyCiLow: number; profitFactor: number } | null;
}): MarketExplanation | null {
  if (candles.length < 60 || !market) return null;
  const last = candles.at(-1)!;
  const recent = candles.slice(-30);
  const prior = recent[0];
  const priceChange = (last.c / prior.o - 1) * 100;
  const structureEvents = detectMarketStructure(candles);
  const candidate = detectCandidate(candles);
  const factors: ExplanationFactor[] = [];
  const latestStructure = structureEvents.filter((event) => event.direction !== "neutral").at(-1);
  if (latestStructure) {
    factors.push(factor({
      category: "structure",
      direction: latestStructure.direction,
      name: latestStructure.type.replaceAll("_", " "),
      value: latestStructure.price.toFixed(2),
      weight: 18,
      timeframe: market.interval,
      timestamp: latestStructure.timestamp,
      explanation: latestStructure.explanation,
      state: "active",
      evidence: [`reference ${latestStructure.referencePrice ?? "n/a"}`, `closed through ${new Date(last.t).toISOString()}`],
    }));
  }

  const averageVolume = recent.slice(0, -1).reduce((sum, item) => sum + item.v, 0) / Math.max(1, recent.length - 1);
  const volumeRatio = last.v / (averageVolume || 1);
  if (volumeRatio >= 1.2) {
    factors.push(factor({
      category: "volume",
      direction: last.c >= last.o ? "bullish" : "bearish",
      name: "Relative volume expansion",
      value: `${volumeRatio.toFixed(2)}x`,
      weight: Math.min(16, 8 + volumeRatio * 3),
      timeframe: market.interval,
      timestamp: last.t,
      explanation: "Volume expansion confirms the direction of the closed candle, but is not sufficient alone",
      state: volumeRatio > 1.5 ? "active" : "weakening",
      evidence: [`current ${last.v}`, `30-candle mean ${averageVolume.toFixed(2)}`],
    }));
  }

  const oiNow = Number(market.oi[0]?.openInterest || market.ticker.openInterest || 0);
  const oiPrior = Number(market.oi[1]?.openInterest || oiNow);
  const oiChange = oiPrior ? (oiNow / oiPrior - 1) * 100 : 0;
  const oiDirection = priceChange >= 0
    ? oiChange >= 0 ? "new long positioning may be supporting the rise" : "short covering may be contributing to the rise"
    : oiChange >= 0 ? "new short positioning may be supporting the decline" : "long closing or liquidation may be contributing to the decline";
  if (oiPrior) {
    factors.push(factor({
      category: "open-interest",
      direction: priceChange > 0 ? "bullish" : priceChange < 0 ? "bearish" : "neutral",
      name: "Price / OI combination",
      value: `price ${priceChange.toFixed(2)}% · OI ${oiChange.toFixed(2)}%`,
      weight: Math.min(15, 6 + Math.abs(oiChange) * 3),
      timeframe: market.interval,
      timestamp: Number(market.oi[0]?.timestamp || last.t),
      explanation: `Probabilistic interpretation: ${oiDirection}`,
      state: Math.abs(oiChange) < 0.05 ? "weakening" : "active",
      evidence: [`OI ${oiPrior} -> ${oiNow}`, "Public derivatives OI; participant intent is not directly observable"],
    }));
  }

  const fundingNow = Number(market.ticker.fundingRate || market.funding[0]?.fundingRate || 0);
  const fundingPrior = Number(market.funding[1]?.fundingRate || fundingNow);
  const crowdedLong = fundingNow > 0.0003;
  const crowdedShort = fundingNow < -0.0003;
  const fundingDirection = crowdedLong ? "bearish" : crowdedShort ? "bullish" : "neutral";
  factors.push(factor({
    category: "funding",
    direction: fundingDirection,
    name: crowdedLong ? "Long crowding risk" : crowdedShort ? "Short crowding risk" : "Funding neutral",
    value: `${(fundingNow * 100).toFixed(4)}%`,
    weight: crowdedLong || crowdedShort ? 10 : 3,
    timeframe: market.interval,
    timestamp: Number(market.funding[0]?.fundingRateTimestamp || market.receivedAt),
    explanation: crowdedLong ? "Positive extreme funding can increase long-squeeze risk" : crowdedShort ? "Negative extreme funding can increase short-squeeze risk" : "Funding does not show an extreme positioning imbalance",
    state: crowdedLong || crowdedShort ? "active" : "weakening",
    evidence: [`previous ${(fundingPrior * 100).toFixed(4)}%`, "Funding is positioning context, not directional proof"],
  }));

  const buys = market.trades.filter((trade) => trade.side === "Buy").reduce((sum, trade) => sum + Number(trade.size || 0), 0);
  const sells = market.trades.filter((trade) => trade.side === "Sell").reduce((sum, trade) => sum + Number(trade.size || 0), 0);
  const tradeImbalance = (buys - sells) / (buys + sells || 1);
  const bidSize = market.orderbook.b.reduce((sum, row) => sum + Number(row[1] || 0), 0);
  const askSize = market.orderbook.a.reduce((sum, row) => sum + Number(row[1] || 0), 0);
  const bookImbalance = (bidSize - askSize) / (bidSize + askSize || 1);
  const flowDirection = tradeImbalance > 0.08 ? "bullish" : tradeImbalance < -0.08 ? "bearish" : "neutral";
  factors.push(factor({
    category: "order-flow",
    direction: flowDirection,
    name: "Public trade flow",
    value: `${(tradeImbalance * 100).toFixed(1)}% trade imbalance`,
    weight: Math.min(12, 4 + Math.abs(tradeImbalance) * 16),
    timeframe: "live",
    timestamp: market.receivedAt,
    explanation: `Recent executions are ${flowDirection}; visible book imbalance ${(bookImbalance * 100).toFixed(1)}%. Order-book walls may be cancelled and are supporting evidence only.`,
    state: Math.abs(tradeImbalance) > 0.08 ? "active" : "weakening",
    evidence: [`market buys ${buys.toFixed(3)}`, `market sells ${sells.toFixed(3)}`, `book imbalance ${(bookImbalance * 100).toFixed(1)}%`],
  }));

  const volatility = atr(candles);
  const currentAtr = volatility.at(-1) || 0;
  const baselineWindow = volatility.slice(-60, -10);
  const baselineAtr = baselineWindow.reduce((sum, value) => sum + value, 0) / Math.max(1, baselineWindow.length);
  const atrRatio = currentAtr / (baselineAtr || currentAtr || 1);
  const volatilityState = atrRatio > 1.8 ? "anomalous" : atrRatio > 1.25 ? "expanding" : atrRatio < 0.72 ? "compressed" : "normal";
  factors.push(factor({
    category: "volatility",
    direction: "neutral",
    name: "ATR regime",
    value: `${(currentAtr / last.c * 100).toFixed(2)}% · ${atrRatio.toFixed(2)}x baseline`,
    weight: volatilityState === "normal" ? 3 : 8,
    timeframe: market.interval,
    timestamp: last.t,
    explanation: volatilityState === "expanding" || volatilityState === "anomalous"
      ? "Expansion supports momentum but increases execution and reversal risk"
      : volatilityState === "compressed"
        ? "Compression can precede expansion; direction is not established"
        : "Volatility is near its local baseline",
    state: "active",
    evidence: [`ATR ${currentAtr.toFixed(4)}`, `baseline ${baselineAtr.toFixed(4)}`],
  }));

  if (mtf) {
    const setupDirection = mtf.summaries.find((item) => item.role === "setup")?.direction;
    const factorDirection = mtf.alignment === "conflict" || setupDirection === "range" || !setupDirection ? "neutral" : setupDirection;
    factors.push(factor({
      category: "multi-timeframe",
      direction: factorDirection,
      name: "Timeframe alignment",
      value: mtf.alignment,
      weight: mtf.alignment === "aligned" ? 16 : mtf.alignment === "conflict" ? 14 : 7,
      timeframe: market.interval,
      timestamp: last.t,
      explanation: mtf.verdict,
      state: mtf.alignment === "conflict" ? "invalidated" : "active",
      evidence: mtf.reasons,
    }));
  }

  const activeLevels = levels.filter((level) => level.status === "active" || level.status === "tested");
  const above = activeLevels.filter((level) => level.price > last.c).sort((a, b) => a.price - b.price);
  const below = activeLevels.filter((level) => level.price < last.c).sort((a, b) => b.price - a.price);
  if (above[0]) {
    factors.push(factor({
      category: "liquidity",
      direction: "bullish",
      name: "Nearest upper liquidity hypothesis",
      value: above[0].price.toFixed(2),
      weight: Math.min(12, above[0].relevance / 8),
      timeframe: above[0].sourceTimeframe,
      timestamp: above[0].timestamp,
      explanation: above[0].reasons.join(" · "),
      state: above[0].status === "active" ? "active" : "weakening",
      evidence: above[0].reasons,
    }));
  }
  if (below[0]) {
    factors.push(factor({
      category: "liquidity",
      direction: "bearish",
      name: "Nearest lower liquidity hypothesis",
      value: below[0].price.toFixed(2),
      weight: Math.min(12, below[0].relevance / 8),
      timeframe: below[0].sourceTimeframe,
      timestamp: below[0].timestamp,
      explanation: below[0].reasons.join(" · "),
      state: below[0].status === "active" ? "active" : "weakening",
      evidence: below[0].reasons,
    }));
  }

  const bullishFactors = factors.filter((item) => item.direction === "bullish");
  const bearishFactors = factors.filter((item) => item.direction === "bearish");
  const neutralFactors = factors.filter((item) => item.direction === "neutral");
  const bullishWeight = bullishFactors.reduce((sum, item) => sum + item.weight, 0);
  const bearishWeight = bearishFactors.reduce((sum, item) => sum + item.weight, 0);
  const neutralWeight = neutralFactors.reduce((sum, item) => sum + item.weight, 0);
  const total = bullishWeight + bearishWeight + neutralWeight || 1;
  const dataQuality = clamp(100 - market.degraded.length * 12 - (market.status === "live" ? 0 : 30));
  const directionalTotal = bullishWeight + bearishWeight || 1;
  const contradictions: string[] = [];
  if (bullishWeight > 15 && bearishWeight > 15) contradictions.push("Material bullish and bearish evidence is present simultaneously");
  if (priceChange > 0 && fundingDirection === "bearish") contradictions.push("Price is rising while positive funding indicates long crowding risk");
  if (priceChange < 0 && fundingDirection === "bullish") contradictions.push("Price is falling while negative funding indicates short crowding risk");
  if (mtf?.alignment === "conflict") contradictions.push("Higher and setup timeframes conflict");

  const upperTargets = above.slice(0, 2).map((level): PriceTarget => ({
    price: level.price,
    distancePercent: level.distancePercent,
    type: level.sourceTimeframe === market.interval ? "liquidity" : "higher-timeframe",
    timeframe: level.sourceTimeframe,
    reason: level.reasons.join(" · "),
    timestamp: level.timestamp,
  }));
  const lowerTargets = below.slice(0, 2).map((level): PriceTarget => ({
    price: level.price,
    distancePercent: level.distancePercent,
    type: level.sourceTimeframe === market.interval ? "liquidity" : "higher-timeframe",
    timeframe: level.sourceTimeframe,
    reason: level.reasons.join(" · "),
    timestamp: level.timestamp,
  }));

  const dominant = bullishWeight > bearishWeight * 1.2 ? "bullish" : bearishWeight > bullishWeight * 1.2 ? "bearish" : "balanced";
  const scenarioInvalidation: PriceTarget | null = dominant === "bullish" && lowerTargets[0]
    ? { ...lowerTargets[0], type: "invalidation", reason: `Bullish scenario weakens if price accepts back below ${lowerTargets[0].price}. ${lowerTargets[0].reason}` }
    : dominant === "bearish" && upperTargets[0]
      ? { ...upperTargets[0], type: "invalidation", reason: `Bearish scenario weakens if price accepts back above ${upperTargets[0].price}. ${upperTargets[0].reason}` }
      : null;

  const targetKeys = new Set<string>();
  const rawTargets: PriceTarget[] = [
    ...(scenarioInvalidation ? [scenarioInvalidation] : []),
    ...upperTargets,
    ...lowerTargets,
    { price: last.c + currentAtr * 2, distancePercent: currentAtr * 2 / last.c * 100, type: "volatility", timeframe: market.interval, reason: "Two-ATR upside reference; not a probability forecast", timestamp: last.t },
    { price: last.c - currentAtr * 2, distancePercent: currentAtr * 2 / last.c * 100, type: "volatility", timeframe: market.interval, reason: "Two-ATR downside reference; not a probability forecast", timestamp: last.t },
  ];
  const targets = rawTargets.filter((target) => {
    const key = `${target.type}:${target.timestamp}:${target.price}`;
    if (targetKeys.has(key)) return false;
    targetKeys.add(key);
    return true;
  });

  const component = (name: ExplanationScoreComponent["component"], score: number, weight: number, reason: string): ExplanationScoreComponent => ({
    component: name,
    score: clamp(score),
    weight,
    contribution: clamp(score) * weight,
    reason,
  });
  const scoreComponents = [
    component("structure", latestStructure ? 75 : 35, 0.14, latestStructure?.explanation || "No recent confirmed structure event"),
    component("liquidity", activeLevels.length ? Math.min(90, 45 + activeLevels.length * 3) : 20, 0.10, `${activeLevels.length} active/tested hypotheses`),
    component("regime", classifyRegime(candles) === "UNCERTAIN" ? 25 : 70, 0.10, classifyRegime(candles)),
    component("volume", clamp(volumeRatio * 50), 0.08, `${volumeRatio.toFixed(2)}x relative volume`),
    component("openInterest", oiPrior ? clamp(45 + Math.abs(oiChange) * 12) : 0, 0.08, oiPrior ? oiDirection : "OI unavailable"),
    component("funding", crowdedLong || crowdedShort ? 65 : 45, 0.05, `Funding ${(fundingNow * 100).toFixed(4)}%`),
    component("orderFlow", clamp(45 + Math.abs(tradeImbalance) * 60), 0.08, `${(tradeImbalance * 100).toFixed(1)}% trade imbalance`),
    component("multiTimeframe", mtf?.alignment === "aligned" ? 85 : mtf?.alignment === "conflict" ? 10 : 45, 0.12, mtf?.verdict || "MTF unavailable"),
    component("riskReward", candidate ? clamp(candidate.riskReward / 3 * 100) : 0, 0.07, candidate ? `${candidate.riskReward.toFixed(2)}R executable setup plan` : "No active setup plan to score"),
    component("historicalStability", validation ? validation.liveAllowed ? 90 : validation.status === "OOS_FAILED" ? 10 : validation.status === "UNSTABLE" ? 20 : 35 : 0, 0.10, validation ? `${validation.status}: OOS ${validation.expectancyR.toFixed(3)}R, CI low ${validation.expectancyCiLow.toFixed(3)}R, PF ${validation.profitFactor.toFixed(2)}` : "Independent strategy evidence unavailable"),
    component("dataQuality", dataQuality, 0.08, market.degraded.length ? `Degraded: ${market.degraded.join(", ")}` : "All requested live sources available"),
  ];

  const higherDirections = mtf?.summaries.filter((item) => item.role === "context").map((item) => item.direction) || [];
  const higherTimeframeTrend = !higherDirections.length
    ? "unavailable"
    : higherDirections.every((item) => item === "bullish")
      ? "bullish"
      : higherDirections.every((item) => item === "bearish")
        ? "bearish"
        : "mixed";
  const regime = classifyRegime(candles);
  const states: ExplanationState = {
    liquidity: above[0] || below[0]
      ? upperTargets[0] && (!lowerTargets[0] || upperTargets[0].distancePercent < lowerTargets[0].distancePercent)
        ? { bias: "upper-pull", summary: `Nearest active liquidity sits above price at ${upperTargets[0].price.toFixed(2)}`, nearestUpper: upperTargets[0], nearestLower: lowerTargets[0] ?? null }
        : lowerTargets[0] && (!upperTargets[0] || lowerTargets[0].distancePercent < upperTargets[0].distancePercent)
          ? { bias: "lower-pull", summary: `Nearest active liquidity sits below price at ${lowerTargets[0].price.toFixed(2)}`, nearestUpper: upperTargets[0] ?? null, nearestLower: lowerTargets[0] }
          : { bias: "balanced", summary: "Upper and lower liquidity references are similarly close", nearestUpper: upperTargets[0] ?? null, nearestLower: lowerTargets[0] ?? null }
      : { bias: "unavailable", summary: "No active or tested liquidity hypothesis is close enough to rank", nearestUpper: null, nearestLower: null },
    openInterest: !oiPrior
      ? { state: "unavailable", summary: "Open interest context unavailable", changePercent: null }
      : Math.abs(oiChange) < 0.05
        ? { state: "flat", summary: "Open interest is nearly flat; fresh position build-up is weak", changePercent: oiChange }
        : oiChange > 0
          ? { state: "opening", summary: oiDirection, changePercent: oiChange }
          : { state: "covering", summary: oiDirection, changePercent: oiChange },
    funding: crowdedLong
      ? { state: "crowded-longs", summary: "Long positioning is crowded; squeeze risk is elevated", ratePercent: fundingNow * 100 }
      : crowdedShort
        ? { state: "crowded-shorts", summary: "Short positioning is crowded; squeeze risk is elevated", ratePercent: fundingNow * 100 }
        : { state: "neutral", summary: "Funding is not at an extreme positioning level", ratePercent: fundingNow * 100 },
    orderFlow: !market.trades.length
      ? { state: "unavailable", summary: "No aligned public trade sample is available", tradeImbalancePercent: null, bookImbalancePercent: null }
      : tradeImbalance > 0.08
        ? { state: "aggressive-buying", summary: `Recent executions favour buyers; book imbalance ${(bookImbalance * 100).toFixed(1)}%`, tradeImbalancePercent: tradeImbalance * 100, bookImbalancePercent: bookImbalance * 100 }
        : tradeImbalance < -0.08
          ? { state: "aggressive-selling", summary: `Recent executions favour sellers; book imbalance ${(bookImbalance * 100).toFixed(1)}%`, tradeImbalancePercent: tradeImbalance * 100, bookImbalancePercent: bookImbalance * 100 }
          : { state: "balanced", summary: `Recent executions are balanced; book imbalance ${(bookImbalance * 100).toFixed(1)}%`, tradeImbalancePercent: tradeImbalance * 100, bookImbalancePercent: bookImbalance * 100 },
  };

  return {
    generatedAt: market.receivedAt,
    closedThrough: last.t,
    timeframe: market.interval,
    regime,
    shortTermImpulse: priceChange > 0.15 ? "up" : priceChange < -0.15 ? "down" : "flat",
    higherTimeframeTrend,
    volatilityState,
    oiInterpretation: oiDirection,
    fundingInterpretation: factors.find((item) => item.category === "funding")!.explanation,
    orderFlowInterpretation: factors.find((item) => item.category === "order-flow")!.explanation,
    structureEvents,
    bullishFactors,
    bearishFactors,
    neutralFactors,
    pressure: {
      bullish: bullishWeight / total * 100,
      bearish: bearishWeight / total * 100,
      neutral: neutralWeight / total * 100,
      dataQuality,
      confidence: clamp(Math.abs(bullishWeight - bearishWeight) / directionalTotal * dataQuality),
    },
    contradictions,
    states,
    scenarioInvalidation,
    targets,
    scoreComponents,
    summary: `${dominant} evidence balance in ${regime}; this is an explainable pressure index, not a calibrated probability.`,
  };
}
