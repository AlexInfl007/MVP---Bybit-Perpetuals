import test from "node:test";
import assert from "node:assert/strict";
import { BybitOrderBook, type OrderBookStreamUpdate } from "../src/lib/bybit-stream.ts";
import type { OrderFlowBar } from "../src/lib/order-flow-engine.ts";
import { DEFAULT_WHALE_SETTINGS, WhaleTrackerEngine, classifyLargeTrade, validateWhaleHistory, type WhaleTrade } from "../src/lib/whale-tracker-engine.ts";

const now = 1_800_000_000_000;
const flow = (score = 55): OrderFlowBar => ({
  symbol: "BTCUSDT", intervalMs: 60_000, start: now, end: now + 60_000, finalized: false, openPrice: 100, closePrice: 101,
  takerBuyVolume: 100, takerSellVolume: 20, aggressiveDelta: 80, normalizedDelta: .66, cvd: 80, cvdSlope: 80, cvdAcceleration: 10,
  tradeCount: 50, averageTradeSize: 2.4, largeBuyVolume: 60, largeSellVolume: 5, bookPressure: .6, persistentImbalance: .5,
  additions: 30, cancellations: 10, executions: 120, replenishment: .5, absorption: .5, bullishAbsorption: .7, bearishAbsorption: 0,
  priceEfficiency: .5, openInterestChange: .02, buyLiquidationVolume: 0, sellLiquidationVolume: 10, completeness: 1, latencyMs: 10,
  score, confidence: 90, state: score > 0 ? "BUYING" : "SELLING", explanations: [], possibleSpoofing: false,
});
const trade = (id: string, side: "Buy" | "Sell", price: number, size: number, timestamp: number, sequence: number): WhaleTrade => ({
  id, symbol: "BTCUSDT", side, price, size, timestamp, sequence, notional: price * size, blockTrade: false,
});
const prime = (engine: WhaleTrackerEngine) => {
  for (let index = 0; index < 100; index += 1) engine.ingestTrade(trade(`normal-${index}`, index % 2 ? "Buy" : "Sell", 100, 10, now - 20_000 + index, index + 1), now);
  engine.ingestBook({ timestamp: now, bids: [[99.9, 200]], asks: [[100.1, 20]], updateId: 1, sequence: 1, engineTimestamp: now });
  engine.ingestOpenInterest(1_000, now - 1_000); engine.ingestOpenInterest(1_020, now);
};
const createLong = () => {
  const engine = new WhaleTrackerEngine("BTCUSDT", "1", { ...DEFAULT_WHALE_SETTINGS, sensitivity: "AGGRESSIVE", minimumConfidence: 40 });
  prime(engine);
  engine.ingestTrade(trade("large-1", "Buy", 100, 100, now + 1, 201), now + 1);
  engine.ingestTrade(trade("large-2", "Buy", 100.1, 110, now + 2, 202), now + 2);
  engine.ingestTrade(trade("large-3", "Buy", 100.2, 120, now + 3, 203), now + 3);
  return engine;
};
const createShort = () => {
  const engine = new WhaleTrackerEngine("BTCUSDT", "1", { ...DEFAULT_WHALE_SETTINGS, sensitivity: "AGGRESSIVE", minimumConfidence: 40 });
  prime(engine);
  engine.ingestTrade(trade("short-1", "Sell", 100, 100, now + 1, 211), now + 1);
  engine.ingestTrade(trade("short-2", "Sell", 99.9, 110, now + 2, 212), now + 2);
  engine.ingestTrade(trade("short-3", "Sell", 99.8, 120, now + 3, 213), now + 3);
  return engine;
};

test("adaptive large-trade detector uses rolling distribution rather than a fixed symbol threshold", () => {
  const baseline = Array.from({ length: 100 }, (_, index) => 950 + index % 10 * 10);
  assert.equal(classifyLargeTrade(1_000, baseline).classification, "NORMAL");
  assert.equal(classifyLargeTrade(10_000, baseline).classification, "EXTREME");
});

test("sequenced order book applies snapshot/delta/delete and rejects a gap", () => {
  const book = new BybitOrderBook();
  const update = (partial: Partial<OrderBookStreamUpdate>): OrderBookStreamUpdate => ({ type: "orderbook-update", symbol: "BTCUSDT", interval: "1", snapshot: false, bids: [], asks: [], updateId: 1, sequence: 1, exchangeTimestamp: now - 2, engineTimestamp: now - 5, receivedAt: now, ...partial });
  assert.deepEqual(book.apply(update({ snapshot: true, bids: [["100", "2"]], asks: [["101", "3"]] })), { status: "applied", bids: [["100", "2"]], asks: [["101", "3"]] });
  assert.deepEqual(book.apply(update({ updateId: 2, sequence: 2, bids: [["100", "0"], ["99", "4"]] })), { status: "applied", bids: [["99", "4"]], asks: [["101", "3"]] });
  assert.deepEqual(book.apply(update({ updateId: 4, sequence: 4 })), { status: "gap", expectedUpdateId: 3, actualUpdateId: 4 });
  assert.equal(book.diagnostics().state, "DISCONNECTED");
  assert.equal(book.diagnostics().gapCount, 1);
});

test("sequenced order book ignores duplicate and out-of-order deltas without corrupting state", () => {
  const book = new BybitOrderBook();
  const update = (partial: Partial<OrderBookStreamUpdate>): OrderBookStreamUpdate => ({ type: "orderbook-update", symbol: "BTCUSDT", interval: "1", snapshot: false, bids: [], asks: [], updateId: 10, sequence: 10, exchangeTimestamp: now - 2, engineTimestamp: now - 5, receivedAt: now, ...partial });
  book.apply(update({ snapshot: true, bids: [["100", "2"]], asks: [["101", "3"]] }));
  assert.deepEqual(book.apply(update({ bids: [["100", "99"]] })), { status: "ignored", reason: "duplicate" });
  assert.deepEqual(book.apply(update({ updateId: 11, sequence: 9, bids: [["100", "99"]] })), { status: "ignored", reason: "out-of-order" });
  assert.deepEqual(book.apply(update({ updateId: 11, sequence: 11, bids: [["100", "4"]] })), { status: "applied", bids: [["100", "4"]], asks: [["101", "3"]] });
  assert.deepEqual(book.diagnostics(now + 1_000), {
    state: "HEALTHY", synchronized: true, lastUpdateId: 11, lastSequence: 11, exchangeTimestamp: now - 2,
    engineTimestamp: now - 5, receivedAt: now, ageMs: 1_000, latencyMs: 5,
    duplicateCount: 1, outOfOrderCount: 1, gapCount: 0, reconnectCount: 0,
  });
  assert.equal(book.diagnostics(now + 16_000).state, "STALE");
  book.markDisconnected();
  assert.equal(book.diagnostics(now + 16_000).reconnectCount, 1);
});

test("execution clusters calculate VWAP and one large trade cannot create an entry", () => {
  const engine = new WhaleTrackerEngine("BTCUSDT", "1", { sensitivity: "AGGRESSIVE", minimumConfidence: 40 }); prime(engine);
  engine.ingestTrade(trade("single", "Buy", 100, 100, now + 1, 201), now + 1);
  const one = engine.update(flow(), now + 2);
  assert.equal(one.events.some((event) => event.state === "ENTRY_DETECTED"), false);
  const full = createLong().update(flow(), now + 4);
  const cluster = full.clusters.at(-1)!;
  assert.equal(cluster.tradeCount, 3);
  assert.ok(cluster.vwap > 100 && cluster.vwap < 100.2);
});

test("entry score creates an immutable probable LONG hypothesis with Whale VWAP", () => {
  const snapshot = createLong().update(flow(), now + 4);
  assert.ok(snapshot.long);
  assert.ok(snapshot.long.entryScore >= 0 && snapshot.long.entryScore <= 100);
  assert.ok(snapshot.long.whaleVwap >= snapshot.long.entryLow && snapshot.long.whaleVwap <= snapshot.long.entryHigh);
  assert.ok(snapshot.events.some((event) => event.state === "ENTRY_DETECTED"));
});

test("SHORT entry is symmetric and score families remain bounded", () => {
  const bearish = flow(-65); bearish.bullishAbsorption = 0; bearish.bearishAbsorption = .7; bearish.bookPressure = -.6;
  const snapshot = createShort().update(bearish, now + 4);
  assert.ok(snapshot.short);
  assert.ok(snapshot.short.entryScore >= 0 && snapshot.short.entryScore <= 100);
  assert.ok(snapshot.short.holdingScore >= 0 && snapshot.short.holdingScore <= 100);
  assert.ok(snapshot.short.exitScore >= 0 && snapshot.short.exitScore <= 100);
});

test("same-direction anomalous flow transitions through ADDING without repainting entry", () => {
  const engine = createLong(); const before = engine.update(flow(), now + 4);
  const entry = before.events.find((event) => event.state === "ENTRY_DETECTED")!;
  engine.ingestTrade(trade("add-1", "Buy", 100.15, 200, now + 5, 204), now + 5);
  const after = engine.update(flow(), now + 6);
  assert.ok(after.events.some((event) => event.state === "ADDING"));
  assert.deepEqual(after.events.find((event) => event.id === entry.id), entry);
  assert.ok(after.long!.observedAddedNotional > 0);
});

test("VWAP retest with absorption and replenishment records DEFENDING", () => {
  const engine = createLong(); engine.update(flow(), now + 4);
  engine.ingestBook({ timestamp: now + 5, bids: [[100, 500]], asks: [[100.1, 10]], updateId: 2, sequence: 2, engineTimestamp: now + 5 });
  engine.ingestTrade(trade("touch", "Sell", 100.1, .1, now + 5, 205), now + 5);
  const snapshot = engine.update(flow(), now + 6);
  assert.ok(snapshot.events.some((event) => event.state === "DEFENDING"));
  assert.ok(snapshot.long!.defenseLevels.length > 0);
});

test("opposite cluster produces partial exit and strong contraction can produce forced exit", () => {
  const engine = createLong(); engine.update(flow(), now + 4);
  for (let index = 0; index < 3; index += 1) engine.ingestTrade(trade(`exit-${index}`, "Sell", 99.8 - index * .02, 180, now + 10 + index, 300 + index), now + 10 + index);
  const partial = engine.update(flow(-70), now + 14);
  assert.ok(partial.long!.exitScore >= 0 && partial.long!.exitScore <= 100);
  assert.ok(partial.events.some((event) => event.state === "PARTIAL_EXIT" || event.state === "EXIT_DETECTED"));
  engine.ingestOpenInterest(900, now + 15); engine.ingestLiquidation("Buy", 1_000_000, now + 15);
  engine.ingestTrade(trade("break", "Sell", 98, 1, now + 15, 400), now + 15);
  const forced = engine.update(flow(-90), now + 16);
  assert.ok(forced.events.some((event) => event.state === "POSSIBLE_FORCED_EXIT" || event.state === "EXIT_DETECTED"));
});

test("stale data lowers quality and transitions an existing hypothesis to LOST_TRACK", () => {
  const engine = createLong(); engine.update(flow(), now + 4);
  const snapshot = engine.update(flow(), now + 120_000);
  assert.equal(snapshot.stale, true);
  assert.ok(snapshot.events.some((event) => event.state === "LOST_TRACK"));
});

test("an early VWAP loss without OI exit confirmation preserves the entry and records FAILED", () => {
  const engine = createLong();
  const entered = engine.update(flow(), now + 4).events.find((event) => event.state === "ENTRY_DETECTED")!;
  engine.ingestBook({ timestamp: now + 5, bids: [[97.9, 10]], asks: [[98.1, 500]], updateId: 2, sequence: 2, engineTimestamp: now + 5 });
  engine.ingestTrade(trade("failed-price", "Sell", 98, .01, now + 5, 204), now + 5);
  const bearish = flow(-100); bearish.bullishAbsorption = 0; bearish.bookPressure = -1;
  const snapshot = engine.update(bearish, now + 6);
  assert.ok(snapshot.events.some((event) => event.state === "FAILED"));
  assert.deepEqual(snapshot.events.find((event) => event.id === entered.id), entered);
});

test("balanced opposing clusters expose WHALE CONFLICT without forcing an entry", () => {
  const engine = new WhaleTrackerEngine("BTCUSDT", "1", { sensitivity: "AGGRESSIVE", minimumConfidence: 40 });
  for (let index = 0; index < 100; index += 1) engine.ingestTrade(trade(`base-${index}`, index % 2 ? "Buy" : "Sell", 100, 10, now - 10_000 + index, index + 1), now);
  engine.ingestBook({ timestamp: now, bids: [[99.9, 100]], asks: [[100.1, 100]], updateId: 1, sequence: 1, engineTimestamp: now });
  engine.ingestOpenInterest(1_000, now - 1); engine.ingestOpenInterest(1_000, now);
  for (let index = 0; index < 3; index += 1) {
    const buyAt = now + index * 2 + 1, sellAt = buyAt + 1;
    engine.ingestTrade(trade(`bull-${index}`, "Buy", 100 + index * .01, 100, buyAt, 200 + index * 2), buyAt);
    engine.ingestTrade(trade(`bear-${index}`, "Sell", 100 - index * .01, 100, sellAt, 201 + index * 2), sellAt);
  }
  const neutral = flow(0); neutral.bullishAbsorption = .7; neutral.bearishAbsorption = .7; neutral.bookPressure = 0;
  const snapshot = engine.update(neutral, now + 10);
  assert.equal(snapshot.conflict, true);
  assert.equal(snapshot.context, "no clear whale edge");
  assert.equal(snapshot.events.some((event) => event.state === "ENTRY_DETECTED"), false);
});

test("trade deduplication, old-symbol rejection and sequence regression are fail-closed", () => {
  const engine = new WhaleTrackerEngine("BTCUSDT", "1"); const item = trade("same", "Buy", 100, 1, now, 10);
  assert.equal(engine.ingestTrade(item, now), true); assert.equal(engine.ingestTrade(item, now), false);
  assert.equal(engine.ingestTrade({ ...item, id: "wrong", symbol: "ETHUSDT" }, now), false);
  assert.equal(engine.ingestTrade({ ...item, id: "old", sequence: 9 }, now), false);
  const snapshot = engine.update(null, now);
  assert.equal(snapshot.duplicateTrades, 1); assert.equal(snapshot.rejectedOldSymbolEvents, 1); assert.equal(snapshot.sequenceHealthy, false);
});

test("historical validation refuses OHLCV-sized samples without microstructure entries", () => {
  assert.equal(validateWhaleHistory([]).status, "INSUFFICIENT_MICROSTRUCTURE_HISTORY");
});
