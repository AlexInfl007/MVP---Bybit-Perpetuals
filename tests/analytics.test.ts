import test from "node:test";
import assert from "node:assert/strict";
import { atr, detectCandidate, ema, evaluateCriticalMarketHealth, materializeExecutionPlan, normalizeCandles, SETUP_IDS, STRATEGY_CATALOG, type Candle, type RawCandle } from "../src/lib/market.ts";
import { calculateFundingCostR, calculateMetrics, calculateRobustness, resolveTrade, runAdvancedBacktest, type BacktestTrade } from "../src/lib/backtest-engine.ts";
import { fetchBybit, requireCandleList, requireList, requireOpenInterest, requireTicker } from "../src/lib/bybit-client.ts";
import { reconcileSignals, type StoredSignal } from "../src/lib/signal-store.ts";
import { assessHistoryQuality, resolveHistoryLimit, validateHistoryQuality } from "../src/lib/historical-data.ts";
import { detectLiquidityLevels } from "../src/lib/liquidity-analysis.ts";
import { buildMultiTimeframeAnalysis } from "../src/lib/multi-timeframe.ts";
import { evaluateHistoricalMtf } from "../src/lib/historical-mtf.ts";
import { DATA_WINDOWS } from "../src/lib/strategy-config.ts";
import { evaluateProfitability } from "../src/lib/strategy-validation.ts";
import { detectMarketStructure, explainMarket } from "../src/lib/market-explanation.ts";
import { buildCandleDecisionSnapshot } from "../src/lib/candle-decision.ts";
import { fetchHistoricalFunding } from "../src/lib/historical-funding.ts";
import { fetchHistoricalMarkPrices } from "../src/lib/historical-mark-price.ts";
import { alignMarkerTime, buildChartAnnotationMarkers } from "../src/lib/chart-annotations.ts";
import { deriveDataHealthRows, getMarketSourceTimestamp } from "../src/lib/data-health.ts";
import { assembleMarketSnapshot } from "../src/lib/market-route.ts";
import { assessScannerData, finalizeScannerRows, selectScannerValidation, summarizeScannerDiagnostics } from "../src/lib/scanner-route.ts";
import { parseBybitStreamMessage } from "../src/lib/bybit-stream.ts";
import { OrderFlowEngine, backtestOrderFlowBars } from "../src/lib/order-flow-engine.ts";
import { mergeMarketSnapshots } from "../src/lib/market-state.ts";
import { validateHistoryCacheEntry } from "../src/lib/history-cache.ts";
import { analyzeMarketRegime } from "../src/lib/market-regime.ts";
import { buildMarketFeatures } from "../src/lib/feature-engine.ts";
import type { Market } from "../src/lib/market.ts";
import { conservativeCryptoCorrelationGroup, evaluateRisk, type RiskRequest } from "../src/lib/risk-engine.ts";
import { calculatePaperMetrics, createPaperTrade, evaluateDegradation, qualifyPaperTrading, reconcilePaperTrade, type PaperBacktestReference, type PaperTrade } from "../src/lib/paper-trading.ts";
import { canTransitionStrategy, deriveStrategyLifecycle } from "../src/lib/strategy-lifecycle.ts";
import { evaluateLiveProfitabilityFilter, type ProfitabilityFilterInput, type ProfitabilityFilterGateId } from "../src/lib/profitability-filter.ts";
import { calculateHistoricalSignalStats, collectHistoricalSignalOpportunities } from "../src/lib/historical-signals.ts";
import type { SetupEligibility } from "../src/lib/strategy-validation.ts";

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
    health: {
      klines: { status: "live", updatedAt: last.t + step },
      ticker: { status: "live", updatedAt: last.t + step },
    },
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

test("normalization rejects candles that are not aligned to the requested timeframe", () => {
  const result = normalizeCandles([raw(step + 1, 1, 2, 0.5, 1.5), raw(step * 2, 2, 3, 1, 2.5)], "15", step * 4, true);
  assert.equal(result.invalid, 1);
  assert.deepEqual(result.candles.map((candle) => candle.t), [step * 2]);
});

test("Bybit response validators reject malformed rows and preserve object lists", () => {
  assert.throws(() => requireCandleList({ list: [["1", "2"]] }), /schema mismatch/);
  assert.deepEqual(requireCandleList({ list: [raw(step, 1, 2, 0.5, 1.5)] }), [raw(step, 1, 2, 0.5, 1.5)]);
  assert.deepEqual(requireList({ list: [{ symbol: "BTCUSDT" }, null, []] }, "ticker"), [{ symbol: "BTCUSDT" }]);
  const ticker = { symbol: "BTCUSDT", lastPrice: "100", price24hPcnt: "0.01", turnover24h: "1000", fundingRate: "0.0001", nextFundingTime: String(step * 2), openInterest: "10" };
  assert.equal(requireTicker({ list: [ticker] }, "BTCUSDT").lastPrice, "100");
  assert.throws(() => requireTicker({ list: [{ ...ticker, symbol: "ETHUSDT" }] }, "BTCUSDT"), /symbol mismatch/);
  assert.deepEqual(requireOpenInterest({ symbol: "BTCUSDT", list: [{ openInterest: "10", timestamp: String(step) }] }, "BTCUSDT"), [{ openInterest: "10", timestamp: String(step) }]);
  assert.throws(() => requireOpenInterest({ symbol: "ETHUSDT", list: [{ openInterest: "10", timestamp: String(step) }] }, "BTCUSDT"), /symbol mismatch/);
});

test("superseded Bybit requests abort before touching the network", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => fetchBybit("time", 3, controller.signal), (error: unknown) => error instanceof Error && error.name === "AbortError");
});

test("WebSocket parser rejects cross-symbol and malformed payloads", () => {
  const receivedAt = step * 3;
  assert.equal(parseBybitStreamMessage({ topic: "tickers.ETHUSDT", data: { lastPrice: "100" } }, "BTCUSDT", "15", receivedAt), null);
  assert.equal(parseBybitStreamMessage({ topic: "kline.15.BTCUSDT", data: [{ start: step, open: "100", high: "99", low: "98", close: "100", volume: "1" }] }, "BTCUSDT", "15", receivedAt), null);
  const update = parseBybitStreamMessage({ topic: "kline.15.BTCUSDT", data: [{ start: step, open: "100", high: "102", low: "99", close: "101", volume: "2", turnover: "201", confirm: true }] }, "BTCUSDT", "15", receivedAt);
  assert.equal(update?.type, "kline");
  assert.equal(update?.type === "kline" ? update.confirmed : false, true);
});

test("WebSocket parser preserves taker-side public trades and order-book sequencing", () => {
  const trade = parseBybitStreamMessage({ topic: "publicTrade.BTCUSDT", data: [{ T: step, s: "BTCUSDT", S: "Buy", v: "2.5", p: "101", i: "trade-1", seq: 77 }] }, "BTCUSDT", "15", step + 20);
  assert.equal(trade?.type, "public-trade");
  assert.deepEqual(trade?.type === "public-trade" ? trade.items[0] : null, { id: "trade-1", price: "101", size: "2.5", notional: 252.5, side: "Buy", time: String(step), sequence: 77, blockTrade: false });
  const book = parseBybitStreamMessage({ topic: "orderbook.50.BTCUSDT", type: "snapshot", cts: step - 5, data: { u: 10, seq: 20, b: [["100", "4"]], a: [["101", "3"]] } }, "BTCUSDT", "15", step);
  assert.equal(book?.type, "orderbook-update");
  assert.equal(book?.type === "orderbook-update" ? book.updateId : null, 10);
  assert.equal(book?.type === "orderbook-update" ? book.engineTimestamp : null, step - 5);
});

test("AOFP fails closed on incomplete data and freezes finalized bars", () => {
  const engine = new OrderFlowEngine("BTCUSDT", 60_000);
  engine.ingestTrade({ id: "one", symbol: "BTCUSDT", timestamp: 1_000, price: 100, size: 1, side: "Buy", sequence: 1 }, 1_010);
  engine.snapshot(61_000);
  const first = engine.snapshot()[0];
  assert.equal(first.state, "INSUFFICIENT_DATA");
  assert.equal(first.score, null);
  engine.ingestTrade({ id: "late", symbol: "BTCUSDT", timestamp: 2_000, price: 999, size: 100, side: "Sell", sequence: 2 });
  assert.deepEqual(engine.snapshot()[0], first);
});

test("AOFP scores complete taker flow on a bounded scale", () => {
  const engine = new OrderFlowEngine("BTCUSDT", 60_000);
  for (let index = 0; index < 24; index += 1)
    engine.ingestTrade({ id: String(index), symbol: "BTCUSDT", timestamp: 1_000 + index * 100, price: 100 + index * 0.01, size: 1, side: index < 20 ? "Buy" : "Sell", sequence: index });
  for (let index = 0; index < 3; index += 1)
    engine.ingestBook({ timestamp: 2_000 + index * 100, bids: [[100, 20]], asks: [[101, 5]], updateId: index + 1, sequence: index + 1, engineTimestamp: null });
  const bar = engine.snapshot(61_000)[0];
  assert.ok(bar.score !== null && bar.score >= -100 && bar.score <= 100);
  assert.ok(bar.confidence > 0 && bar.confidence <= 100);
  assert.equal(bar.takerBuyVolume, 20);
  assert.equal(bar.takerSellVolume, 4);
});

test("AOFP backtest refuses insufficient microstructure history instead of using OHLCV proxies", () => {
  const report = backtestOrderFlowBars([], 10);
  assert.equal(report.status, "INSUFFICIENT_MICROSTRUCTURE_HISTORY");
  assert.equal(report.directionalAccuracy, null);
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
  assert.ok(explanation.states);
  assert.equal(explanation.states.funding.state, "neutral");
});

test("market explanation exposes explicit state fields and scenario invalidation", () => {
  const candles = baseCandles(120);
  candles[80] = { ...candles[80], h: 110, c: 104, v: 500 };
  candles[84] = { ...candles[84], l: 101.5, c: 104.2, v: 450 };
  const market = testMarket(candles);
  market.ticker.fundingRate = "0.0005";
  market.oi = [
    { openInterest: "1020", timestamp: String(candles.at(-1)!.t) },
    { openInterest: "1000", timestamp: String(candles.at(-2)!.t) },
  ];
  market.trades = [
    { execId: "1", price: String(candles.at(-1)!.c), size: "10", side: "Buy", time: String(candles.at(-1)!.t) },
    { execId: "2", price: String(candles.at(-1)!.c), size: "1", side: "Sell", time: String(candles.at(-1)!.t) },
  ];
  const levels = detectLiquidityLevels(candles, "15", null, 20);
  const explanation = explainMarket({ candles, market, levels });
  assert.ok(explanation);
  assert.equal(explanation.states.openInterest.state, "opening");
  assert.equal(explanation.states.funding.state, "crowded-longs");
  assert.equal(explanation.states.orderFlow.state, "aggressive-buying");
  assert.ok(explanation.regimeAnalysis.durationCandles > 0);
  assert.ok(explanation.regimeAnalysis.evidence.some((item) => item.includes("not a probability")));
  assert.ok(explanation.scenarioInvalidation === null || explanation.scenarioInvalidation.type === "invalidation");
});

test("market structure records historical breaks causally and distinguishes CHoCH", () => {
  const candles = Array.from({ length: 80 }, (_, index): Candle => ({ t: index * step, o: 100, h: 100.5, l: 99.5, c: 100, v: 100 }));
  candles[5] = { ...candles[5], h: 103 };
  candles[10] = { ...candles[10], h: 105 };
  candles[15] = { ...candles[15], o: 104, h: 106.2, l: 103.8, c: 106 };
  candles[25] = { ...candles[25], o: 99.5, h: 100, l: 98, c: 99 };
  candles[30] = { ...candles[30], o: 99, h: 99.2, l: 96.8, c: 97 };
  const events = detectMarketStructure(candles);
  const bullishBreak = events.find((event) => event.type === "BREAK_OF_STRUCTURE" && event.direction === "bullish" && event.timestamp === candles[15].t);
  const bearishChange = events.find((event) => event.type === "CHANGE_OF_CHARACTER" && event.direction === "bearish" && event.timestamp === candles[30].t);
  assert.ok(bullishBreak);
  assert.ok(bearishChange);
  assert.equal(bullishBreak.confirmedAt, bullishBreak.timestamp);
  const pivot = events.find((event) => event.timestamp === candles[10].t && event.type === "HIGHER_HIGH");
  assert.equal(pivot?.confirmedAt, candles[13].t);
});

test("regime analysis exposes transition, duration and non-probabilistic evidence", () => {
  const candles = [...downCandles(90), ...baseCandles(90).map((candle, index) => ({ ...candle, t: (90 + index) * step, o: 100 + index * 0.12, h: 100.2 + index * 0.12, l: 99.9 + index * 0.12, c: 100.1 + index * 0.12 }))];
  const analysis = analyzeMarketRegime(candles);
  assert.ok(analysis);
  assert.equal(analysis.current, "TREND_UP");
  assert.ok(analysis.durationCandles > 1);
  assert.ok(analysis.transitions.length > 0);
  assert.ok(analysis.transitionedAt <= candles.at(-1)!.t);
  assert.ok(analysis.confidence >= 0 && analysis.confidence <= 100);
  assert.match(analysis.evidence.at(-1) || "", /not a probability/);
});

test("market explanation deduplicates identical target references", () => {
  const candles = baseCandles(120);
  const market = testMarket(candles);
  const levels = detectLiquidityLevels(candles, "15", null, 20);
  assert.ok(levels.length > 0);
  const duplicate = levels[0];
  const explanation = explainMarket({ candles, market, levels: [duplicate, duplicate] });
  assert.ok(explanation);
  const targetKeys = explanation.targets.map((target) => `${target.type}:${target.timestamp}:${target.price}`);
  assert.equal(new Set(targetKeys).size, targetKeys.length);
  assert.ok(explanation.targets.some((target) => target.type !== "volatility"));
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

test("strategy catalogue defines every mandatory explainability field for every setup", () => {
  assert.deepEqual(Object.keys(STRATEGY_CATALOG).sort(), [...SETUP_IDS].sort());
  for (const setup of SETUP_IDS) {
    const definition = STRATEGY_CATALOG[setup];
    assert.equal(definition.direction, setup.endsWith("LONG") ? "LONG" : "SHORT");
    assert.ok(definition.allowedRegimes.length > 0);
    for (const field of ["family", "formation", "confirmation", "invalidation", "entry", "stop", "target", "acceptance", "rejection"] as const)
      assert.ok(definition[field].length > 10, `${setup} must define ${field}`);
    assert.ok(definition.expirationCandles > 0);
    assert.ok(definition.minimumRiskReward >= 1);
    assert.ok(definition.dataSources.includes("validated closed OHLCV candles"));
  }
});

test("range mean reversion is symmetric, confirmed on a closed candle and cannot see future edits", () => {
  const makeRange = () => Array.from({ length: 90 }, (_, index): Candle => {
    const center = 100 + Math.sin(index / 3) * 0.35;
    return { t: index * step, o: center - 0.03, h: center + 0.18, l: center - 0.18, c: center + 0.03, v: 100 };
  });
  const index = 70;
  const long = makeRange();
  const longFeatures = buildMarketFeatures(long);
  longFeatures.regime[index] = "RANGE";
  const longLow = Math.min(...long.slice(index - 30, index).map((candle) => candle.l));
  const longAtr = longFeatures.atr[index];
  long[index] = { ...long[index], o: longLow + longAtr * 0.2, l: longLow + longAtr * 0.05, h: longLow + longAtr * 0.8, c: longLow + longAtr * 0.65, v: 100 };
  const beforeFutureEdit = detectCandidate(long, index, longFeatures);
  assert.equal(beforeFutureEdit?.setup, "RANGE_MEAN_REVERSION_LONG");
  assert.equal(beforeFutureEdit?.strategy.family, "range mean reversion");
  long[index + 1] = { ...long[index + 1], o: 1, h: 10_000, l: 1, c: 9_000, v: 1_000_000 };
  assert.deepEqual(detectCandidate(long, index, longFeatures), beforeFutureEdit);

  const short = makeRange();
  const shortFeatures = buildMarketFeatures(short);
  shortFeatures.regime[index] = "RANGE";
  const shortHigh = Math.max(...short.slice(index - 30, index).map((candle) => candle.h));
  const shortAtr = shortFeatures.atr[index];
  short[index] = { ...short[index], o: shortHigh - shortAtr * 0.2, h: shortHigh - shortAtr * 0.05, l: shortHigh - shortAtr * 0.8, c: shortHigh - shortAtr * 0.65, v: 100 };
  assert.equal(detectCandidate(short, index, shortFeatures)?.setup, "RANGE_MEAN_REVERSION_SHORT");
});

test("same-candle stop and target resolves conservatively as stop and includes costs", () => {
  const result = resolveTrade([{ t: 1, o: 100, h: 103, l: 98, c: 102, v: 1 }], 100, 99, 102, 0.2);
  assert.deepEqual(result, { resultR: -1.2, outcome: "STOP", exitIndex: 0 });
});

test("funding debits longs, credits shorts and uses only settlements inside the holding interval", () => {
  const candles: Candle[] = [
    { t: 0, o: 100, h: 101, l: 99, c: 100, v: 1 },
    { t: step, o: 102, h: 103, l: 101, c: 102, v: 1 },
    { t: step * 2, o: 104, h: 105, l: 103, c: 104, v: 1 },
  ];
  const points = [
    { timestamp: step, rate: 0.001, markPrice: 110 },
    { timestamp: step * 2, rate: -0.0005, markPrice: 90 },
    { timestamp: step * 3, rate: 0.5 },
  ];
  const long = calculateFundingCostR({ points, candles, entryTime: 0, exitTime: step * 2, entry: 100, risk: 10, direction: "LONG" });
  const short = calculateFundingCostR({ points, candles, entryTime: 0, exitTime: step * 2, entry: 100, risk: 10, direction: "SHORT" });
  assert.equal(Number(long.costR.toFixed(6)), 0.0065);
  assert.equal(Number(short.costR.toFixed(6)), -0.0065);
  assert.equal(long.settlements, 2);
});

test("mark-price history paginates hourly data and proves every funding timestamp is covered", async () => {
  const hour = 3_600_000;
  const required = [hour, hour * 1_001];
  let call = 0;
  const fetcher = async () => {
    const timestamp = required[call++];
    return { list: [[String(timestamp), "100", "101", "99", "100"]] };
  };
  const series = await fetchHistoricalMarkPrices({ symbol: "BTCUSDT", timestamps: required, fetcher });
  assert.equal(series.pages, 2);
  assert.equal(series.complete, true);
  assert.deepEqual(series.points.map((point) => point.timestamp), required);
});

test("funding history paginates backward, deduplicates and proves range completion", async () => {
  const calls: string[] = [];
  const fetcher = async (path: string) => {
    calls.push(path);
    const timestamps = calls.length === 1
      ? Array.from({ length: 200 }, (_, index) => 1_000 - index)
      : [800, 799];
    return { list: timestamps.map((timestamp) => ({ symbol: "BTCUSDT", fundingRate: "0.0001", fundingRateTimestamp: String(timestamp) })) };
  };
  const series = await fetchHistoricalFunding({ symbol: "BTCUSDT", from: 799, to: 1_000, fetcher });
  assert.equal(series.points.length, 202);
  assert.equal(series.pages, 2);
  assert.equal(series.complete, true);
  assert.match(calls[1], /endTime=800/);
});

test("expectancy, profit factor and drawdown are numerically correct", () => {
  const template = { setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG", regime: "TREND_UP", signalTime: 0, entryTime: 1, exitTime: 2, entry: 100, stop: 99, target: 102, executionCostR: 0.1, fundingCostR: 0, fundingSettlements: 0, costR: 0.1, holdingCandles: 1, terminalAtSegmentEnd: false, outcome: "TARGET" } as const;
  const trades: BacktestTrade[] = [2, -1, -1, 2].map((resultR, index) => ({ ...template, signalTime: index * 3, resultR, outcome: resultR > 0 ? "TARGET" : "STOP" }));
  const result = calculateMetrics(trades);
  assert.equal(result.expectancyR, 0.5);
  assert.equal(result.profitFactor, 2);
  assert.equal(result.maxDrawdownR, 2);
  assert.equal(result.winRate, 50);
  assert.equal(Number(result.grossExpectancyR.toFixed(2)), 0.6);
  assert.equal(Number(result.grossProfitR.toFixed(2)), 4.2);
  assert.equal(Number(result.grossLossR.toFixed(2)), 1.8);
  assert.equal(result.totalCostsR, 0.4);
  assert.equal(result.medianTradeR, 0.5);
  assert.equal(result.payoffRatio, 2);
  assert.equal(result.recoveryFactor, 1);
  assert.equal(result.maxConsecutiveLosses, 2);
  assert.equal(result.monetaryBasis.currency, "RISK_UNIT");
});

test("backtest exposes immutable 60/20/20 partitions and walk-forward folds", () => {
  const result = runAdvancedBacktest("BTCUSDT", "15", baseCandles(600));
  assert.deepEqual(result.methodology, { trainPercent: 60, validationPercent: 20, testPercent: 20, strategyVersion: "2.2.0", parameterVersion: "2026-07-14-phase5-strategy-v1", backtestVersion: "2026-07-14-phase6-v1", parameterSelection: "FIXED_BEFORE_UNTOUCHED_TEST" });
  assert.equal(result.validation.from, 360 * step);
  assert.equal(result.outOfSample.from, 480 * step);
  assert.equal(result.walkForward.length, 3);
  assert.equal(result.walkForwardSummary.folds, 3);
  assert.deepEqual(result.stressTests.map((scenario) => scenario.scenario), ["base", "fees-1.5x", "fees-2x", "slippage-1.5x", "slippage-2x", "entry-delay-1-candle", "worst-allowed-entry", "adverse-funding-2x", "combined-adverse"]);
  assert.deepEqual(result.robustness.sensitivity.map((scenario) => scenario.scenario), ["base", "target-1.75R", "target-2.25R"]);
  assert.equal(result.assumptions.multiTimeframeIncluded, false);
  for (const trade of [...result.train.tradeLog, ...result.validation.tradeLog, ...result.outOfSample.tradeLog])
    assert.ok(trade.entryTime > trade.signalTime);
});

test("train partition cannot see edits made only inside untouched OOS", () => {
  const candles = baseCandles(600);
  const before = runAdvancedBacktest("BTCUSDT", "15", candles).train;
  const edited = candles.map((candle) => ({ ...candle }));
  edited[550] = { ...edited[550], o: 1, h: 10_000, l: 1, c: 9_000, v: 1_000_000 };
  assert.deepEqual(runAdvancedBacktest("BTCUSDT", "15", edited).train, before);
});

test("backtest proves complete historical MTF coverage before claiming parity", () => {
  const candles = baseCandles(600);
  const lastDecision = candles.at(-1)!.t + step;
  const context = (timeframeStep: number) => {
    const start = -60 * timeframeStep;
    const count = Math.ceil((lastDecision - start) / timeframeStep) + 1;
    return Array.from({ length: count }, (_, index): Candle => {
      const o = 100 + index * 0.02;
      return { t: start + index * timeframeStep, o, h: o + 0.1, l: o - 0.1, c: o + 0.05, v: 100 };
    });
  };
  const result = runAdvancedBacktest("BTCUSDT", "15", candles, { multiTimeframe: {
    "240": context(14_400_000),
    "60": context(3_600_000),
    "5": context(300_000),
  } });
  assert.equal(result.assumptions.multiTimeframeIncluded, true);
  assert.ok(result.assumptions.multiTimeframeEvaluatedCandidates >= result.assumptions.multiTimeframeRejectedCandidates);
});

test("positions still open at a segment boundary are force-closed and reported", () => {
  const candles = baseCandles(120);
  const index = 118;
  const priorHigh = Math.max(...candles.slice(index - 30, index).map((item) => item.h));
  candles[index] = { ...candles[index], o: priorHigh - 0.02, l: priorHigh - 0.08, h: priorHigh + 0.25, c: priorHigh + 0.2, v: 200 };
  candles[index + 1] = { ...candles[index + 1], o: priorHigh + 0.21, h: priorHigh + 0.23, l: priorHigh + 0.18, c: priorHigh + 0.2, v: 80 };
  const result = runAdvancedBacktest("BTCUSDT", "15", candles, { funding: { points: [], from: 0, to: step * 120, pages: 1, complete: true, source: "Bybit V5 public funding history" } });
  assert.equal(result.outOfSample.terminal.openPositionsExcluded, 0);
  assert.equal(result.outOfSample.terminal.truncatedHorizonExits, 1);
  assert.equal(result.outOfSample.tradeLog.at(-1)?.terminalAtSegmentEnd, true);
  assert.equal(result.outOfSample.tradeLog.at(-1)?.outcome, "TIME_EXIT");
  const trade = result.outOfSample.tradeLog.at(-1)!;
  assert.equal(Number(((trade.feeCostR ?? 0) + (trade.slippageCostR ?? 0) + (trade.spreadCostR ?? 0)).toFixed(12)), Number(trade.executionCostR.toFixed(12)));
  assert.equal(Number(((trade.grossResultR ?? 0) - trade.costR).toFixed(12)), Number(trade.resultR.toFixed(12)));
});

test("history purposes enforce separate configurable client and backtest bounds", () => {
  assert.equal(resolveHistoryLimit("visible", 50_000), DATA_WINDOWS.visiblePage);
  assert.equal(resolveHistoryLimit("live-local"), DATA_WINDOWS.liveLocal);
  assert.equal(resolveHistoryLimit("live-medium"), DATA_WINDOWS.liveMedium);
  assert.equal(resolveHistoryLimit("live-macro"), DATA_WINDOWS.liveMacro);
  assert.equal(resolveHistoryLimit("backtest"), 30_000);
  assert.equal(resolveHistoryLimit("backtest", 99_000), 50_000);
  assert.equal(resolveHistoryLimit("backtest-context", 200_000), 150_000);
});

test("history quality blocks gaps in live analysis and incomplete backtest windows", () => {
  const candles = [
    { t: step, o: 1, h: 2, l: 0.5, c: 1.5, v: 1 },
    { t: step * 3, o: 2, h: 3, l: 1, c: 2.5, v: 1 },
  ];
  const quality = assessHistoryQuality(candles, step, 2);
  assert.equal(quality.gaps, 1);
  assert.equal(quality.complete, false);
  assert.throws(() => validateHistoryQuality("live-medium", candles.length, 2, quality), /History gap/);
  const short = assessHistoryQuality(candles.slice(0, 1), step, 2);
  assert.throws(() => validateHistoryQuality("backtest", 1, 2, short), /Incomplete history/);
  assert.doesNotThrow(() => validateHistoryQuality("visible", candles.length, 2, quality));
});

test("history cache rejects symbol mixing, unaligned timestamps and duplicate ordering", () => {
  const candle = { t: step, o: 1, h: 2, l: 0.5, c: 1.5, v: 1 };
  const entry = { symbol: "BTCUSDT", interval: "15", updatedAt: step * 2, candles: [candle] };
  assert.ok(validateHistoryCacheEntry(entry, "BTCUSDT", "15"));
  assert.equal(validateHistoryCacheEntry(entry, "ETHUSDT", "15"), null);
  assert.equal(validateHistoryCacheEntry({ ...entry, candles: [{ ...candle, t: step + 1 }] }, "BTCUSDT", "15"), null);
  assert.equal(validateHistoryCacheEntry({ ...entry, candles: [candle, candle] }, "BTCUSDT", "15"), null);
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
  assert.ok(["active", "tested", "weakened", "swept", "invalidated", "consumed"].includes(level.status));
  assert.ok(level.zoneLow < level.price && level.zoneHigh > level.price);
  assert.ok(level.strength >= 0 && level.strength <= 100);
  assert.ok(["above", "below", "at-price"].includes(level.side));
  assert.ok(level.reasons.length >= 2);
  assert.match(level.hypothesis, /liquidity/);
});

test("liquidity lifecycle distinguishes a sweep that closes back through the zone", () => {
  const candles = baseCandles(120);
  candles[60] = { ...candles[60], o: 103, h: 110, l: 102.8, c: 103.2, v: 300 };
  candles[70] = { ...candles[70], o: 104, h: 110.8, l: 103.8, c: 104.2, v: 400 };
  const levels = detectLiquidityLevels(candles, "15", null, 40);
  const swept = levels.find((level) => level.kind === "swing-high" && level.timestamp === candles[60].t);
  assert.ok(swept);
  assert.equal(swept.status, "swept");
  assert.equal(swept.sweeps, 1);
  assert.equal(swept.sweepTimestamps[0], candles[70].t);
});

test("market explanation surfaces cautious absorption and snapshot limitations", () => {
  const candles = baseCandles(120);
  candles[candles.length - 1] = { ...candles.at(-1)!, o: 106, h: 107, l: 105, c: 106.1, v: 500 };
  const explanation = explainMarket({ candles, market: testMarket(candles), levels: [] });
  assert.ok(explanation);
  assert.ok(explanation.flowObservations.some((item) => item.type === "possible-absorption"));
  assert.ok(explanation.flowObservations.some((item) => item.type === "book-imbalance" && item.evidence.some((line) => line.includes("spoofing"))));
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

test("multi-timeframe summaries explain per-timeframe agreement and conflict", () => {
  const context = baseCandles(100);
  const setup = downCandles(100);
  const confirmation = downCandles(100);
  const index = 99;
  const priorLow = Math.min(...setup.slice(index - 30, index).map((item) => item.l));
  setup[index] = { ...setup[index], o: priorLow + 0.08, h: priorLow + 0.2, l: priorLow - 0.25, c: priorLow - 0.1, v: 180 };
  const result = buildMultiTimeframeAnalysis("15", new Map([
    ["240" as const, context],
    ["60" as const, context],
    ["15" as const, setup],
    ["5" as const, confirmation],
  ]));
  const setupSummary = result.summaries.find((item) => item.role === "setup");
  const contextSummary = result.summaries.find((item) => item.timeframe === "240");
  assert.equal(result.alignment, "conflict");
  assert.equal(result.allowed, false);
  assert.equal(setupSummary?.agreement, "aligned");
  assert.match(setupSummary?.reason || "", /Setup candle formed/);
  assert.equal(contextSummary?.agreement, "conflict");
  assert.match(contextSummary?.reason || "", /conflicts/);
});

test("historical MTF decisions use only candles closed by the signal decision time", () => {
  const signalTime = 200 * 3_600_000;
  const decisionTime = signalTime + step;
  const trend = (timeframeStep: number, direction: "up" | "down") => Array.from({ length: 100 }, (_, index): Candle => {
    const t = decisionTime - (100 - index) * timeframeStep;
    const movement = index * 0.1 * (direction === "up" ? 1 : -1);
    const o = 100 + movement;
    return { t, o, h: o + 0.15, l: o - 0.15, c: o + (direction === "up" ? 0.08 : -0.08), v: 100 };
  });
  const datasets = {
    "240": trend(14_400_000, "up"),
    "60": trend(3_600_000, "up"),
    "5": trend(300_000, "up"),
  } as const;
  const before = evaluateHistoricalMtf({ setupTimeframe: "15", signalTime, direction: "LONG", datasets });
  assert.equal(before.complete, true);
  assert.equal(before.allowed, true);
  const future = { t: decisionTime + 14_400_000, o: 10_000, h: 10_001, l: 1, c: 2, v: 1_000_000 };
  const edited = { ...datasets, "240": [...datasets["240"], future] };
  assert.deepEqual(evaluateHistoricalMtf({ setupTimeframe: "15", signalTime, direction: "LONG", datasets: edited }), before);
  const conflict = { ...datasets, "240": trend(14_400_000, "down") };
  const rejected = evaluateHistoricalMtf({ setupTimeframe: "15", signalTime, direction: "LONG", datasets: conflict });
  assert.equal(rejected.complete, true);
  assert.equal(rejected.allowed, false);
  assert.ok(rejected.reasons.some((reason) => reason.includes("against LONG")));
});

test("short setup detection and execution plan are symmetric and use an executable entry", () => {
  const candles = baseCandles();
  const index = 70;
  const priorHigh = Math.max(...candles.slice(index - 30, index).map((item) => item.h));
  candles[index] = { ...candles[index], o: priorHigh + 0.08, h: priorHigh + 0.2, l: priorHigh - 0.25, c: priorHigh - 0.1, v: 180 };
  const candidate = detectCandidate(candles, index);
  assert.equal(candidate?.setup, "LIQUIDITY_RECLAIM_SHORT");
  assert.equal(candidate?.direction, "SHORT");
  const executableEntry = candidate!.entry + Math.abs(candidate!.stop - candidate!.entry) * 0.25;
  const plan = materializeExecutionPlan(candidate!, executableEntry);
  assert.equal(plan?.entry, executableEntry);
  assert.ok(plan!.stop > plan!.entry);
  assert.ok(plan!.target < plan!.entry);
  assert.equal(plan?.riskReward, 2);
  assert.equal(plan?.stop, candidate?.stop);
  assert.equal(materializeExecutionPlan(candidate!, candidate!.stop + 0.01), null);
  assert.equal(materializeExecutionPlan(candidate!, candidate!.entry + Math.abs(candidate!.stop - candidate!.entry)), null);
});

test("short same-candle stop and target resolves conservatively as stop", () => {
  const result = resolveTrade([{ t: 1, o: 100, h: 102, l: 97, c: 98, v: 1 }], 100, 101, 98, 0.2, "SHORT");
  assert.deepEqual(result, { resultR: -1.2, outcome: "STOP", exitIndex: 0 });
});

test("profitability filter blocks weak evidence and admits only robust independent evidence", () => {
  const weak = runAdvancedBacktest("BTCUSDT", "15", baseCandles(600));
  const weakDecision = evaluateProfitability(weak, 1);
  assert.equal(weakDecision.liveAllowed, false);
  assert.ok(weakDecision.gates.some((gate) => gate.gate === "live-backtest-parity" && !gate.passed));
  assert.ok(weakDecision.gates.some((gate) => gate.gate === "stress-suite" && !gate.passed));

  const template: BacktestTrade = { setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG", regime: "TREND_UP", signalTime: 0, entryTime: 1, exitTime: 2, entry: 100, stop: 99, target: 102, executionCostR: 0.1, fundingCostR: 0, fundingSettlements: 0, costR: 0.1, holdingCandles: 1, terminalAtSegmentEnd: false, resultR: 2, outcome: "TARGET" };
  const trades = Array.from({ length: 40 }, (_, index) => ({ ...template, signalTime: index * 2_678_400_000, entryTime: index * 2_678_400_000 + 1, exitTime: index * 2_678_400_000 + 2, resultR: index % 2 ? -0.5 : 2, outcome: index % 2 ? "STOP" as const : "TARGET" as const }));
  const metrics = calculateMetrics(trades);
  const segment = { ...metrics, from: 0, to: 100, tradeLog: trades, terminal: { forcedTimeExits: 0, truncatedHorizonExits: 0, openPositionsExcluded: 0 as const } };
  const sensitivity = Array.from({ length: 5 }, (_, index) => ({ scenario: `scenario-${index}`, trades: 40, expectancyR: 0.5, profitFactor: 2, maxDrawdownR: 3 }));
  const stressTests = weak.stressTests.map((scenario) => ({ ...scenario, trades: 40, expectancyR: 0.5, profitFactor: 2, maxDrawdownR: 3, passed: true }));
  const setupBreakdown = { LIQUIDITY_RECLAIM_LONG: metrics };
  const robust = { ...weak, validation: segment, outOfSample: segment,
    assumptions: { ...weak.assumptions, fundingIncluded: true, fundingDataComplete: true, fundingRates: 10, fundingPages: 1, multiTimeframeIncluded: true },
    walkForward: [0, 1, 2].map((index) => ({ trainFrom: index, trainTo: index + 1, testFrom: index + 1, testTo: index + 2, train: segment, test: segment })),
    stressTests,
    setupStressTests: { ...weak.setupStressTests, LIQUIDITY_RECLAIM_LONG: stressTests },
    robustness: { ...calculateRobustness(trades), sensitivity, stressTests, unstable: false, instabilityReasons: [] },
    setupRobustness: { ...weak.setupRobustness, LIQUIDITY_RECLAIM_LONG: { ...calculateRobustness(trades), sensitivity, stressTests, unstable: false, instabilityReasons: [] } },
    partitions: {
      train: { bySetup: setupBreakdown, byRegime: { TREND_UP: metrics }, byDirection: { LONG: metrics } },
      validation: { bySetup: setupBreakdown, byRegime: { TREND_UP: metrics }, byDirection: { LONG: metrics } },
      outOfSample: { bySetup: setupBreakdown, byRegime: { TREND_UP: metrics }, byDirection: { LONG: metrics } },
    },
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
  assert.equal(decision.setupEligibility.LIQUIDITY_RECLAIM_LONG.liveAllowed, true);
  assert.equal(decision.setupEligibility.MOMENTUM_BREAKOUT_LONG.liveAllowed, false);
  const setupOnly = evaluateProfitability({ ...robust, assumptions: { ...robust.assumptions, multiTimeframeIncluded: false } }, 2, peers);
  assert.equal(setupOnly.liveAllowed, false);
  assert.ok(setupOnly.gates.some((gate) => gate.gate === "live-backtest-parity" && !gate.passed));
  const mixedVersions = evaluateProfitability(robust, 2, [peers[0], { ...peers[1], methodology: { ...peers[1].methodology, parameterVersion: "stale-version" } }]);
  assert.equal(mixedVersions.liveAllowed, false);
  assert.equal(mixedVersions.crossMarket.results, 2);
  const mixedBacktests = evaluateProfitability(robust, 2, [peers[0], { ...peers[1], methodology: { ...peers[1].methodology, backtestVersion: "stale-backtest" } }]);
  assert.equal(mixedBacktests.liveAllowed, false);
  assert.equal(mixedBacktests.crossMarket.results, 2);
  const degradedTrain = { ...metrics, expectancyR: 1.5 };
  const degraded = evaluateProfitability({ ...robust, train: { ...segment, expectancyR: 1.5 }, partitions: { ...robust.partitions, train: { ...robust.partitions.train, bySetup: { LIQUIDITY_RECLAIM_LONG: degradedTrain } } } }, 2, peers);
  assert.equal(degraded.liveAllowed, false);
  assert.ok(degraded.gates.some((gate) => gate.gate === "train-oos-degradation" && !gate.passed));
  const oneMonthTrades = trades.map((trade, index) => ({ ...trade, signalTime: index * 3, entryTime: index * 3 + 1, exitTime: index * 3 + 2 }));
  const oneMonthMetrics = calculateMetrics(oneMonthTrades);
  const oneMonthSegment = { ...segment, ...oneMonthMetrics, tradeLog: oneMonthTrades };
  const oneMonth = evaluateProfitability({ ...robust, outOfSample: oneMonthSegment, partitions: { ...robust.partitions, outOfSample: { ...robust.partitions.outOfSample, bySetup: { LIQUIDITY_RECLAIM_LONG: oneMonthMetrics } } } }, 2, peers);
  assert.ok(oneMonth.gates.some((gate) => gate.gate === "month-stability" && !gate.passed));
  assert.equal(oneMonth.setupEligibility.LIQUIDITY_RECLAIM_LONG.liveAllowed, false);
  assert.equal(decision.version, "2026-07-14-phase11-v1");
  assert.deepEqual(decision.failedReasons, []);
  assert.ok(degraded.failedReasons.some((reason) => reason.startsWith("train-oos-degradation:")));
});

test("phase 11 profitability filter enforces all fourteen live gates with exact FILTERED reasons", () => {
  const metrics = calculateMetrics([]);
  const validationGates = [
    "validation-sample", "test-sample", "oos-expectancy", "confidence-interval", "profit-factor", "drawdown",
    "train-oos-degradation", "funding-history", "live-backtest-parity", "walk-forward", "period-stability",
    "month-stability", "profit-concentration", "cost-stress", "stress-suite", "sensitivity",
    "cross-symbol-coverage", "cross-timeframe-coverage", "cross-market-stability",
  ].map((gate) => ({ gate, passed: true, reason: `${gate} passed` }));
  const eligibility: SetupEligibility = {
    status: "WALK_FORWARD_PASSED",
    liveAllowed: true,
    gates: validationGates,
    metrics: { train: metrics, validation: metrics, outOfSample: metrics },
    crossMarket: { results: 6, symbols: 3, timeframes: 2, positiveRatio: 1 },
    failedReasons: [],
  };
  const base: ProfitabilityFilterInput = {
    checkedAt: 10,
    data: { current: true, reason: "Critical feeds current" },
    closedCandle: { used: true, reason: "Decision candle is closed" },
    regime: { matched: true, reason: "TREND_UP allowed" },
    higherTimeframe: { conflictFree: true, reason: "HTF aligned" },
    executionPlan: { direction: "LONG", entry: 100, stop: 98, target: 104, riskReward: 2 },
    riskReward: { acceptable: true, reason: "2.0R / 1.8R minimum" },
    setupEligibility: eligibility,
  };
  const eligible = evaluateLiveProfitabilityFilter(base);
  assert.equal(eligible.status, "ELIGIBLE");
  assert.equal(eligible.liveAllowed, true);
  assert.equal(eligible.version, "2026-07-14-phase11-v1");
  assert.equal(eligible.gates.length, 14);
  assert.deepEqual(eligible.failedReasons, []);

  const historicalRepresentative: Partial<Record<ProfitabilityFilterGateId, string>> = {
    "historical-sample": "test-sample",
    "independent-expectancy": "oos-expectancy",
    "profit-factor-drawdown": "drawdown",
    "period-stability": "walk-forward",
    "asset-month-independence": "cross-symbol-coverage",
    "parameter-stability": "sensitivity",
    "cost-resilience": "cost-stress",
    "stress-resilience": "stress-suite",
  };
  const runtimeMutations: Partial<Record<ProfitabilityFilterGateId, (input: ProfitabilityFilterInput) => ProfitabilityFilterInput>> = {
    "data-current": (input) => ({ ...input, data: { current: false, reason: "Ticker is 31s stale" } }),
    "closed-candle": (input) => ({ ...input, closedCandle: { used: false, reason: "Decision candle is still open" } }),
    "regime-match": (input) => ({ ...input, regime: { matched: false, reason: "RANGE is not allowed" } }),
    "higher-timeframe": (input) => ({ ...input, higherTimeframe: { conflictFree: false, reason: "4h trend conflicts with LONG" } }),
    "execution-plan": (input) => ({ ...input, executionPlan: null }),
    "risk-reward": (input) => ({ ...input, riskReward: { acceptable: false, reason: "1.2R / 1.8R minimum" } }),
  };
  for (const gate of eligible.gates.map((item) => item.gate)) {
    const runtimeMutation = runtimeMutations[gate];
    const historicalGate = historicalRepresentative[gate];
    const input = runtimeMutation ? runtimeMutation(base) : {
      ...base,
      setupEligibility: {
        ...eligibility,
        gates: eligibility.gates.map((item) => item.gate === historicalGate ? { ...item, passed: false, reason: `${item.gate} failed exactly` } : item),
      },
    };
    const filtered = evaluateLiveProfitabilityFilter(input);
    assert.equal(filtered.status, "FILTERED", `${gate} must filter the signal`);
    assert.equal(filtered.liveAllowed, false, `${gate} must close live publication`);
    const failed = filtered.gates.find((item) => item.gate === gate);
    assert.equal(failed?.passed, false, `${gate} must expose its failed gate`);
    assert.ok(filtered.failedReasons.some((reason) => reason.startsWith(`${failed?.label}:`) && reason.includes(failed!.reason)), `${gate} must expose the exact reason`);
  }
  const staleFilter = evaluateLiveProfitabilityFilter({ ...base, data: { current: false, reason: "Ticker is 31s stale" } });
  const [scannerRow] = finalizeScannerRows([{
    symbol: "BTCUSDT", interval: "15", candidate: {
      setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG", accepted: true, score: 80, riskReward: 2,
      rejectionReasons: [], stages: [],
    },
    validationStatus: "WALK_FORWARD_PASSED", validationFailedGates: [], mtfStatus: "aligned", mtfAllowed: true,
    profitabilityFilter: staleFilter, profitabilityAllowed: false, riskStatus: "ACCOUNT_CONTEXT_REQUIRED",
    liveAllowed: false, dataStatus: "LIVE", error: null,
  }]);
  assert.equal(scannerRow.status, "FILTERED");
  assert.ok(scannerRow.rejectionReasons?.includes("Current data: Ticker is 31s stale"));
});

test("risk engine sizes from effective stop distance with exact cost-aware fixture results", () => {
  const request: RiskRequest = {
    symbol: "BTCUSDT", correlationGroup: conservativeCryptoCorrelationGroup(),
    plan: { direction: "LONG", entry: 100, stop: 98, target: 104, riskReward: 2 },
    account: { equity: 10_000, peakEquity: 10_000, availableMargin: 5_000, leverage: 2, maintenanceMarginRate: 0.005, dailyPnl: 0, weeklyPnl: 0, consecutiveLosses: 0, lastLossAt: null, openPositions: [] },
    profitabilityApproved: true, criticalDataHealthy: true, executionHealthy: true, observedSlippageBps: 2, now: 10_000,
  };
  const decision = evaluateRisk(request);
  assert.equal(decision.allowed, true);
  assert.equal(decision.version, "2026-07-14-phase7-v1");
  assert.equal(decision.calculations.monetaryRisk, 50);
  assert.equal(decision.calculations.riskPercent, 0.5);
  assert.equal(decision.calculations.rawStopDistance, 2);
  assert.equal(decision.calculations.effectiveStopDistance, 2.2);
  assert.equal(decision.calculations.positionSize, 22.7272727273);
  assert.equal(decision.calculations.positionNotional, 2272.7272727273);
  assert.equal(decision.calculations.expectedNetProfit, 86.8181818182);
  assert.equal(decision.calculations.expectedNetLoss, 50);
  assert.equal(decision.calculations.netRiskReward, 1.7363636364);
  assert.equal(decision.calculations.marginRequired, 1136.3636363636);
  assert.equal(decision.calculations.liquidationPrice, 50.5);
  const higherLeverage = evaluateRisk({ ...request, account: { ...request.account, leverage: 4 } });
  assert.equal(higherLeverage.calculations.monetaryRisk, decision.calculations.monetaryRisk);
  assert.equal(higherLeverage.calculations.positionSize, decision.calculations.positionSize);
  assert.ok(higherLeverage.calculations.marginRequired < decision.calculations.marginRequired);
  const afterTwoLosses = evaluateRisk({ ...request, account: { ...request.account, consecutiveLosses: 2, lastLossAt: 9_000 } });
  assert.equal(afterTwoLosses.calculations.monetaryRisk, decision.calculations.monetaryRisk);
  const short = evaluateRisk({ ...request, plan: { direction: "SHORT", entry: 100, stop: 102, target: 96, riskReward: 2 } });
  assert.equal(short.allowed, true);
  assert.equal(short.calculations.positionSize, decision.calculations.positionSize);
  assert.equal(short.calculations.liquidationPrice, 149.5);
});

test("risk engine independently blocks portfolio, loss, execution and profitability breaches", () => {
  const decision = evaluateRisk({
    symbol: "BTCUSDT", correlationGroup: conservativeCryptoCorrelationGroup(),
    plan: { direction: "LONG", entry: 100, stop: 98, target: 104, riskReward: 2 },
    account: {
      equity: 10_000, peakEquity: 11_000, availableMargin: 5_000, leverage: 2, maintenanceMarginRate: 0.005,
      dailyPnl: -250, weeklyPnl: -450, consecutiveLosses: 3, lastLossAt: 9_000,
      openPositions: [{ symbol: "ETHUSDT", direction: "LONG", quantity: 210, entry: 100, currentPrice: 100, stop: 99, correlationGroup: conservativeCryptoCorrelationGroup() }],
    },
    profitabilityApproved: false, criticalDataHealthy: false, executionHealthy: false, observedSlippageBps: 12, now: 10_000,
  });
  assert.equal(decision.allowed, false);
  const failed = new Set(decision.gates.filter((gate) => !gate.passed).map((gate) => gate.gate));
  for (const gate of ["profitability-filter", "data-quality", "execution-quality", "risk-per-trade", "total-open-risk", "directional-exposure", "correlated-exposure", "daily-loss", "weekly-loss", "loss-cooldown"])
    assert.ok(failed.has(gate), `${gate} must block the trade`);
  assert.ok(decision.reasons.every((reason) => reason.includes(":")));
  assert.equal(decision.calculations.dailyDrawdownPercent, 2.5);
  assert.equal(decision.calculations.weeklyDrawdownPercent, 4.5);
  assert.equal(decision.calculations.accountDrawdownPercent, 9.0909090909);
});

test("paper trade captures real-time execution evidence and resolves stop-first without mutating its plan", () => {
  const risk = evaluateRisk({
    symbol: "BTCUSDT", correlationGroup: conservativeCryptoCorrelationGroup(),
    plan: { direction: "LONG", entry: 100, stop: 98, target: 104, riskReward: 2 },
    account: { equity: 10_000, peakEquity: 10_000, availableMargin: 5_000, leverage: 2, maintenanceMarginRate: 0.005, dailyPnl: 0, weeklyPnl: 0, consecutiveLosses: 0, lastLossAt: null, openPositions: [] },
    profitabilityApproved: true, criticalDataHealthy: true, executionHealthy: true, observedSlippageBps: 2, now: 1_600,
  });
  const baseline: PaperBacktestReference = { trades: 40, expectancyR: 0.5, expectancyCiLow: 0.1, expectancyCiHigh: 0.9, profitFactor: 1.8, maxDrawdownR: 4, signalFrequencyPerDay: 1 };
  const created = createPaperTrade({
    id: "paper-1", symbol: "BTCUSDT", interval: "15", setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG",
    strategyVersion: "2.2.0", parameterVersion: "phase5", signalTime: 1_000, observedAt: 1_600, expiresAt: 10_000,
    plan: { entry: 100, stop: 98, target: 104 }, quotePrice: 100, bestBid: 99.95, bestAsk: 100.05,
    profitabilityApproved: true, riskDecision: risk, dataHealthy: true,
    featureSnapshot: { regime: "TREND_UP", atrPercent: 1, relativeVolume: 1.2, score: 80, dataQuality: 95 }, backtestReference: baseline,
  });
  assert.deepEqual(created.reasons, []);
  const trade = created.trade!;
  assert.equal(trade.availablePriceAfterSignal, 100);
  assert.equal(trade.fillPrice, 100.05);
  assert.ok(Math.abs(trade.spreadBps - 10) < 1e-9);
  assert.ok(Math.abs(trade.entrySlippageBps - 5) < 1e-9);
  assert.equal(trade.entryLatencyMs, 600);
  assert.deepEqual(trade.immutablePlan, { entry: 100, stop: 98, target: 104 });
  const resolved = reconcilePaperTrade(trade, {
    timestamp: 2_000, candle: { o: 100, h: 105, l: 97, c: 103 }, bestBid: 97.9, bestAsk: 98,
    dataHealthy: true, funding: [{ timestamp: 1_800, rate: 0.0001, markPrice: 100 }],
  });
  assert.equal(trade.status, "OPEN");
  assert.equal(resolved.status, "STOPPED");
  assert.equal(resolved.exitPrice, 97.9);
  assert.deepEqual(resolved.immutablePlan, trade.immutablePlan);
  assert.equal(resolved.fundingSettlements.length, 1);
  const expectedGross = (97.9 - 100.05) * trade.quantity;
  const expectedExitFee = 97.9 * trade.quantity * 6 / 10_000;
  const expectedFunding = 100 * trade.quantity * 0.0001;
  assert.ok(Math.abs(resolved.grossPnl! - expectedGross) < 1e-9);
  assert.ok(Math.abs(resolved.netPnl! - (expectedGross - trade.entryFee - expectedExitFee - expectedFunding)) < 1e-9);
  assert.equal(reconcilePaperTrade(resolved, { timestamp: 3_000, candle: { o: 1, h: 1, l: 1, c: 1 }, bestBid: 1, bestAsk: 1, dataHealthy: true, funding: [] }), resolved);
  const afterOfflineGap = reconcilePaperTrade(trade, {
    timestamp: 302_000, candle: { o: 100, h: 101, l: 99, c: 100 }, bestBid: 99.95, bestAsk: 100.05,
    dataHealthy: true, funding: [],
  });
  assert.equal(afterOfflineGap.fundingCoverageComplete, false);
  assert.equal(calculatePaperMetrics([afterOfflineGap], 302_000).incompleteFundingTrades, 1);
  assert.equal(qualifyPaperTrading(calculatePaperMetrics([afterOfflineGap], 302_000), baseline).gates.find((gate) => gate.gate === "funding-coverage")?.passed, false);
  assert.equal(evaluateDegradation({ trades: [afterOfflineGap], baseline, now: 302_000, dataHealthy: true, dataQuality: 95, currentRegime: "TREND_UP", researchedRegimes: ["TREND_UP"] }).status, "PAUSED");
  const unhealthy = reconcilePaperTrade(trade, { timestamp: 2_000, candle: { o: 100, h: 105, l: 97, c: 103 }, bestBid: 97.9, bestAsk: 98, dataHealthy: false, funding: [] });
  assert.equal(unhealthy.status, "OPEN");
  assert.equal(unhealthy.fundingCoverageComplete, false);
});

test("paper qualification and degradation monitoring enforce sample, OOS, drift and pause gates", () => {
  const baseline: PaperBacktestReference = { trades: 60, expectancyR: 0.5, expectancyCiLow: 0.1, expectancyCiHigh: 0.9, profitFactor: 1.8, maxDrawdownR: 4, signalFrequencyPerDay: 1 };
  const start = 1_700_000_000_000;
  const trades = Array.from({ length: 30 }, (_, index) => ({
    id: `paper-${index}`, symbol: "BTCUSDT", interval: "15", setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG",
    strategyVersion: "2.2.0", parameterVersion: "phase5", paperVersion: "2026-07-14-phase8-v1",
    status: index % 2 ? "STOPPED" : "TARGET_REACHED", signalTime: start + index * 86_400_000, observedAt: start + index * 86_400_000 + 100,
    lastObservedAt: start + index * 86_400_000 + 5_000, fundingCoverageComplete: true,
    expiresAt: start + index * 86_400_000 + 10_000, immutablePlan: { entry: 100, stop: 98, target: 104 }, availablePriceAfterSignal: 100,
    fillPrice: 100, quantity: 1, riskAmount: 2, spreadBps: 2, entryLatencyMs: 100, entrySlippageBps: 1, exitSlippageBps: 1,
    feeBpsPerSide: 6, entryFee: 0.06, exitFee: 0.06, fundingCost: 0, fundingSettlements: [], grossPnl: index % 2 ? -1 : 3,
    netPnl: index % 2 ? -1 : 3, resultR: index % 2 ? -0.5 : 1.5, paperVsBacktestR: index % 2 ? -1 : 1,
    exitTime: start + index * 86_400_000 + 5_000, exitPrice: index % 2 ? 98 : 104,
    featureSnapshot: { regime: "TREND_UP", atrPercent: 1, relativeVolume: 1.2, score: 80, dataQuality: 95 }, backtestReference: baseline,
  })) as PaperTrade[];
  const now = start + 30 * 86_400_000;
  const metrics = calculatePaperMetrics(trades, now);
  assert.deepEqual(calculatePaperMetrics([...trades].reverse(), now), metrics);
  const qualification = qualifyPaperTrading(metrics, baseline);
  assert.equal(metrics.completedTrades, 30);
  assert.equal(metrics.expectancyR, 0.5);
  assert.equal(qualification.passed, true);
  const healthy = evaluateDegradation({ trades, baseline, now, dataHealthy: true, dataQuality: 95, currentRegime: "TREND_UP", researchedRegimes: ["TREND_UP"] });
  assert.equal(healthy.status, "HEALTHY");
  const lifecycle = deriveStrategyLifecycle({ validationStatus: "WALK_FORWARD_PASSED", profitabilityApproved: true, qualification, degradation: healthy });
  assert.equal(lifecycle.status, "LIMITED_LIVE");
  assert.equal(lifecycle.liveAllowed, false);
  const negative = trades.map((trade, index) => index >= 10 ? { ...trade, resultR: -1, paperVsBacktestR: -1.5, status: "STOPPED" as const } : trade);
  const paused = evaluateDegradation({ trades: negative, baseline, now, dataHealthy: true, dataQuality: 95, currentRegime: "TREND_UP", researchedRegimes: ["TREND_UP"] });
  assert.equal(paused.status, "PAUSED");
  assert.equal(evaluateDegradation({ trades: [...negative].reverse(), baseline, now, dataHealthy: true, dataQuality: 95, currentRegime: "TREND_UP", researchedRegimes: ["TREND_UP"] }).status, "PAUSED");
  assert.ok(paused.reasons.some((reason) => reason.includes("expectancy")));
  const drifted = trades.map((trade, index) => index < 15 ? trade : { ...trade, featureSnapshot: { ...trade.featureSnapshot, atrPercent: 3, relativeVolume: 3, score: 30 } });
  const degraded = evaluateDegradation({ trades: drifted, baseline, now, dataHealthy: true, dataQuality: 95, currentRegime: "TREND_UP", researchedRegimes: ["TREND_UP"] });
  assert.equal(degraded.status, "DEGRADED");
  assert.ok(degraded.featureDriftScore! > 0.35);
  assert.equal(deriveStrategyLifecycle({ validationStatus: "WALK_FORWARD_PASSED", profitabilityApproved: true, qualification, degradation: degraded }).status, "DEGRADED");
  const aboveOos = trades.map((trade) => ({ ...trade, status: "TARGET_REACHED" as const, resultR: 1.5, paperVsBacktestR: 1 }));
  const aboveOosMetrics = calculatePaperMetrics(aboveOos, now);
  const aboveOosDegradation = evaluateDegradation({ trades: aboveOos, baseline, now, dataHealthy: true, dataQuality: 95, currentRegime: "TREND_UP", researchedRegimes: ["TREND_UP"] });
  assert.equal(aboveOosDegradation.status, "DEGRADED");
  assert.equal(deriveStrategyLifecycle({ validationStatus: "WALK_FORWARD_PASSED", profitabilityApproved: true, qualification: qualifyPaperTrading(aboveOosMetrics, baseline), degradation: aboveOosDegradation }).status, "DEGRADED");
  const uncovered = evaluateDegradation({ trades, baseline, now, dataHealthy: true, dataQuality: 95, currentRegime: "RANGE", researchedRegimes: ["TREND_UP"] });
  assert.equal(uncovered.status, "PAUSED");
});

test("strategy lifecycle requires paper trading and never auto-approves live", () => {
  assert.equal(canTransitionStrategy("RESEARCH", "LIVE_APPROVED"), false);
  assert.equal(canTransitionStrategy("WALK_FORWARD_PASSED", "LIVE_APPROVED"), false);
  assert.equal(canTransitionStrategy("LIMITED_LIVE", "LIVE_APPROVED"), true);
  const incomplete = deriveStrategyLifecycle({
    validationStatus: "WALK_FORWARD_PASSED", profitabilityApproved: true,
    qualification: { passed: false, gates: [{ gate: "paper-sample", passed: false, reason: "0/30" }, { gate: "observation-period", passed: false, reason: "0/14" }] },
    degradation: { version: "phase8", status: "HEALTHY", reasons: [], metrics: {} as never, rolling: {} as never, featureDriftScore: null, regimeCovered: true, dataHealthy: true },
  });
  assert.equal(incomplete.status, "PAPER_TRADING");
  assert.equal(incomplete.liveAllowed, false);
  const failed = deriveStrategyLifecycle({ ...{ validationStatus: "OOS_FAILED" as const, profitabilityApproved: false, qualification: { passed: false, gates: [] }, degradation: { version: "phase8", status: "HEALTHY" as const, reasons: [], metrics: {} as never, rolling: {} as never, featureDriftScore: null, regimeCovered: true, dataHealthy: true } } });
  assert.equal(failed.status, "OOS_FAILED");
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
    liquidations: [{ price: String(selected.c), size: "2.5", side: "Buy", time: String(selected.t + 30) }], health: {},
  };
  const snapshot = buildCandleDecisionSnapshot(candles, 80, "15", market)!;
  assert.equal(snapshot.external.openInterest.status, "available");
  assert.equal(snapshot.external.openInterest.value, "1.000%");
  assert.equal(snapshot.external.funding.value, "0.0100%");
  assert.equal(snapshot.external.orderFlow.value, "50.0%");
  assert.equal(snapshot.external.liquidations.status, "available");
  assert.match(snapshot.external.liquidations.value || "", /1 evt/);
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

test("signal reconciliation stores exact resolution timestamps and prices", () => {
  const base: StoredSignal = {
    id: "a",
    symbol: "BTCUSDT",
    interval: "15",
    direction: "LONG",
    price: 100,
    stop: 99,
    target: 102,
    candleTime: 0,
    status: "ACTIVE",
  };
  const stopped = reconcileSignals([base], "BTCUSDT", "15", 99, step, step, 12)[0];
  assert.equal(stopped.status, "STOPPED");
  assert.equal(stopped.resolvedAt, step);
  assert.equal(stopped.resolvedPrice, 99);
});

test("chart annotations align timestamps to candles and expose structure, signals and sweeps", () => {
  const candles = baseCandles(120);
  candles[80] = { ...candles[80], h: 110, c: 104, v: 500 };
  candles[84] = { ...candles[84], h: 110.02, c: 104.2, v: 500 };
  candles[86] = { ...candles[86], h: 110.3, c: 109.7, o: 109.9, v: 420 };
  const levels = detectLiquidityLevels(candles, "15", null, 20);
  const events = detectMarketStructure(candles);
  const candidate = detectCandidate(candles, 84);
  const markers = buildChartAnnotationMarkers({
    candles,
    candidate,
    levels,
    structureEvents: events,
    signals: [{
      id: "signal-1",
      signal: "LIQUIDITY_RECLAIM_LONG",
      direction: "LONG",
      candleTime: candles[84].t,
      status: "TARGET_REACHED",
      resolvedAt: candles[90].t + 123,
    }],
  });
  assert.equal(alignMarkerTime(candles, candles[90].t + 123), candles[90].t);
  assert.ok(markers.some((marker) => marker.text === "TP"));
  assert.ok(markers.some((marker) => marker.text === "SWEEP"));
  assert.ok(markers.some((marker) => ["HH", "IMP", "RANGE", "EXP", "COMP", "BOS", "CHOCH"].includes(marker.text)));
});

test("historical opportunities preserve entry, exit and realized profitability for statistics", () => {
  const trade = (resultR: number, outcome: BacktestTrade["outcome"], signalTime: number): BacktestTrade => ({
    setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG", regime: "RANGE", signalTime,
    entryTime: signalTime + 1, exitTime: signalTime + 2, entry: 100, stop: 99, target: 102,
    resultR, executionCostR: 0.05, fundingCostR: 0.01, fundingSettlements: 1, costR: 0.06,
    holdingCandles: 2, terminalAtSegmentEnd: false, outcome,
  });
  const records = collectHistoricalSignalOpportunities("BTCUSDT", "15", {
    train: { tradeLog: [trade(1.94, "TARGET", 1_000)] },
    validation: { tradeLog: [trade(-1.06, "STOP", 2_000)] },
    outOfSample: { tradeLog: [trade(0.44, "TIME_EXIT", 3_000)] },
  });
  const stats = calculateHistoricalSignalStats(records);
  assert.equal(records[0].partition, "OUT_OF_SAMPLE");
  assert.equal(records[0].profitable, true);
  assert.equal(stats.total, 3);
  assert.equal(stats.profitable, 2);
  assert.equal(stats.unprofitable, 1);
  assert.equal(stats.timeExits, 1);
  assert.ok(Math.abs(stats.expectancyR - 0.44) < 1e-9);
  assert.ok(Math.abs(stats.netR - 1.32) < 1e-9);
});

test("chart annotations show historical entry result and exit outcome", () => {
  const candles = baseCandles(80);
  const markers = buildChartAnnotationMarkers({
    candles, candidate: null, levels: [], structureEvents: [], signals: [],
    historicalSignals: [{
      id: "historical-1", source: "HISTORICAL_BACKTEST", partition: "OUT_OF_SAMPLE",
      symbol: "BTCUSDT", interval: "15", setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG", regime: "RANGE",
      signalTime: candles[50].t, entryTime: candles[51].t, exitTime: candles[55].t,
      entry: 100, stop: 99, target: 102, resultR: 1.9, outcome: "TARGET", profitable: true,
      executionCostR: 0.05, fundingCostR: 0.01, holdingCandles: 4,
    }],
  });
  assert.ok(markers.some((marker) => marker.time === candles[51].t && marker.text === "H+"));
  assert.ok(markers.some((marker) => marker.time === candles[55].t && marker.text === "TP"));
});

test("chart annotations expose bounded volume and open-interest markers", () => {
  const candles = baseCandles(60);
  candles[30] = { ...candles[30], v: 350 };
  const market = testMarket(candles);
  market.oi = [
    { openInterest: "1015", timestamp: String(candles.at(-1)!.t) },
    { openInterest: "1000", timestamp: String(candles.at(-2)!.t) },
    { openInterest: "998", timestamp: String(candles.at(-3)!.t) },
  ];
  const markers = buildChartAnnotationMarkers({
    candles,
    candidate: null,
    levels: [],
    structureEvents: [],
    signals: [],
    market,
    showVolumeMarkers: true,
    showOpenInterestMarkers: true,
  });
  assert.ok(markers.some((marker) => marker.text === "VOL"));
  assert.ok(markers.some((marker) => marker.text === "OI+"));
});

test("chart annotations expose bounded funding and liquidation markers", () => {
  const candles = baseCandles(60);
  const market = testMarket(candles);
  market.funding = [
    { fundingRate: "0.00045", fundingRateTimestamp: String(candles[50].t) },
    { fundingRate: "-0.0002", fundingRateTimestamp: String(candles[40].t) },
  ];
  market.liquidations = [
    { price: String(candles[48].l), size: "20", side: "Sell", time: String(candles[48].t + 500) },
    { price: String(candles[49].h), size: "60", side: "Buy", time: String(candles[49].t + 500) },
  ];
  const markers = buildChartAnnotationMarkers({
    candles,
    candidate: null,
    levels: [],
    structureEvents: [],
    signals: [],
    market,
    showFundingMarkers: true,
    showLiquidationMarkers: true,
  });
  assert.ok(markers.some((marker) => marker.text === "F+"));
  assert.ok(markers.some((marker) => marker.text === "F-"));
  assert.ok(markers.some((marker) => marker.text === "LQ-L"));
});

test("chart annotations expose explicit retest and pullback setup markers", () => {
  const candles = baseCandles(120);
  const retestIndex = 75;
  const priorHigh = Math.max(...candles.slice(retestIndex - 31, retestIndex - 1).map((item) => item.h));
  candles[retestIndex - 1] = { ...candles[retestIndex - 1], o: priorHigh - 0.03, l: priorHigh - 0.08, h: priorHigh + 0.25, c: priorHigh + 0.2, v: 180 };
  candles[retestIndex] = { ...candles[retestIndex], o: priorHigh + 0.01, l: priorHigh - 0.03, h: priorHigh + 0.13, c: priorHigh + 0.09, v: 100 };
  const pullbackIndex = 76;
  const pullbackFast = ema(candles.slice(0, pullbackIndex + 1).map((item) => item.c), 20)[pullbackIndex];
  candles[pullbackIndex] = { ...candles[pullbackIndex], o: pullbackFast - 0.02, l: pullbackFast - 0.08, h: pullbackFast + 0.12, c: pullbackFast + 0.07, v: 90 };
  const markers = buildChartAnnotationMarkers({
    candles,
    candidate: null,
    levels: [],
    structureEvents: [],
    signals: [],
  });
  assert.ok(markers.some((marker) => marker.text === "RETEST"));
  assert.ok(markers.some((marker) => marker.text === "PULLBACK"));
});

test("data health derives per-source freshness, continuity and fallback rows from the market snapshot", () => {
  const candles = baseCandles(90);
  const market = testMarket(candles);
  market.orderbook.ts = candles.at(-1)!.t + 5_000;
  market.oi = [{ openInterest: "1005", timestamp: String(candles.at(-1)!.t - step) }];
  market.funding = [{ fundingRate: "0.0002", fundingRateTimestamp: String(candles.at(-1)!.t - step * 2) }];
  market.trades = [{ execId: "t", price: String(candles.at(-1)!.c), size: "1", side: "Buy", time: String(candles.at(-1)!.t + 2_000) }];
  market.degraded = ["funding-history"];
  const now = candles.at(-1)!.t + step + 10_000;
  const rows = deriveDataHealthRows(market, "connected", now, null);
  assert.equal(getMarketSourceTimestamp(market, "orderbook"), candles.at(-1)!.t + 5_000);
  assert.ok(rows.some((row) => row.name === "ORDER BOOK FRESHNESS" && /s|ms|min/.test(row.value)));
  assert.ok(rows.some((row) => row.name === "CANDLE CONTINUITY" && row.detail.includes("duplicates")));
  assert.ok(rows.some((row) => row.name === "FALLBACKS" && row.detail.includes("funding-history")));
});

test("critical market health gate blocks loading, stale and degraded critical sources", () => {
  const now = Date.now();
  const latestClosedStart = Math.floor(now / step) * step - step;
  const candles = Array.from({ length: 90 }, (_, index) => {
    const t = latestClosedStart - (89 - index) * step;
    const o = 100 + index * 0.05;
    return { t, o, h: o + 0.14, l: o - 0.1, c: o + 0.06, v: 100 };
  });
  const market = testMarket(candles);
  const last = candles.at(-1)!;
  market.health.ticker = { status: "live", updatedAt: now };
  assert.equal(evaluateCriticalMarketHealth(market, last, now).passed, true);
  assert.equal(evaluateCriticalMarketHealth({ ...market, status: "loading" }, last, now).passed, false);
  assert.equal(evaluateCriticalMarketHealth({ ...market, status: "stale" }, last, now).reason, "Market snapshot is stale");
  assert.equal(evaluateCriticalMarketHealth({ ...market, health: { ...market.health, ticker: { status: "degraded", updatedAt: last.t, message: "Unavailable" } } }, last, now).passed, false);
  assert.equal(evaluateCriticalMarketHealth({ ...market, health: { ...market.health, ticker: { status: "live", updatedAt: now - 30_000 } } }, last, now).reason, "Ticker data is stale");
  assert.equal(evaluateCriticalMarketHealth(market, null, now).passed, false);
});

test("market snapshot assembly degrades optional Bybit sources but still returns a payload", () => {
  const receivedAt = step * 4 + 10_000;
  const payload = assembleMarketSnapshot([
    settled({ symbol: "BTCUSDT", list: [raw(step * 3, 103, 104, 102, 103.5), raw(step * 2, 102, 103, 101, 102.5), raw(step, 101, 102, 100, 101.5)] }),
    settled({ s: "BTCUSDT", b: [["103.4", "10"]], a: [["103.6", "12"]], ts: String(receivedAt - 5_000) }),
    settled({ list: [{ symbol: "BTCUSDT", lastPrice: "103.5", price24hPcnt: "0.01", turnover24h: "1000000", fundingRate: "0.0001", nextFundingTime: String(step * 5), openInterest: "1000" }] }),
    rejected("network down"),
    settled({ list: [{ symbol: "BTCUSDT", buyRatio: "0.5", sellRatio: "0.5", timestamp: String(step * 3) }] }),
    rejected("network down"),
    settled({ list: [{ symbol: "BTCUSDT", execId: "1", price: "103.5", size: "1", side: "Buy", time: String(receivedAt - 1_000) }] }),
  ], "BTCUSDT", "15", receivedAt);
  assert.equal(payload.status, "degraded");
  assert.ok(payload.degraded.includes("open-interest"));
  assert.ok(payload.degraded.includes("funding-history"));
  assert.equal(payload.health.openInterest.status, "degraded");
  assert.equal(payload.health.funding.status, "degraded");
  assert.equal(payload.health.klines.status, "live");
});

test("REST and WebSocket merge keeps the full window and selects each source by timestamp", () => {
  const candles = baseCandles(600);
  const next = testMarket(candles);
  next.receivedAt = candles.at(-1)!.t + step + 10_000;
  next.ticker.lastPrice = "200";
  next.health.ticker = { status: "live", updatedAt: next.receivedAt };
  const current = testMarket(candles.slice(-160));
  current.receivedAt = next.receivedAt - 1_000;
  current.ticker.lastPrice = "100";
  current.health.ticker = { status: "live", updatedAt: current.receivedAt };
  const merged = mergeMarketSnapshots(current, next);
  assert.equal(merged.klines.length, 500);
  assert.equal(merged.ticker.lastPrice, "200");
  assert.deepEqual(merged.klines.map((row) => Number(row[0])), [...merged.klines.map((row) => Number(row[0]))].sort((a, b) => b - a));
  const websocketNewer = { ...current, receivedAt: next.receivedAt + 1_000, health: { ...current.health, ticker: { status: "live" as const, updatedAt: next.receivedAt + 1_000 } } };
  assert.equal(mergeMarketSnapshots(websocketNewer, next).ticker.lastPrice, "100");
});

test("market snapshot assembly throws when an essential Bybit source is unavailable", () => {
  assert.throws(() => assembleMarketSnapshot([
    rejected("klines unavailable"),
    settled({ b: [["103.4", "10"]], a: [["103.6", "12"]], ts: String(step * 3) }),
    settled({ list: [{ lastPrice: "103.5", price24hPcnt: "0.01", turnover24h: "1000000", fundingRate: "0.0001", nextFundingTime: String(step * 4), openInterest: "1000" }] }),
    settled({ list: [] }),
    settled({ list: [] }),
    settled({ list: [] }),
    settled({ list: [] }),
  ], "BTCUSDT", "15", Date.now()), /Essential Bybit data unavailable: klines/);
});

test("scanner helper finalizes non-candidate rows and blocks live eligibility on MTF conflict", () => {
  const rows = finalizeScannerRows([
    {
      symbol: "BTCUSDT",
      interval: "15",
      candidate: {
        setup: "LIQUIDITY_RECLAIM_LONG",
        direction: "LONG",
        accepted: true,
        score: 80,
        riskReward: 2,
        rejectionReasons: [],
        stages: [],
      },
      validationStatus: "WALK_FORWARD_PASSED",
      validationFailedGates: [],
      mtfStatus: "conflict",
      mtfReasons: ["4h trend conflicts"],
      profitabilityAllowed: true,
      riskStatus: "APPROVED",
      liveAllowed: true,
      closedThrough: step * 100,
      error: null,
    },
    {
      symbol: "ETHUSDT",
      interval: "15",
      candidate: null,
      liveAllowed: false,
      closedThrough: step * 100,
      error: null,
    },
  ]);
  assert.equal(rows[0].liveAllowed, false);
  assert.equal(rows[0].formationStatus, "REJECTED");
  assert.equal(rows[0].status, "FILTERED");
  assert.ok(rows[0].rejections?.some((item) => item.code === "HIGHER_TIMEFRAME_CONFLICT"));
  assert.equal(rows[1].mtfStatus, "mixed");
  assert.equal(rows[1].formationStatus, "NO_SETUP");
  assert.equal(rows[1].status, "NO_SETUP");
  assert.ok(rows[1].rejections?.some((item) => item.code === "NO_VALID_SETUP"));
});

test("scanner data assessment distinguishes live, stale and structurally insufficient closed candles", () => {
  const live = assessScannerData({ candleCount: 60, minimumCandles: 60, duplicates: 0, invalid: 0, gaps: 0, latestOpenTime: step * 9, intervalMs: step, now: step * 10, maximumAgeIntervals: 2 });
  assert.deepEqual(live, { status: "LIVE", reason: "Closed-candle data is current and continuous", latestClosedAt: step * 10, ageMs: 0 });

  const stale = assessScannerData({ candleCount: 60, minimumCandles: 60, duplicates: 0, invalid: 0, gaps: 0, latestOpenTime: step * 6, intervalMs: step, now: step * 10, maximumAgeIntervals: 2 });
  assert.equal(stale.status, "STALE");
  assert.equal(stale.ageMs, step * 3);

  const insufficient = assessScannerData({ candleCount: 59, minimumCandles: 60, duplicates: 1, invalid: 2, gaps: 3, latestOpenTime: step * 9, intervalMs: step, now: step * 10, maximumAgeIntervals: 2 });
  assert.equal(insufficient.status, "INSUFFICIENT");
  assert.match(insufficient.reason, /59\/60 closed candles, 3 gaps, 1 duplicates, 2 invalid rows/);
});

test("scanner selects the newest exact versioned validation and ignores incompatible legacy cache entries", () => {
  const target = { symbol: "BTCUSDT", interval: "15", candles: 15_000, strategyVersion: "2.2.0", parameterVersion: "phase10", backtestVersion: "phase6" };
  const reference = (calculatedAt: number, overrides: Record<string, unknown> = {}) => ({
    calculatedAt,
    result: { symbol: "BTCUSDT", interval: "15", candles: 15_000, methodology: { strategyVersion: "2.2.0", parameterVersion: "phase10", backtestVersion: "phase6" }, ...overrides },
    decision: { setupEligibility: {} },
  });
  const selected = selectScannerValidation([
    reference(100),
    reference(400, { methodology: { strategyVersion: "2.1.0", parameterVersion: "legacy", backtestVersion: "phase5" } }),
    { ...reference(500), decision: {} },
    reference(300),
  ], target);
  assert.equal(selected?.calculatedAt, 300);
  assert.equal(selectScannerValidation([reference(100, { symbol: "ETHUSDT" })], target), null);
});

test("scanner exposes every mandatory Opportunity Scanner rejection category as a stable code", () => {
  const rows = finalizeScannerRows([
    {
      symbol: "BTCUSDT", interval: "15", candidate: null, dataStatus: "STALE", dataReason: "Stale data fixture", liveAllowed: false, error: null,
    },
    {
      symbol: "ETHUSDT", interval: "15", candidate: null, dataStatus: "INSUFFICIENT", dataReason: "Insufficient data fixture", liveAllowed: false, error: null,
    },
    {
      symbol: "SOLUSDT", interval: "15", candidate: null, dataStatus: "LIVE", liveAllowed: false, error: null,
    },
    {
      symbol: "BNBUSDT",
      interval: "15",
      dataStatus: "LIVE",
      candidate: {
        setup: "BREAKOUT_RETEST_LONG", direction: "LONG", accepted: false, score: 60, riskReward: 1.2,
        rejectionReasons: ["regime: RANGE", "volume: Volume 0.50×", "open interest confirmation unavailable", "risk-reward: Risk 5.00% · 1.2R"], stages: [],
      },
      validationStatus: "NOT_VALIDATED",
      validationFailedGates: ["validation-sample", "oos-expectancy", "drawdown", "sensitivity"],
      mtfStatus: "conflict",
      mtfAllowed: false,
      mtfReasons: ["4h trend conflicts"],
      liveAllowed: false,
      error: null,
    },
  ]);
  const codes = new Set(rows.flatMap((row) => row.rejections?.map((item) => item.code) ?? []));
  for (const code of [
    "STALE_DATA", "INSUFFICIENT_DATA", "NO_VALID_SETUP", "REGIME_MISMATCH", "HIGHER_TIMEFRAME_CONFLICT",
    "WEAK_VOLUME_CONFIRMATION", "WEAK_OI_CONFIRMATION", "POOR_RISK_REWARD", "LOW_SAMPLE_SIZE",
    "NEGATIVE_OOS_EXPECTANCY", "EXCESSIVE_DRAWDOWN", "UNSTABLE_PARAMETERS", "STRATEGY_NOT_VALIDATED",
  ]) assert.ok(codes.has(code as never), `missing rejection code ${code}`);
});

test("scanner diagnostics summarize unavailable data, filters and live-eligible rows", () => {
  const diagnostics = summarizeScannerDiagnostics([
    {
      symbol: "BTCUSDT",
      interval: "15",
      candidate: {
        setup: "LIQUIDITY_RECLAIM_LONG",
        direction: "LONG",
        accepted: false,
        score: 70,
        riskReward: 1.2,
        rejectionReasons: ["risk: Risk 5.00% · 1.2R", "volume: Volume 0.80×", "volatility: ATR 5.20%"],
        stages: [],
      },
      validationStatus: "OOS_FAILED",
      validationFailedGates: ["profit-factor"],
      mtfStatus: "conflict",
      mtfReasons: ["4h conflict"],
      liveAllowed: false,
      closedThrough: step * 100,
      error: null,
    },
    {
      symbol: "ETHUSDT",
      interval: "15",
      candidate: null,
      mtfStatus: "mixed",
      mtfReasons: ["No supported formation on the latest closed candle"],
      liveAllowed: false,
      closedThrough: step * 100,
      error: null,
    },
    {
      symbol: "SOLUSDT",
      interval: "15",
      candidate: null,
      liveAllowed: false,
      closedThrough: undefined,
      error: "Data unavailable",
    },
    {
      symbol: "BNBUSDT",
      interval: "15",
      candidate: {
        setup: "BREAKOUT_RETEST_LONG",
        direction: "LONG",
        accepted: true,
        score: 85,
        riskReward: 2,
        rejectionReasons: [],
        stages: [],
      },
      validationStatus: "WALK_FORWARD_PASSED",
      validationFailedGates: [],
      mtfStatus: "aligned",
      mtfReasons: [],
      profitabilityAllowed: true,
      riskStatus: "APPROVED",
      liveAllowed: true,
      closedThrough: step * 100,
      error: null,
    },
  ]);
  assert.equal(diagnostics.scanned, 4);
  assert.equal(diagnostics.dataUnavailable, 1);
  assert.equal(diagnostics.noFormation, 1);
  assert.equal(diagnostics.potentialSetups, 2);
  assert.equal(diagnostics.qualityRejected, 1);
  assert.equal(diagnostics.higherTimeframeConflict, 1);
  assert.equal(diagnostics.poorRiskReward, 1);
  assert.equal(diagnostics.weakVolume, 1);
  assert.equal(diagnostics.excessiveVolatility, 1);
  assert.equal(diagnostics.negativeOosExpectancy, 1);
  assert.equal(diagnostics.backtestRejected, 1);
  assert.equal(diagnostics.profitabilityFiltered, 0);
  assert.equal(diagnostics.riskFiltered, 0);
  assert.equal(diagnostics.liveEligible, 1);
});

test("scanner keeps profitability and account-risk publication gates separate", () => {
  const [row] = finalizeScannerRows([{
    symbol: "BTCUSDT", interval: "15",
    candidate: { setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG", accepted: true, score: 90, riskReward: 2, rejectionReasons: [], stages: [] },
    validationStatus: "WALK_FORWARD_PASSED", validationFailedGates: [], mtfStatus: "aligned", mtfReasons: [],
    profitabilityAllowed: true, riskStatus: "ACCOUNT_CONTEXT_REQUIRED", liveAllowed: false, error: null,
  }]);
  assert.equal(row.status, "FILTERED");
  assert.equal(row.liveAllowed, false);
  assert.ok(row.rejections?.some((item) => item.code === "RISK_NOT_APPROVED"));
  const diagnostics = summarizeScannerDiagnostics([row]);
  assert.equal(diagnostics.profitabilityFiltered, 0);
  assert.equal(diagnostics.riskFiltered, 1);
});

function settled<T extends Record<string, unknown>>(result: T): PromiseFulfilledResult<T> {
  return { status: "fulfilled", value: result };
}

function rejected(reason: string): PromiseRejectedResult {
  return { status: "rejected", reason: new Error(reason) };
}
