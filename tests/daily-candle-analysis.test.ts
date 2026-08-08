import test from "node:test";
import assert from "node:assert/strict";
import { analyzeClosedDailyCandles, applyDailyLivePrice, DAILY_INTERVAL_MS } from "../src/lib/daily-candle-analysis.ts";
import { INTERVAL_MS, isSupportedInterval } from "../src/lib/strategy-config.ts";
import type { Candle } from "../src/lib/market.ts";

function trend(direction: "up" | "down", count = 80): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const base = direction === "up" ? 100 + index : 200 - index;
    const close = direction === "up" ? base + .6 : base - .6;
    return {
      t: index * DAILY_INTERVAL_MS,
      o: base,
      h: Math.max(base, close) + .3,
      l: Math.min(base, close) - .3,
      c: close,
      v: index === count - 1 ? 200 : 100,
      turnover: 10_000,
    };
  });
}

test("daily interval is supported and an unfinished UTC day never changes the closed-candle analysis", () => {
  assert.equal(isSupportedInterval("D"), true);
  assert.equal(INTERVAL_MS.D, DAILY_INTERVAL_MS);
  const closed = trend("up");
  const openDaily: Candle = {
    t: closed.length * DAILY_INTERVAL_MS, o: 180, h: 181, l: 80, c: 85, v: 10_000, turnover: 1_000_000,
  };
  const now = openDaily.t + DAILY_INTERVAL_MS / 2;
  const baseline = analyzeClosedDailyCandles(closed, 179, now);
  const withOpen = analyzeClosedDailyCandles([...closed, openDaily], 179, now);
  assert.equal(withOpen.closedCandle?.t, closed.at(-1)?.t);
  assert.equal(withOpen.bias, baseline.bias);
  assert.equal(withOpen.quality, baseline.quality);
  assert.equal(withOpen.plan?.entry, baseline.plan?.entry);
});

test("a strong closed daily breakout creates a conditional retest plan with immutable risk levels", () => {
  const candles = trend("up");
  const now = candles.length * DAILY_INTERVAL_MS + DAILY_INTERVAL_MS / 2;
  const analysis = analyzeClosedDailyCandles(candles, candles.at(-1)!.c, now);
  assert.equal(analysis.status, "READY");
  assert.equal(analysis.bias, "BULLISH");
  assert.equal(analysis.pattern, "BULLISH_BREAKOUT");
  assert.ok(analysis.quality >= 65);
  assert.equal(analysis.plan?.direction, "LONG");
  assert.equal(analysis.plan?.method, "RETEST_LEVEL");
  assert.ok(analysis.plan!.stop < analysis.plan!.entry);
  assert.ok(analysis.plan!.target > analysis.plan!.entry);
  assert.equal(analysis.plan?.riskReward, 2);
});

test("daily short plan is symmetric and live invalidation suppresses the entry scenario", () => {
  const candles = trend("down");
  const now = candles.length * DAILY_INTERVAL_MS + DAILY_INTERVAL_MS / 2;
  const first = analyzeClosedDailyCandles(candles, candles.at(-1)!.c, now);
  assert.equal(first.bias, "BEARISH");
  assert.equal(first.plan?.direction, "SHORT");
  const invalidated = applyDailyLivePrice(first, first.plan!.stop + 1);
  assert.equal(invalidated.plan?.status, "INVALIDATED");
  assert.equal(invalidated.plan?.entry, first.plan?.entry);
  assert.equal(invalidated.plan?.stop, first.plan?.stop);
  assert.equal(invalidated.plan?.target, first.plan?.target);
});

test("an indecisive daily candle produces no trade entry", () => {
  const candles = Array.from({ length: 80 }, (_, index): Candle => ({
    t: index * DAILY_INTERVAL_MS, o: 100, h: 100.5, l: 99.5,
    c: 100, v: 100, turnover: 10_000,
  }));
  const now = candles.length * DAILY_INTERVAL_MS + DAILY_INTERVAL_MS / 2;
  const analysis = analyzeClosedDailyCandles(candles, 100, now);
  assert.equal(analysis.bias, "NEUTRAL");
  assert.equal(analysis.forecast, "BALANCED_WAIT");
  assert.equal(analysis.plan, null);
});
