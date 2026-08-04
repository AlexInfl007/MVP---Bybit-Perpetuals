import test from "node:test";
import assert from "node:assert/strict";
import { ORDER_FLOW_EVENT_CONFIG, OrderFlowEventEngine } from "../src/lib/order-flow-events.ts";
import type { OrderBookSample, PublicTrade } from "../src/lib/order-flow-engine.ts";

const book = (timestamp: number, bidWall = 1, askDepth = 1, updateId = timestamp): OrderBookSample => ({
  timestamp, updateId, sequence: updateId, engineTimestamp: timestamp,
  bids: [[100, bidWall], [99, 1], [98, 1], [97, 1], [96, 1]],
  asks: [[101, askDepth], [102, askDepth], [103, askDepth], [104, askDepth], [105, askDepth]],
});
const trade = (id: string, timestamp: number, price: number, size: number, side: "Buy" | "Sell"): PublicTrade => ({ id, timestamp, price, size, side, symbol: "BTCUSDT", sequence: null });

test("persistent outsized visible level becomes a versioned liquidity-wall observation", () => {
  const engine = new OrderFlowEventEngine("BTCUSDT");
  engine.ingestBook(book(1_000, 10));
  engine.ingestBook(book(1_300, 10));
  engine.ingestBook(book(1_600, 10));
  const event = engine.snapshot().find((item) => item.type === "LIQUIDITY_WALL");
  assert.equal(event?.state, "PERSISTENT");
  assert.equal(event?.detectorVersion, ORDER_FLOW_EVENT_CONFIG.version);
  assert.equal(event?.snapshotRef.updateId, 1_600);
  assert.match(event?.invalidation ?? "", /Invalidated/);
});

test("large visible reduction without matched execution is classified as liquidity pull", () => {
  const engine = new OrderFlowEventEngine("BTCUSDT");
  engine.ingestBook(book(1_000, 10));
  engine.ingestBook(book(1_300, 10));
  engine.ingestBook(book(1_600, 10));
  engine.ingestBook(book(4_000, 1));
  const event = engine.snapshot().find((item) => item.type === "LIQUIDITY_PULL");
  assert.ok(event);
  assert.equal(event.metrics.matchedExecutedVolume, 0);
  assert.ok(Number(event.metrics.reductionRatio) >= 0.7);
});

test("visible recovery after a tested reduction emits refill evidence", () => {
  const engine = new OrderFlowEventEngine("BTCUSDT");
  engine.ingestBook(book(1_000, 10));
  engine.ingestBook(book(1_300, 5));
  engine.ingestTrade(trade("hit", 1_400, 100, 2, "Sell"));
  engine.ingestBook(book(1_600, 9));
  const event = engine.snapshot().find((item) => item.type === "REFILL");
  assert.ok(event);
  assert.equal(event?.state, "REFILLED");
  assert.ok(Number(event?.metrics.executedVolume) >= 2);
});

test("top-five depth collapse is detected relative to rolling depth", () => {
  const engine = new OrderFlowEventEngine("BTCUSDT");
  for (let index = 0; index < 5; index += 1) engine.ingestBook(book(1_000 + index * 100, 5, 5));
  engine.ingestBook(book(1_600, 5, 0.5));
  const event = engine.snapshot().find((item) => item.type === "LIQUIDITY_VACUUM" && item.side === "ask");
  assert.ok(event);
  assert.ok(Number(event?.metrics.depthRatio) < ORDER_FLOW_EVENT_CONFIG.vacuumDepthRatio);
});

test("aggressive prints through several prices form a bounded sweep observation", () => {
  const engine = new OrderFlowEventEngine("BTCUSDT");
  engine.ingestBook(book(1_000));
  engine.ingestTrade(trade("1", 2_000, 101, 1, "Buy"));
  engine.ingestTrade(trade("2", 2_100, 101.5, 1, "Buy"));
  engine.ingestTrade(trade("3", 2_200, 102, 1, "Buy"));
  engine.ingestTrade(trade("4", 2_300, 102.5, 1, "Buy"));
  const event = engine.snapshot().find((item) => item.type === "SWEEP");
  assert.ok(event);
  assert.equal(event?.metrics.distinctPrices, 4);
  assert.ok((event?.durationMs ?? Infinity) <= ORDER_FLOW_EVENT_CONFIG.sweepWindowMs);
});

test("heavy aggressive flow with low displacement is reported as absorption context", () => {
  const engine = new OrderFlowEventEngine("BTCUSDT");
  engine.ingestBook(book(1_000, 1, 10));
  for (let index = 0; index < 12; index += 1) engine.ingestTrade(trade(`base-${index}`, 1_100 + index * 10, 101, 0.1, "Buy"));
  for (let index = 0; index < 4; index += 1) engine.ingestTrade(trade(`large-${index}`, 3_000 + index * 100, 101, 2, "Buy"));
  const event = engine.snapshot().find((item) => item.type === "ABSORPTION");
  assert.ok(event);
  assert.ok(Number(event?.metrics.priceDisplacementBps) <= 1.5);
  assert.match(event?.invalidation ?? "", /stale book/);
});
