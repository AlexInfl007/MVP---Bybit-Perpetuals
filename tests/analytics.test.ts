import test from "node:test";
import assert from "node:assert/strict";
import { atr, detectCandidate, ema, normalizeCandles, type Candle, type RawCandle } from "../src/lib/market.ts";
import { calculateMetrics, resolveTrade, runAdvancedBacktest, type BacktestTrade } from "../src/lib/backtest-engine.ts";
import { requireCandleList, requireList } from "../src/lib/bybit-client.ts";
import { reconcileSignals, type StoredSignal } from "../src/lib/signal-store.ts";
import { resolveHistoryLimit } from "../src/lib/historical-data.ts";
import { detectLiquidityLevels } from "../src/lib/liquidity-analysis.ts";
import { buildMultiTimeframeAnalysis } from "../src/lib/multi-timeframe.ts";
import { DATA_WINDOWS } from "../src/lib/strategy-config.ts";

const step = 900_000;
const raw = (t: number, o: number, h: number, l: number, c: number, v = 10): RawCandle =>
  [String(t), String(o), String(h), String(l), String(c), String(v), String(v * c)];

function baseCandles(count = 90): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const o = 100 + index * 0.05;
    return { t: index * step, o, h: o + 0.14, l: o - 0.1, c: o + 0.06, v: 100 };
  });
}

test("normalization sorts, deduplicates, rejects invalid OHLC and removes the open candle", () => {
  const now = step * 5 + 10;
  const rows = [raw(step * 2, 2, 3, 1, 2.5), raw(step, 1, 2, 0.5, 1.5), raw(step, 1, 2, 0.5, 1.6), raw(step * 3, 2, 1, 3, 2), raw(step * 4, 3, 4, 2, 3), raw(step * 5, 3, 4, 2, 3)];
  const result = normalizeCandles(rows, "15", now, true);
  assert.deepEqual(result.candles.map((item) => item.t), [step, step * 2, step * 4]);
  assert.equal(result.duplicates, 1);
  assert.equal(result.invalid, 1);
  assert.equal(result.openCandles, 1);
  assert.equal(result.gaps, 1);
});

test("Bybit response validators reject malformed rows and preserve object lists", () => {
  assert.throws(() => requireCandleList({ list: [["1", "2"]] }), /schema mismatch/);
  assert.deepEqual(requireCandleList({ list: [raw(0, 1, 2, 0.5, 1.5)] }), [raw(0, 1, 2, 0.5, 1.5)]);
  assert.deepEqual(requireList({ list: [{ symbol: "BTCUSDT" }, null, []] }, "ticker"), [{ symbol: "BTCUSDT" }]);
});

test("signal lifecycle reconciles active, target, stop and expiry deterministically", () => {
  const base: StoredSignal = { id: "a", symbol: "BTCUSDT", interval: "15", price: 100, stop: 99, target: 102, candleTime: 0, status: "CONFIRMED" };
  assert.equal(reconcileSignals([base], "BTCUSDT", "15", 100.5, step, step, 12)[0].status, "ACTIVE");
  assert.equal(reconcileSignals([base], "BTCUSDT", "15", 102, step, step, 12)[0].status, "CLOSED");
  assert.equal(reconcileSignals([base], "BTCUSDT", "15", 99, step, step, 12)[0].status, "INVALIDATED");
  assert.equal(reconcileSignals([base], "BTCUSDT", "15", 100, step * 13, step, 12)[0].status, "EXPIRED");
});

test("EMA and ATR produce known numeric values", () => {
  assert.deepEqual(ema([1, 2, 3], 3).map((value) => Number(value.toFixed(4))), [1, 1.5, 2.25]);
  const candles: Candle[] = [
    { t: 0, o: 9, h: 10, l: 8, c: 9, v: 1 },
    { t: 1, o: 9, h: 12, l: 9, c: 11, v: 1 },
  ];
  assert.deepEqual(atr(candles, 3).map((value) => Number(value.toFixed(4))), [2, 2.5]);
});

test("liquidity reclaim and momentum breakout detectors use only data through the signal index", () => {
  const reclaim = baseCandles();
  const index = 70;
  const priorLow = Math.min(...reclaim.slice(index - 30, index).map((item) => item.l));
  reclaim[index] = { ...reclaim[index], o: 103.4, l: priorLow - 0.05, h: 103.8, c: 103.65, v: 170 };
  const beforeFutureEdit = detectCandidate(reclaim, index);
  assert.equal(beforeFutureEdit?.setup, "LIQUIDITY_RECLAIM_LONG");
  reclaim[index + 1] = { ...reclaim[index + 1], o: 9_999, h: 10_000, l: 1, c: 5_000, v: 1_000_000 };
  assert.deepEqual(detectCandidate(reclaim, index), beforeFutureEdit);

  const breakout = baseCandles();
  const priorHigh = Math.max(...breakout.slice(index - 30, index).map((item) => item.h));
  breakout[index] = { ...breakout[index], o: priorHigh - 0.02, l: priorHigh - 0.08, h: priorHigh + 0.25, c: priorHigh + 0.2, v: 180 };
  assert.equal(detectCandidate(breakout, index)?.setup, "MOMENTUM_BREAKOUT_LONG");
});

test("same-candle stop and target resolves conservatively as stop and includes costs", () => {
  const result = resolveTrade([{ t: 1, o: 100, h: 103, l: 98, c: 102, v: 1 }], 100, 99, 102, 0.2);
  assert.deepEqual(result, { resultR: -1.2, outcome: "STOP", exitIndex: 0 });
});

test("expectancy, profit factor and drawdown are numerically correct", () => {
  const template = { setup: "LIQUIDITY_RECLAIM_LONG", regime: "TREND_UP", signalTime: 0, entryTime: 1, exitTime: 2, entry: 100, stop: 99, target: 102, outcome: "TARGET" } as const;
  const trades: BacktestTrade[] = [2, -1, -1, 2].map((resultR, index) => ({ ...template, signalTime: index * 3, resultR, outcome: resultR > 0 ? "TARGET" : "STOP" }));
  const result = calculateMetrics(trades);
  assert.equal(result.expectancyR, 0.5);
  assert.equal(result.profitFactor, 2);
  assert.equal(result.maxDrawdownR, 2);
  assert.equal(result.winRate, 50);
});

test("backtest exposes immutable 60/20/20 partitions and walk-forward folds", () => {
  const result = runAdvancedBacktest("BTCUSDT", "15", baseCandles(600));
  assert.deepEqual(result.methodology, { trainPercent: 60, validationPercent: 20, testPercent: 20, strategyVersion: "2.0.0", parameterVersion: "2026-07-13" });
  assert.equal(result.validation.from, 360 * step);
  assert.equal(result.outOfSample.from, 480 * step);
  assert.equal(result.walkForward.length, 3);
  for (const trade of [...result.train.tradeLog, ...result.validation.tradeLog, ...result.outOfSample.tradeLog])
    assert.ok(trade.entryTime > trade.signalTime);
});

test("history purposes enforce separate configurable client and backtest bounds", () => {
  assert.equal(resolveHistoryLimit("visible", 50_000), DATA_WINDOWS.visiblePage);
  assert.equal(resolveHistoryLimit("live-local"), DATA_WINDOWS.liveLocal);
  assert.equal(resolveHistoryLimit("live-medium"), DATA_WINDOWS.liveMedium);
  assert.equal(resolveHistoryLimit("live-macro"), DATA_WINDOWS.liveMacro);
  assert.equal(resolveHistoryLimit("backtest"), 30_000);
  assert.equal(resolveHistoryLimit("backtest", 99_000), 50_000);
});

test("liquidity hypotheses expose provenance, age, interaction state and reasons", () => {
  const candles = baseCandles(120);
  candles[80] = { ...candles[80], h: 110, c: 104, v: 500 };
  candles[84] = { ...candles[84], h: 110.02, c: 104.2, v: 500 };
  const levels = detectLiquidityLevels(candles, "15", null, 20);
  assert.ok(levels.length > 0);
  const level = levels[0];
  assert.equal(level.sourceTimeframe, "15");
  assert.ok(level.timestamp >= 0 && level.ageCandles >= 0 && level.ageMs >= 0);
  assert.ok(["active", "tested", "weakened", "invalidated", "consumed"].includes(level.status));
  assert.ok(level.reasons.length >= 2);
  assert.match(level.hypothesis, /liquidity/);
});

test("multi-timeframe analysis returns honest no valid setup instead of unbounded search", () => {
  const datasets = new Map([
    ["240" as const, baseCandles(100)],
    ["60" as const, baseCandles(100)],
    ["15" as const, baseCandles(100)],
    ["5" as const, baseCandles(100)],
  ]);
  const result = buildMultiTimeframeAnalysis("15", datasets);
  assert.equal(result.allowed, false);
  assert.equal(result.verdict, "no valid setup");
  assert.ok(result.reasons.some((reason) => reason.includes("closed candles")));
  assert.deepEqual(result.summaries.map((item) => item.timeframe), ["240", "60", "15", "5"]);
});
