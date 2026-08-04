import test from "node:test";
import assert from "node:assert/strict";
import { aggregateBookLevels, cumulativeBookLevels, groupTradeBursts, orderFlowWorkspaceStorageKey, TradeTapeBuffer, type TradeTapeItem } from "../src/lib/order-flow-workspace.ts";

const trade = (id: string, side: "Buy" | "Sell", price: number, quantity: number, timestamp: number): TradeTapeItem => ({
  id, symbol: "BTCUSDT", side, price, quantity, notional: price * quantity, timestamp, sequence: null, blockTrade: false,
});

test("trade tape is deduplicated, ordered newest-first and strictly bounded", () => {
  const buffer = new TradeTapeBuffer(3);
  buffer.ingest([trade("2", "Buy", 100, 2, 2), trade("1", "Sell", 99, 1, 1), trade("2", "Buy", 100, 2, 2)]);
  buffer.ingest([trade("4", "Buy", 102, 1, 4), trade("3", "Sell", 101, 1, 3)]);
  assert.deepEqual(buffer.snapshot().map((item) => item.id), ["4", "3", "2"]);
});

test("trade burst grouping is side, time and price bounded and calculates VWAP", () => {
  const bursts = groupTradeBursts([
    trade("3", "Sell", 101, 1, 1_300),
    trade("2", "Buy", 100.005, 3, 1_150),
    trade("1", "Buy", 100, 1, 1_000),
  ], 250, 1);
  assert.equal(bursts.length, 2);
  assert.equal(bursts[0].side, "Sell");
  assert.equal(bursts[1].trades, 2);
  assert.equal(bursts[1].quantity, 4);
  assert.ok(Math.abs(bursts[1].price - 100.00375) < 1e-9);
});

test("DOM aggregation rounds away from the spread and combines quantity", () => {
  const bids = aggregateBookLevels([[100.09, 2], [100.01, 3], [99.99, 1]], "bid", .01, 10, 10);
  const asks = aggregateBookLevels([[100.11, 2], [100.19, 3], [100.21, 0]], "ask", .01, 10, 10);
  assert.deepEqual(bids.map((item) => [item.price, item.quantity]), [[100, 5], [99.9, 1]]);
  assert.deepEqual(asks.map((item) => [item.price, item.quantity]), [[100.2, 5]]);
});

test("DOM cumulative column runs from best price outward", () => {
  const levels = cumulativeBookLevels([
    { price: 100, quantity: 2, notional: 200 },
    { price: 99, quantity: 3, notional: 297 },
  ]);
  assert.deepEqual(levels.map((item) => [item.cumulativeQuantity, item.cumulativeNotional]), [[2, 200], [5, 497]]);
});

test("DOM preferences use an independent normalized key for every symbol", () => {
  assert.equal(orderFlowWorkspaceStorageKey(" btcusdt "), "axiom-flow:workspace:v3:BTCUSDT");
  assert.notEqual(orderFlowWorkspaceStorageKey("BTCUSDT"), orderFlowWorkspaceStorageKey("ETHUSDT"));
});
