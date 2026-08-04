import test from "node:test";
import assert from "node:assert/strict";
import { deriveMarketRead } from "../src/lib/market-read.ts";

test("market read fails closed on weak data or evidence agreement", () => {
  assert.equal(deriveMarketRead(80, 10, 54, 90), "INSUFFICIENT");
  assert.equal(deriveMarketRead(80, 10, 90, 39), "INSUFFICIENT");
  assert.equal(deriveMarketRead(Number.NaN, 10, 90, 90), "INSUFFICIENT");
});

test("market read describes pressure balance without claiming probability", () => {
  assert.equal(deriveMarketRead(60, 30, 80, 70), "BULLISH");
  assert.equal(deriveMarketRead(30, 60, 80, 70), "BEARISH");
  assert.equal(deriveMarketRead(51, 45, 80, 70), "BALANCED");
});
