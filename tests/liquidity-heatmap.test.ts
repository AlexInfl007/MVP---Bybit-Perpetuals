import test from "node:test";
import assert from "node:assert/strict";
import { heatmapIntensity, LiquidityHeatmapBuffer } from "../src/lib/liquidity-heatmap.ts";

test("liquidity heatmap replaces the live second and keeps a bounded frame window", () => {
  const buffer = new LiquidityHeatmapBuffer("BTCUSDT", 1_000, 2, 2);
  buffer.ingest(1_100, [[100, 1]], [[101, 2]]);
  buffer.ingest(1_900, [[100, 3]], [[101, 4]]);
  assert.equal(buffer.snapshot().length, 1);
  assert.equal(buffer.snapshot()[0].levels[0].quantity, 3);
  buffer.ingest(2_100, [[99, 5]], [[102, 6]]);
  buffer.ingest(3_100, [[98, 7]], [[103, 8]]);
  assert.deepEqual(buffer.snapshot().map((frame) => frame.timestamp), [2_000, 3_000]);
});

test("liquidity heatmap rejects invalid levels and caps depth per side", () => {
  const buffer = new LiquidityHeatmapBuffer("BTCUSDT", 1_000, 10, 1);
  buffer.ingest(1_100, [[100, 2], [99, 3]], [[101, 4], [102, 5], [103, 0]]);
  assert.deepEqual(buffer.snapshot()[0].levels, [
    { price: 100, quantity: 2, side: "bid" },
    { price: 101, quantity: 4, side: "ask" },
  ]);
  const snapshot = buffer.snapshot();
  snapshot[0].levels[0].quantity = 999;
  assert.equal(buffer.snapshot()[0].levels[0].quantity, 2);
});

test("heatmap intensity is log-scaled and bounded", () => {
  assert.equal(heatmapIntensity(0, 100), 0);
  assert.equal(heatmapIntensity(100, 100), 1);
  assert.ok(heatmapIntensity(10, 100) > 0 && heatmapIntensity(10, 100) < 1);
  assert.equal(heatmapIntensity(1_000, 100), 1);
});
