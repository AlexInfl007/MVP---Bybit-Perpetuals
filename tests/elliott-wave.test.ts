import test from "node:test";
import assert from "node:assert/strict";
import { analyzeElliottWaves, detectElliottPivots, evaluateElliottImpulse, type ElliottPivot } from "../src/lib/elliott-wave.ts";
import type { Candle } from "../src/lib/market.ts";

const pivot = (index: number, price: number, type: "HIGH" | "LOW"): ElliottPivot => ({
  index,
  price,
  type,
  time: index * 60_000,
  confirmedAt: (index + 3) * 60_000,
});

test("Elliott impulse accepts a canonical bullish 0-5 structure and records Fibonacci ratios", () => {
  const result = evaluateElliottImpulse([
    pivot(0, 100, "LOW"), pivot(5, 110, "HIGH"), pivot(9, 104, "LOW"),
    pivot(16, 120, "HIGH"), pivot(21, 113, "LOW"), pivot(27, 126, "HIGH"),
  ]);
  assert.ok(result);
  assert.equal(result.direction, "BULLISH");
  assert.deepEqual(result.points.map((point) => point.label), ["0", "1", "2", "3", "4", "5"]);
  assert.equal(result.ratios.wave2, 0.6);
  assert.equal(result.ratios.wave3, 1.6);
  assert.equal(result.variant, "STANDARD_IMPULSE");
  assert.ok(result.confidence >= 64);
});

test("Elliott impulse accepts only a bounded truncated fifth after a strong third wave", () => {
  const truncated = evaluateElliottImpulse([
    pivot(0, 100, "LOW"), pivot(5, 110, "HIGH"), pivot(9, 104, "LOW"),
    pivot(16, 125, "HIGH"), pivot(21, 114, "LOW"), pivot(27, 123, "HIGH"),
  ]);
  const excessiveFailure = evaluateElliottImpulse([
    pivot(0, 100, "LOW"), pivot(5, 110, "HIGH"), pivot(9, 104, "LOW"),
    pivot(16, 125, "HIGH"), pivot(21, 114, "LOW"), pivot(27, 116, "HIGH"),
  ]);
  assert.ok(truncated);
  assert.equal(truncated.variant, "TRUNCATED_FIFTH_CANDIDATE");
  assert.match(truncated.rules.at(-1)!, /truncation candidate/);
  assert.equal(excessiveFailure, null);
});

test("Elliott impulse rejects wave 2 origin breaks and wave 4 overlap", () => {
  const originBreak = evaluateElliottImpulse([
    pivot(0, 100, "LOW"), pivot(5, 110, "HIGH"), pivot(9, 99, "LOW"),
    pivot(16, 120, "HIGH"), pivot(21, 113, "LOW"), pivot(27, 126, "HIGH"),
  ]);
  const overlap = evaluateElliottImpulse([
    pivot(0, 100, "LOW"), pivot(5, 110, "HIGH"), pivot(9, 104, "LOW"),
    pivot(16, 120, "HIGH"), pivot(21, 109, "LOW"), pivot(27, 126, "HIGH"),
  ]);
  assert.equal(originBreak, null);
  assert.equal(overlap, null);
});

function candlesFromPrices(prices: number[]): Candle[] {
  return prices.map((price, index) => {
    const open = index ? prices[index - 1] : price;
    return { t: index * 60_000, o: open, h: Math.max(open, price) + .08, l: Math.min(open, price) - .08, c: price, v: 100 + index, turnover: (100 + index) * price };
  });
}

function interpolate(anchors: number[], barsPerLeg: number) {
  const values: number[] = [];
  for (let index = 0; index < anchors.length - 1; index += 1) {
    const from = anchors[index], to = anchors[index + 1];
    for (let step = 0; step < barsPerLeg; step += 1) values.push(from + (to - from) * step / barsPerLeg);
  }
  values.push(anchors.at(-1)!);
  return values;
}

test("confirmed pivots are causal and a completed historical impulse creates an uncertain ABC projection", () => {
  const prices = interpolate([104, 100, 110, 104, 120, 113, 126, 122], 6);
  const candles = candlesFromPrices(prices);
  const pivots = detectElliottPivots(candles, { pivotRadius: 2, minimumAtrMove: .25 });
  assert.ok(pivots.length >= 6);
  assert.ok(pivots.every((item) => item.confirmedAt > item.time));
  const first = pivots[0];
  const beforeConfirmation = detectElliottPivots(candles.slice(0, first.index + 2), { pivotRadius: 2, minimumAtrMove: .25 });
  assert.equal(beforeConfirmation.some((item) => item.time === first.time), false);
  const analysis = analyzeElliottWaves(candles, { pivotRadius: 2, minimumAtrMove: .25 });
  assert.ok(analysis.patterns.length >= 1);
  assert.equal(analysis.patterns.at(-1)?.status, "IMPULSE_COMPLETE");
  assert.equal(analysis.projection?.source, "POST_IMPULSE_CORRECTION");
  assert.deepEqual(analysis.projection?.points.map((point) => point.label), ["A?", "B?", "C?"]);
  assert.ok(analysis.projection?.points.every((point) => point.priceLow <= point.price && point.price <= point.priceHigh));
  assert.ok((analysis.projection?.confidence ?? 100) < analysis.patterns.at(-1)!.confidence);
});

test("confirmed A and B pivots are preserved and only the remaining C target zone is projected", () => {
  const prices = interpolate([104, 100, 110, 104, 120, 113, 126, 118, 123, 121], 6);
  const analysis = analyzeElliottWaves(candlesFromPrices(prices), { pivotRadius: 2, minimumAtrMove: .25 });
  assert.equal(analysis.projection?.source, "POST_IMPULSE_CORRECTION");
  assert.deepEqual(analysis.projection?.confirmedPoints.map((point) => point.label), ["A", "B"]);
  assert.deepEqual(analysis.projection?.points.map((point) => point.label), ["C?"]);
  assert.ok(analysis.projection!.points[0].priceHigh > analysis.projection!.points[0].priceLow);
});
