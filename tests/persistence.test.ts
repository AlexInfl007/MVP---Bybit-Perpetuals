import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { addDurableSetMember, getDurableJson, getDurableSetMembers, getDurableStoreStatus, probeDurableStore, setDurableJson, withDurableLock } from "../src/lib/durable-store.ts";
import { mergeJournalSnapshot, type JournalSignal } from "../src/lib/journal-store.ts";
import { mergeJournalClientRecords } from "../src/lib/journal-client.ts";
import type { PaperBacktestReference, PaperTrade } from "../src/lib/paper-trading.ts";

test("filesystem durable store round-trips JSON, sets and serialized updates", async () => {
  const previousBackend = process.env.PERSISTENCE_BACKEND, previousDirectory = process.env.PERSISTENCE_DIR;
  process.env.PERSISTENCE_BACKEND = "filesystem";
  process.env.PERSISTENCE_DIR = await mkdtemp(path.join(tmpdir(), "axiom-flow-persistence-"));
  try {
    await setDurableJson("fixture", { value: 7 });
    assert.deepEqual(await getDurableJson("fixture"), { value: 7 });
    await Promise.all([addDurableSetMember("owners", "b"), addDurableSetMember("owners", "a")]);
    assert.deepEqual(await getDurableSetMembers("owners"), ["a", "b"]);
    let counter = 0;
    await Promise.all(Array.from({ length: 12 }, () => withDurableLock("counter", async () => { const current = counter; await Promise.resolve(); counter = current + 1; })));
    assert.equal(counter, 12);
    assert.equal((await probeDurableStore()).durable, true);
  } finally {
    if (previousBackend === undefined) delete process.env.PERSISTENCE_BACKEND; else process.env.PERSISTENCE_BACKEND = previousBackend;
    if (previousDirectory === undefined) delete process.env.PERSISTENCE_DIR; else process.env.PERSISTENCE_DIR = previousDirectory;
  }
});

test("production persistence fails closed when no backend is configured", () => {
  const env = process.env as Record<string, string | undefined>;
  const previousNodeEnv = process.env.NODE_ENV, previousBackend = process.env.PERSISTENCE_BACKEND;
  const previousUrl = process.env.UPSTASH_REDIS_REST_URL, previousToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  env.NODE_ENV = "production";
  delete process.env.PERSISTENCE_BACKEND; delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
  try { assert.deepEqual(getDurableStoreStatus(), { backend: "unavailable", configured: false, shared: false, durable: false, detail: "Set PERSISTENCE_BACKEND=redis or explicitly configure filesystem persistence" }); }
  finally {
    if (previousNodeEnv === undefined) delete env.NODE_ENV; else env.NODE_ENV = previousNodeEnv;
    if (previousBackend === undefined) delete process.env.PERSISTENCE_BACKEND; else process.env.PERSISTENCE_BACKEND = previousBackend;
    if (previousUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL; else process.env.UPSTASH_REDIS_REST_URL = previousUrl;
    if (previousToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN; else process.env.UPSTASH_REDIS_REST_TOKEN = previousToken;
  }
});

test("journal merge preserves immutable signal and paper history while allowing forward lifecycle updates", () => {
  const ownerId = "123e4567-e89b-42d3-a456-426614174000";
  const signal = { id: "signal-1", status: "CONFIRMED", createdAt: 1_000, symbol: "BTCUSDT", interval: "15", price: 100, stop: 98, target: 104 } satisfies JournalSignal;
  const baseline: PaperBacktestReference = { trades: 40, expectancyR: 0.4, expectancyCiLow: 0.1, expectancyCiHigh: 0.8, profitFactor: 1.6, maxDrawdownR: 4, signalFrequencyPerDay: 1 };
  const paper = {
    id: "paper-1", symbol: "BTCUSDT", interval: "15", setup: "LIQUIDITY_RECLAIM_LONG", direction: "LONG",
    strategyVersion: "2.2.0", parameterVersion: "phase5", paperVersion: "phase8", status: "OPEN", signalTime: 1_000,
    observedAt: 1_100, lastObservedAt: 1_100, fundingCoverageComplete: true, expiresAt: 10_000,
    immutablePlan: { entry: 100, stop: 98, target: 104 }, availablePriceAfterSignal: 100, fillPrice: 100.05,
    quantity: 1, riskAmount: 2, spreadBps: 3, entryLatencyMs: 100, entrySlippageBps: 5, exitSlippageBps: null,
    feeBpsPerSide: 6, entryFee: 0.06, exitFee: 0, fundingCost: 0, fundingSettlements: [], grossPnl: null,
    netPnl: null, resultR: null, paperVsBacktestR: null, exitTime: null, exitPrice: null,
    featureSnapshot: { regime: "TREND_UP", atrPercent: 1, relativeVolume: 1.2, score: 80, dataQuality: 95 }, backtestReference: baseline,
  } satisfies PaperTrade;
  const initial = mergeJournalSnapshot(null, { signals: [signal], paperTrades: [paper] }, ownerId, 2_000);
  const updated = mergeJournalSnapshot(initial, {
    signals: [{ ...signal, status: "ACTIVE", price: 999 }],
    paperTrades: [{ ...paper, status: "TARGET_REACHED", lastObservedAt: 2_000, exitTime: 2_000, exitPrice: 104, grossPnl: 3.95, netPnl: 3.83, resultR: 1.915, paperVsBacktestR: 1.515 }],
  }, ownerId, 3_000);
  assert.equal(updated.signals[0].price, 100, "immutable signal price cannot be rewritten");
  assert.equal(updated.signals[0].status, "CONFIRMED", "a rejected immutable rewrite cannot smuggle a lifecycle update");
  assert.equal(updated.paperTrades[0].status, "TARGET_REACHED");
  const rewritten = mergeJournalSnapshot(updated, { signals: [], paperTrades: [{ ...updated.paperTrades[0], immutablePlan: { entry: 100, stop: 90, target: 104 }, status: "STOPPED" }] }, ownerId, 4_000);
  assert.deepEqual(rewritten.paperTrades[0].immutablePlan, paper.immutablePlan);
  assert.equal(rewritten.paperTrades[0].status, "TARGET_REACHED");
  const active = mergeJournalSnapshot(initial, { signals: [{ ...signal, status: "ACTIVE" }], paperTrades: [] }, ownerId, 4_500);
  assert.equal(active.signals[0].status, "ACTIVE");
  const backwards = mergeJournalSnapshot(active, { signals: [{ ...signal, status: "CONFIRMED" }], paperTrades: [] }, ownerId, 5_000);
  assert.equal(backwards.signals[0].status, "ACTIVE", "signal lifecycle cannot move backwards");
  assert.deepEqual(mergeJournalClientRecords([{ id: "local", value: 2 }], [{ id: "remote", value: 1 }]).map((item) => item.id).sort(), ["local", "remote"]);
});

test("journal upgrades an observed signal to confirmed without losing its identity", () => {
  const ownerId = "123e4567-e89b-42d3-a456-426614174000";
  const observed = {
    id: "observed-BTCUSDT-15-1000-setup", status: "FORMING", confirmationStatus: "UNCONFIRMED",
    createdAt: 1_000, symbol: "BTCUSDT", interval: "15", price: 100, stop: 98, target: 104,
    rejectionReasons: ["Risk account inputs are incomplete"],
  } satisfies JournalSignal;
  const initial = mergeJournalSnapshot(null, { signals: [observed], paperTrades: [] }, ownerId, 2_000);
  const upgraded = mergeJournalSnapshot(initial, { signals: [{
    ...observed, status: "CONFIRMED", confirmationStatus: "CONFIRMED", rejectionReasons: [],
    paperTradeId: "paper-1", historicalEvidence: { trades: 42 },
  }], paperTrades: [] }, ownerId, 3_000);
  assert.equal(upgraded.signals.length, 1);
  assert.equal(upgraded.signals[0].id, observed.id);
  assert.equal(upgraded.signals[0].status, "CONFIRMED");
  assert.equal(upgraded.signals[0].confirmationStatus, "CONFIRMED");
  assert.deepEqual(upgraded.signals[0].rejectionReasons, []);
  assert.equal(upgraded.signals[0].paperTradeId, "paper-1");
});
