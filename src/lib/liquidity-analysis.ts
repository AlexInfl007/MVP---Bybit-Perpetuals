import { atr, ema, type Candle, type Market } from "./market.ts";
import { EXPLANATION_CONFIG } from "./strategy-config.ts";

export type LiquidityKind =
  | "swing-high" | "swing-low" | "equal-highs" | "equal-lows"
  | "previous-day-high" | "previous-day-low" | "previous-week-high" | "previous-week-low"
  | "range-boundary" | "consolidation" | "volume-cluster" | "orderbook-cluster" | "liquidation-cluster";
export type LevelStatus = "active" | "tested" | "weakened" | "swept" | "invalidated" | "consumed";

export type LiquidityLevel = {
  id: string;
  label: string;
  hypothesis: "estimated liquidity" | "probable liquidity cluster" | "liquidity hypothesis";
  kind: LiquidityKind;
  price: number;
  zoneLow: number;
  zoneHigh: number;
  side: "above" | "below" | "at-price";
  strength: number;
  timestamp: number;
  ageCandles: number;
  ageMs: number;
  sourceTimeframe: string;
  confirmations: number;
  touches: number;
  sweeps: number;
  touchTimestamps: number[];
  sweepTimestamps: number[];
  invalidatedAt: number | null;
  distancePercent: number;
  relevance: number;
  status: LevelStatus;
  reasons: string[];
};

type Seed = { kind: LiquidityKind; price: number; index: number; reasons: string[]; confirmations?: number };

const near = (price: number, level: number, tolerance: number) => Math.abs(price - level) <= tolerance;

export function detectLiquidityLevels(
  candles: Candle[],
  sourceTimeframe: string,
  market?: Market | null,
  maximum = 24,
): LiquidityLevel[] {
  if (candles.length < 20) return [];
  const current = candles.at(-1)!;
  const volatility = atr(candles).at(-1) || current.c * 0.002;
  const tolerance = Math.max(volatility * EXPLANATION_CONFIG.liquidity.atrTolerance, current.c * EXPLANATION_CONFIG.liquidity.minimumPriceTolerance);
  const seeds: Seed[] = [];
  const start = Math.max(3, candles.length - 3_000);

  for (let index = start; index < candles.length - 3; index += 1) {
    const candle = candles[index];
    const before = candles.slice(index - 3, index);
    const after = candles.slice(index + 1, index + 4);
    if (before.every((item) => candle.h > item.h) && after.every((item) => candle.h >= item.h))
      seeds.push({ kind: "swing-high", price: candle.h, index, reasons: ["Local swing high with three-candle confirmation"] });
    if (before.every((item) => candle.l < item.l) && after.every((item) => candle.l <= item.l))
      seeds.push({ kind: "swing-low", price: candle.l, index, reasons: ["Local swing low with three-candle confirmation"] });
  }

  const swings = [...seeds];
  for (let index = 0; index < swings.length; index += 1) {
    const peers = swings.filter((other) => other.kind === swings[index].kind && other.index < swings[index].index && near(other.price, swings[index].price, tolerance));
    if (peers.length) seeds.push({
      kind: swings[index].kind === "swing-high" ? "equal-highs" : "equal-lows",
      price: (swings[index].price + peers.at(-1)!.price) / 2,
      index: swings[index].index,
      confirmations: peers.length + 1,
      reasons: [`${peers.length + 1} aligned swing extremes within ATR tolerance`],
    });
  }

  const addPreviousPeriod = (periodMs: number, highKind: LiquidityKind, lowKind: LiquidityKind, label: string) => {
    const boundary = Math.floor(current.t / periodMs) * periodMs;
    const previous = candles.filter((item) => item.t >= boundary - periodMs && item.t < boundary);
    if (!previous.length) return;
    const high = previous.reduce((best, item) => item.h > best.h ? item : best);
    const low = previous.reduce((best, item) => item.l < best.l ? item : best);
    seeds.push({ kind: highKind, price: high.h, index: candles.indexOf(high), reasons: [`Previous ${label} high`] });
    seeds.push({ kind: lowKind, price: low.l, index: candles.indexOf(low), reasons: [`Previous ${label} low`] });
  };
  addPreviousPeriod(86_400_000, "previous-day-high", "previous-day-low", "day");
  addPreviousPeriod(604_800_000, "previous-week-high", "previous-week-low", "week");

  const recent = candles.slice(-Math.min(200, candles.length));
  const averageVolume = recent.reduce((sum, item) => sum + item.v, 0) / recent.length;
  recent.forEach((item, offset) => {
    if (item.v > averageVolume * EXPLANATION_CONFIG.liquidity.volumeSpikeRatio) seeds.push({
      kind: "volume-cluster", price: (item.h + item.l + item.c) / 3,
      index: candles.length - recent.length + offset,
      reasons: [`Volume spike ${(item.v / averageVolume).toFixed(1)}× above local mean`],
    });
  });
  const rangeSample = candles.slice(-Math.min(120, candles.length));
  const rangeHigh = rangeSample.reduce((best, item) => item.h > best.h ? item : best);
  const rangeLow = rangeSample.reduce((best, item) => item.l < best.l ? item : best);
  seeds.push({ kind: "range-boundary", price: rangeHigh.h, index: candles.indexOf(rangeHigh), reasons: ["Upper boundary of the configured medium-term range"] });
  seeds.push({ kind: "range-boundary", price: rangeLow.l, index: candles.indexOf(rangeLow), reasons: ["Lower boundary of the configured medium-term range"] });
  for (let index = Math.max(20, candles.length - 500); index < candles.length; index += 20) {
    const block = candles.slice(index - 20, index);
    const high = Math.max(...block.map((item) => item.h));
    const low = Math.min(...block.map((item) => item.l));
    const blockAtr = atr(block).at(-1) || 0;
    if (high - low <= blockAtr * EXPLANATION_CONFIG.liquidity.compressionAtrWidth) seeds.push({
      kind: "consolidation", price: (high + low) / 2, index: index - 1,
      reasons: ["Twenty-candle compression area", `Range ${(high / low - 1) * 100 < 1 ? "below 1%" : "contained relative to ATR"}`],
    });
  }

  if (market) {
    const sides = [...market.orderbook.b, ...market.orderbook.a].map(([price, size]) => [Number(price), Number(size)] as const).filter((row) => row.every(Number.isFinite));
    const mean = sides.reduce((sum, row) => sum + row[1], 0) / Math.max(1, sides.length);
    for (const [price, size] of sides.filter((row) => row[1] > mean * EXPLANATION_CONFIG.liquidity.orderbookClusterRatio).slice(0, 6)) seeds.push({
      kind: "orderbook-cluster", price, index: candles.length - 1,
      reasons: [`Visible order-book size ${(size / mean).toFixed(1)}× above snapshot mean`, "Ephemeral public order-book evidence"],
    });
    const liquidationSizes = market.liquidations.map((item) => Number(item.size)).filter(Number.isFinite);
    const liquidationMean = liquidationSizes.reduce((sum, value) => sum + value, 0) / Math.max(1, liquidationSizes.length);
    for (const item of market.liquidations.filter((entry) => Number(entry.size) >= liquidationMean).slice(0, 8)) seeds.push({
      kind: "liquidation-cluster", price: Number(item.price), index: candles.length - 1,
      reasons: ["Public Bybit liquidation event", `${item.side} liquidation size ${item.size}`],
    });
  }

  const uniqueSeeds = seeds.filter((seed, index, all) => !all.slice(0, index).some((prior) =>
    prior.kind === seed.kind && Math.abs(prior.index - seed.index) <= 1 && near(prior.price, seed.price, tolerance * 0.5),
  ));
  const highKinds: LiquidityKind[] = ["swing-high", "equal-highs", "previous-day-high", "previous-week-high"];
  const lowKinds: LiquidityKind[] = ["swing-low", "equal-lows", "previous-day-low", "previous-week-low"];

  return uniqueSeeds.map((seed): LiquidityLevel => {
    const after = candles.slice(seed.index + 1);
    const touchTimestamps = after.filter((item) => item.l <= seed.price + tolerance && item.h >= seed.price - tolerance).map((item) => item.t);
    const touches = touchTimestamps.length;
    const isHigh = highKinds.includes(seed.kind) || (!lowKinds.includes(seed.kind) && seed.price >= current.c);
    const sweepTimestamps = after.filter((item) => isHigh
      ? item.h > seed.price + tolerance && item.c < seed.price
      : item.l < seed.price - tolerance && item.c > seed.price).map((item) => item.t);
    const sweeps = sweepTimestamps.length;
    const invalidatingCandles = after.filter((item) => isHigh ? item.c > seed.price + tolerance * 2 : item.c < seed.price - tolerance * 2);
    const invalidating = invalidatingCandles.length;
    const status: LevelStatus = invalidating >= 3 ? "consumed" : invalidating > 0 ? "invalidated" : sweeps > 0 ? "swept" : touches >= 4 ? "weakened" : touches > 0 ? "tested" : "active";
    const ageCandles = candles.length - 1 - seed.index;
    const distancePercent = Math.abs(seed.price / current.c - 1) * 100;
    const recency = Math.max(0, 45 - Math.log10(ageCandles + 1) * 18);
    const relevance = Math.round(Math.max(0, Math.min(100,
      recency + Math.min(25, (seed.confirmations || 1) * 7) + Math.min(15, sweeps * 5) +
      (status === "active" ? 12 : status === "swept" ? 10 : status === "tested" ? 6 : status === "weakened" ? 0 : -15),
    )));
    const strength = Math.round(Math.max(0, Math.min(100,
      25 + Math.min(25, (seed.confirmations || 1) * 8) + Math.min(20, touches * 4) + Math.min(15, sweeps * 5) + Math.max(0, 15 - ageCandles / 20) - (invalidating * 20),
    )));
    return {
      id: `${sourceTimeframe}:${seed.kind}:${candles[seed.index]?.t || current.t}:${seed.price.toFixed(8)}`,
      label: seed.kind.replaceAll("-", " "), hypothesis: seed.kind === "orderbook-cluster" ? "probable liquidity cluster" : "estimated liquidity",
      kind: seed.kind, price: seed.price, zoneLow: seed.price - tolerance, zoneHigh: seed.price + tolerance,
      side: seed.price > current.c + tolerance ? "above" : seed.price < current.c - tolerance ? "below" : "at-price",
      strength, timestamp: candles[seed.index]?.t || current.t,
      ageCandles, ageMs: current.t - (candles[seed.index]?.t || current.t), sourceTimeframe,
      confirmations: seed.confirmations || 1, touches, sweeps, touchTimestamps, sweepTimestamps,
      invalidatedAt: invalidatingCandles[0]?.t || null, distancePercent, relevance, status,
      reasons: [
        ...seed.reasons,
        ...(market && Math.abs(Number(market.ticker.fundingRate || 0)) >= 0.0001 ? [`Funding ${(Number(market.ticker.fundingRate) * 100).toFixed(3)}% adds positioning context`] : []),
        ...(market && market.oi.length > 1 ? [`Open interest tracked at ${market.oi[0].openInterest}`] : []),
        `${distancePercent.toFixed(2)}% from current price`, `${touches} touches · ${sweeps} sweeps`, `strength ${strength}/100`,
        ...(sweeps ? ["Price closed back through the level after sweep; reaction confirmed"] : []),
      ],
    };
  }).filter((level) => level.relevance >= EXPLANATION_CONFIG.liquidity.minimumRelevance)
    .sort((a, b) => b.relevance - a.relevance || a.distancePercent - b.distancePercent)
    .slice(0, maximum);
}

export type TimeframeDirection = "bullish" | "bearish" | "range";

export function timeframeDirection(candles: Candle[]): TimeframeDirection {
  if (candles.length < 60) return "range";
  const closes = candles.map((item) => item.c);
  const fast = ema(closes, 20).at(-1)!;
  const slowSeries = ema(closes, 50);
  const slow = slowSeries.at(-1)!;
  const slope = slow - slowSeries.at(-6)!;
  return fast > slow && slope > 0 ? "bullish" : fast < slow && slope < 0 ? "bearish" : "range";
}
