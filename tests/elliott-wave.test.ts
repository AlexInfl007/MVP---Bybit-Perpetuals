import test from "node:test";
import assert from "node:assert/strict";
import { analyzeElliottWaves, applyElliottLiveCandle, detectElliottPivots, evaluateElliottImpulse, type ElliottPivot } from "../src/lib/elliott-wave.ts";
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

test("confirmed pivots are causal and a completed impulse projects only the next uncertain A wave", () => {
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
  assert.deepEqual(analysis.projection?.points.map((point) => point.label), ["A?"]);
  assert.equal(analysis.marketStage, "CORRECTION_A_DEVELOPING");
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

test("a historical Elliott count does not appear before its final pivot is causally confirmed", () => {
  const candles = candlesFromPrices(interpolate([104, 100, 110, 104, 120, 113, 126, 122], 8));
  const options = { pivotRadius: 2, minimumAtrMove: .25 };
  const complete = analyzeElliottWaves(candles, options);
  const pattern = complete.patterns.at(-1);
  assert.ok(pattern);
  const beforeConfirmation = analyzeElliottWaves(candles.filter((candle) => candle.t < pattern.confirmationTime), options);
  assert.equal(beforeConfirmation.patterns.some((candidate) => candidate.id === pattern.id), false);
});

test("live price invalidates an impossible scenario and a reached target waits for pivot confirmation", () => {
  const candles = candlesFromPrices(interpolate([104, 100, 110, 104, 120, 113, 126, 122], 6));
  const analysis = analyzeElliottWaves(candles, { pivotRadius: 2, minimumAtrMove: .25 });
  const projection = analysis.projection;
  assert.ok(projection);
  const lastTime = candles.at(-1)!.t;
  const targetLive: Candle = {
    t: lastTime + 60_000, o: 122, h: projection.points[0].priceHigh + .1,
    l: projection.points[0].priceLow - .1, c: projection.points[0].price, v: 100, turnover: 12_000,
  };
  const reached = applyElliottLiveCandle(analysis, targetLive);
  assert.equal(reached.scenarioState, "TARGET_ZONE_REACHED");
  assert.equal(reached.projection?.anchorTime, targetLive.t);

  const invalidLive: Candle = {
    ...targetLive, l: projection.invalidationPrice - .1, c: projection.invalidationPrice - .05,
  };
  const invalidated = applyElliottLiveCandle(analysis, invalidLive);
  assert.equal(invalidated.status, "SCENARIO_INVALIDATED");
  assert.equal(invalidated.scenarioState, "INVALIDATED");
  assert.equal(invalidated.patterns, analysis.patterns);
});

test("developing waves use stage-specific invalidation instead of one distant origin level", () => {
  const options = { pivotRadius: 2, minimumAtrMove: .25 };
  const wave3 = analyzeElliottWaves(candlesFromPrices(interpolate([104, 100, 110, 104, 107], 10)), options);
  assert.equal(wave3.projection?.points[0].label, "3?");
  assert.equal(wave3.projection?.invalidationPrice, wave3.developing?.points[0].price);

  const wave4 = analyzeElliottWaves(candlesFromPrices(interpolate([104, 100, 110, 104, 120, 117], 10)), options);
  assert.equal(wave4.projection?.points[0].label, "4?");
  assert.equal(wave4.projection?.invalidationPrice, wave4.developing?.points[1].price);

  const wave5 = analyzeElliottWaves(candlesFromPrices(interpolate([104, 100, 110, 104, 120, 113, 116], 8)), options);
  assert.equal(wave5.projection?.points[0].label, "5?");
  assert.equal(wave5.projection?.invalidationPrice, wave5.developing?.points[4].price);
});
