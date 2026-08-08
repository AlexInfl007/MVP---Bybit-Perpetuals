import test from "node:test";
import assert from "node:assert/strict";
import { panChartLogicalRange, restoreChartLogicalRange, zoomChartLogicalRange } from "../src/lib/chart-viewport.ts";

test("restored chart viewport remains ordered when saved indices are beyond current history", () => {
  const range = restoreChartLogicalRange({ from: 5_000, to: 5_200 }, 300);

  assert.deepEqual(range, { from: 200, to: 400 });
  assert.ok(range.from < range.to);
});

test("restored chart viewport preserves a valid saved range", () => {
  assert.deepEqual(restoreChartLogicalRange({ from: 40, to: 140 }, 300), { from: 40, to: 140 });
});

test("restored chart viewport falls back for corrupt persisted values", () => {
  assert.deepEqual(restoreChartLogicalRange({ from: 20, to: 10 }, 300), { from: 120, to: 308 });
  assert.deepEqual(restoreChartLogicalRange({ from: Number.NaN, to: 10 }, 50), { from: 0, to: 58 });
});

test("zoom keeps the current viewport center instead of snapping to the latest candle", () => {
  assert.deepEqual(zoomChartLogicalRange({ from: 100, to: 200 }, 2), { from: 125, to: 175 });
  assert.deepEqual(zoomChartLogicalRange({ from: 100, to: 200 }, .5), { from: 50, to: 250 });
});

test("pan shifts the complete viewport without changing its width", () => {
  assert.deepEqual(panChartLogicalRange({ from: 100, to: 200 }, -1), { from: 80, to: 180 });
  assert.deepEqual(panChartLogicalRange({ from: 100, to: 200 }, 1), { from: 120, to: 220 });
});
