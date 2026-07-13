import test from "node:test";
import assert from "node:assert/strict";
import { atr, detectCandidate, ema, materializeExecutionPlan, normalizeCandles, type Candle, type RawCandle } from "../src/lib/market.ts";
import { calculateMetrics, calculateRobustness, resolveTrade, runAdvancedBacktest, type BacktestTrade } from "../src/lib/backtest-engine.ts";
import { requireCandleList, requireList } from "../src/lib/bybit-client.ts";
import { reconcileSignals, type StoredSignal } from "../src/lib/signal-store.ts";
import { resolveHistoryLimit } from "../src/lib/historical-data.ts";
import { detectLiquidityLevels } from "../src/lib/liquidity-analysis.ts";
import { buildMultiTimeframeAnalysis } from "../src/lib/multi-timeframe.ts";
import { DATA_WINDOWS } from "../src/lib/strategy-config.ts";
import { evaluateProfitability } from "../src/lib/strategy-validation.ts";
import { detectMarketStructure, explainMarket } from "../src/lib/market-explanation.ts";
import { buildCandleDecisionSnapshot } from "../src/lib/candle-decision.ts";
import type { Market } from "../src/lib/market.ts";

const step = 900_000;
const raw = (t: number, o: number, h: number, l: number, c: number, v = 10): RawCandle =>
  [String(t), String(o), String(h), String(l), String(c), String(v), String(v * c)];

function baseCandles(count = 90): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const o = 100 + index * 0.05;
    return { t: index * step, o, h: o + 0.14, l: o - 0.1, c: o + 0.06, v: 100 };
  });
}

function downCandles(count = 90): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const o = 110 - index * 0.05;
    return { t: index * step, o, h: o + 0.1, l: o - 0.14, c: o - 0.06, v: 100 };
  });
}

function testMarket(candles: Candle[]): Market {
  const last = candles.at(-1)!;
  return {
    source: "test",
    receivedAt: last.t + step,
    symbol: "BTCUSDT",
    interval: "15",
    status: "live",
    degraded: [],
    klines: candles.map((item) => raw(item.t, item.o, item.h, item.l, item.c, item.v)),
    orderbook: { b: [[String(last.c - 0.1), "10"]], a: [[String(last.c + 0.1), "10"]], ts: last.t },
    ticker: { lastPrice: String(last.c), price24hPcnt: "0", turnover24h: "1000000", fundingRate: "0.0001", nextFundingTime: String(last.t + step), openInterest: "1000" },
    oi: [{ openInterest: "1000", timestamp: String(last.t) }, { openInterest: "995", timestamp: String(last.t - step) }],
    ratio: [],
    funding: [{ fundingRate: "0.0001", fundingRateTimestamp: String(last.t) }],
    trades: [{ execId: "1", price: String(last.c), size: "2", side: "Buy", time: String(last.t) }],
    liquidations: [],
    health: {},
  };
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
  assert.equal(reconcileSignals([base], "BTCUSDT", "15", 102, step, step, 12)[0].status, "TARGET_REACHED");
  assert.equal(reconcileSignals([base], "BTCUSDT", "15", 99, step, step, 12)[0].status, "STOPPED");
  assert.equal(reconcileSignals([base], "BTCUSDT", "15", 100, step * 13, step, 12)[0].status, "EXPIRED");
});

test("signal lifecycle handles short targets and stops symmetrically", () => {
  const short: StoredSignal = { id: "short", symbol: "BTCUSDT", interval: "15", direction: "SHORT", price: 100, stop: 101, target: 98, candleTime: 0, status: "ACTIVE" };
  assert.equal(reconcileSignals([short], "BTCUSDT", "15", 98, step, step, 12)[0].status, "TARGET_REACHED");
  assert.equal(reconcileSignals([short], "BTCUSDT", "15", 101, step, step, 12)[0].status, "STOPPED");
});

test("EMA and ATR produce known numeric values", () => {
  assert.deepEqual(ema([1, 2, 3], 3).map((value) => Number(value.toFixed(4))), [1, 1.5, 2.25]);
  const candles: Candle[] = [
    { t: 0, o: 9, h: 10, l: 8, c: 9, v: 1 },
    { t: 1, o: 9, h: 12, l: 9, c: 11, v: 1 },
  ];
  assert.deepEqual(atr(candles, 3).map((value) => Number(value.toFixed(4))), [2, 2.5]);
});

test("explainable score components contribute on the public 0-100 scale", () => {
  const candles = baseCandles(120);
  const explanation = explainMarket({ candles, market: testMarket(candles), levels: [] });
  assert.ok(explanation);
  const total = explanation.scoreComponents.reduce((sum, item) => sum + item.contribution, 0);
  const expected = explanation.scoreComponents.reduce((sum, item) => sum + item.score * item.weight, 0);
  assert.ok(total > 10 && total <= 100);
  assert.ok(Math.abs(total - expected) < 1e-9);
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
  const template = { setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG", regime: "TREND_UP", signalTime: 0, entryTime: 1, exitTime: 2, entry: 100, stop: 99, target: 102, costR: 0.1, outcome: "TARGET" } as const;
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

test("short setup detection and execution plan are symmetric and use an executable entry", () => {
  const candles = baseCandles();
  const index = 70;
  const priorHigh = Math.max(...candles.slice(index - 30, index).map((item) => item.h));
  candles[index] = { ...candles[index], o: priorHigh + 0.08, h: priorHigh + 0.2, l: priorHigh - 0.25, c: priorHigh - 0.1, v: 180 };
  const candidate = detectCandidate(candles, index);
  assert.equal(candidate?.setup, "LIQUIDITY_RECLAIM_SHORT");
  assert.equal(candidate?.direction, "SHORT");
  const plan = materializeExecutionPlan(candidate!, 105);
  assert.equal(plan?.entry, 105);
  assert.ok(plan!.stop > plan!.entry);
  assert.ok(plan!.target < plan!.entry);
  assert.equal(plan?.riskReward, 2);
});

test("short same-candle stop and target resolves conservatively as stop", () => {
  const result = resolveTrade([{ t: 1, o: 100, h: 102, l: 97, c: 98, v: 1 }], 100, 101, 98, 0.2, "SHORT");
  assert.deepEqual(result, { resultR: -1.2, outcome: "STOP", exitIndex: 0 });
});

test("profitability filter blocks weak evidence and admits only robust independent evidence", () => {
  const weak = runAdvancedBacktest("BTCUSDT", "15", baseCandles(600));
  assert.equal(evaluateProfitability(weak, 1).liveAllowed, false);

  const template: BacktestTrade = { setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG", regime: "TREND_UP", signalTime: 0, entryTime: 1, exitTime: 2, entry: 100, stop: 99, target: 102, costR: 0.1, resultR: 2, outcome: "TARGET" };
  const trades = Array.from({ length: 40 }, (_, index) => ({ ...template, signalTime: index * 3, resultR: index % 2 ? -0.5 : 2, outcome: index % 2 ? "STOP" as const : "TARGET" as const }));
  const metrics = calculateMetrics(trades);
  const segment = { ...metrics, from: 0, to: 100, tradeLog: trades };
  const robust = { ...weak, validation: segment, outOfSample: segment,
    walkForward: [0, 1, 2].map((index) => ({ trainFrom: index, trainTo: index + 1, testFrom: index + 1, testTo: index + 2, train: metrics, test: metrics })),
    robustness: { ...calculateRobustness(trades), sensitivity: Array.from({ length: 5 }, (_, index) => ({ scenario: `scenario-${index}`, trades: 40, expectancyR: 0.5, profitFactor: 2, maxDrawdownR: 3 })) },
  };
  const withoutPeers = evaluateProfitability(robust, 2);
  assert.equal(withoutPeers.liveAllowed, false);
  assert.ok(withoutPeers.gates.some((gate) => gate.gate === "cross-symbol-coverage" && !gate.passed));
  const peers = [
    { ...robust, symbol: "ETHUSDT", interval: "5" },
    { ...robust, symbol: "SOLUSDT", interval: "15" },
  ];
  const decision = evaluateProfitability(robust, 2, peers);
  assert.equal(decision.status, "WALK_FORWARD_PASSED");
  assert.equal(decision.liveAllowed, true);
  assert.ok(decision.gates.every((gate) => gate.passed));
});

test("market structure emits timestamped explainable movement states", () => {
  const candles = baseCandles(120);
  const events = detectMarketStructure(candles);
  assert.ok(events.some((event) => event.type === "IMPULSE"));
  assert.ok(events.every((event) => event.timestamp <= candles.at(-1)!.t));
  assert.ok(events.every((event) => event.explanation.length > 10));
});

test("candle decision snapshot is point-in-time and cannot see edited future candles", () => {
  const candles = baseCandles(120);
  const before = buildCandleDecisionSnapshot(candles, 80, "15");
  assert.ok(before);
  for (let index = 81; index < candles.length; index += 1)
    candles[index] = { ...candles[index], o: 5_000, h: 6_000, l: 4_000, c: 5_500, v: 1_000_000 };
  const after = buildCandleDecisionSnapshot(candles, 80, "15");
  assert.deepEqual(after, before);
  assert.equal(before!.relativeVolume, 1);
  assert.equal(before!.external.openInterest.status, "unavailable");
  assert.ok(before!.strategyConditions.some((gate) => gate.stage === "formation"));
});

test("candle decision snapshot exposes only timestamp-aligned derivative evidence", () => {
  const candles = baseCandles(90);
  const selected = candles[80];
  const market: Market = {
    source: "test", receivedAt: selected.t + step, symbol: "BTCUSDT", interval: "15", status: "live", degraded: [], klines: [],
    orderbook: { b: [], a: [], ts: selected.t + step },
    ticker: { lastPrice: String(selected.c), price24hPcnt: "0", turnover24h: "0", fundingRate: "0.0001", nextFundingTime: "0", openInterest: "101" },
    oi: [
      { openInterest: "101", timestamp: String(selected.t + step - 1) },
      { openInterest: "100", timestamp: String(selected.t + 1) },
    ],
    ratio: [], funding: [{ fundingRate: "0.0001", fundingRateTimestamp: String(selected.t) }],
    trades: [
      { execId: "b", price: String(selected.c), size: "3", side: "Buy", time: String(selected.t + 10) },
      { execId: "s", price: String(selected.c), size: "1", side: "Sell", time: String(selected.t + 20) },
    ],
    liquidations: [], health: {},
  };
  const snapshot = buildCandleDecisionSnapshot(candles, 80, "15", market)!;
  assert.equal(snapshot.external.openInterest.status, "available");
  assert.equal(snapshot.external.openInterest.value, "1.000%");
  assert.equal(snapshot.external.funding.value, "0.0100%");
  assert.equal(snapshot.external.orderFlow.value, "50.0%");
});

test("breakout retest setups are detected symmetrically after a prior closed break", () => {
  const long = baseCandles();
  const index = 75;
  const priorHigh = Math.max(...long.slice(index - 31, index - 1).map((item) => item.h));
  long[index - 1] = { ...long[index - 1], o: priorHigh - 0.03, l: priorHigh - 0.08, h: priorHigh + 0.25, c: priorHigh + 0.2, v: 180 };
  long[index] = { ...long[index], o: priorHigh + 0.01, l: priorHigh - 0.03, h: priorHigh + 0.13, c: priorHigh + 0.09, v: 100 };
  assert.equal(detectCandidate(long, index)?.setup, "BREAKOUT_RETEST_LONG");

  const short = downCandles();
  const priorLow = Math.min(...short.slice(index - 31, index - 1).map((item) => item.l));
  short[index - 1] = { ...short[index - 1], o: priorLow + 0.03, h: priorLow + 0.08, l: priorLow - 0.25, c: priorLow - 0.2, v: 180 };
  short[index] = { ...short[index], o: priorLow - 0.01, h: priorLow + 0.03, l: priorLow - 0.13, c: priorLow - 0.09, v: 100 };
  assert.equal(detectCandidate(short, index)?.setup, "BREAKOUT_RETEST_SHORT");
});

test("trend pullback setups require a trend-aligned EMA reaction", () => {
  const long = baseCandles();
  const index = 75;
  const longFast = ema(long.slice(0, index + 1).map((item) => item.c), 20)[index];
  long[index] = { ...long[index], o: longFast - 0.02, l: longFast - 0.08, h: longFast + 0.12, c: longFast + 0.07, v: 90 };
  assert.equal(detectCandidate(long, index)?.setup, "TREND_PULLBACK_LONG");

  const short = downCandles();
  const shortFast = ema(short.slice(0, index + 1).map((item) => item.c), 20)[index];
  short[index] = { ...short[index], o: shortFast + 0.02, h: shortFast + 0.08, l: shortFast - 0.12, c: shortFast - 0.07, v: 90 };
  assert.equal(detectCandidate(short, index)?.setup, "TREND_PULLBACK_SHORT");
});
