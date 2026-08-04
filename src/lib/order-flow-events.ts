import type { OrderBookSample, PublicTrade } from "./order-flow-engine.ts";

export const ORDER_FLOW_EVENT_CONFIG = Object.freeze({
  version: "ofe-1.0.0",
  maxEvents: 200,
  maxTrades: 1_000,
  cooldownMs: 2_000,
  wallSizeMultiple: 3,
  wallMinSamples: 3,
  wallMinDurationMs: 500,
  pullRatio: 0.7,
  refillRecoveryRatio: 0.6,
  vacuumDepthRatio: 0.4,
  flipImbalance: 0.25,
  sweepWindowMs: 500,
  absorptionWindowMs: 1_000,
});

export type OrderFlowEventType =
  | "LIQUIDITY_WALL"
  | "ABSORPTION"
  | "REFILL"
  | "ICEBERG_CANDIDATE"
  | "SPOOFING_CANDIDATE"
  | "LIQUIDITY_PULL"
  | "LIQUIDITY_VACUUM"
  | "ORDER_BOOK_FLIP"
  | "EXHAUSTION"
  | "SWEEP";

export type WallState = "NEW" | "PERSISTENT" | "TESTED" | "PARTIALLY_FILLED" | "REFILLED" | "PULLED" | "CONSUMED" | "INVALIDATED";

export type OrderFlowEvent = {
  id: string;
  detectorVersion: string;
  type: OrderFlowEventType;
  symbol: string;
  timestamp: number;
  side: "bid" | "ask" | "buy" | "sell" | "both";
  priceLow: number;
  priceHigh: number;
  confidence: number;
  durationMs: number;
  state?: WallState;
  metrics: Record<string, number | string | boolean>;
  evidence: string[];
  invalidation: string;
  snapshotRef: { updateId: number | null; sequence: number | null; timestamp: number };
};

type LevelState = {
  side: "bid" | "ask";
  price: number;
  firstSeen: number;
  lastSeen: number;
  initialSize: number;
  maxSize: number;
  lastSize: number;
  minimumSize: number;
  samples: number;
  executed: number;
  refillCount: number;
  wallEmitted: boolean;
};

const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const levelKey = (side: "bid" | "ask", price: number) => `${side}:${price}`;
const oppositeBookSide = (tradeSide: "Buy" | "Sell") => tradeSide === "Buy" ? "ask" : "bid";

/**
 * Stateful, bounded detector for observable public-L50 microstructure events.
 * It cannot identify hidden liquidity or queue identity; candidate labels preserve that uncertainty.
 */
export class OrderFlowEventEngine {
  private readonly symbol: string;
  private events: OrderFlowEvent[] = [];
  private trades: PublicTrade[] = [];
  private levels = new Map<string, LevelState>();
  private depthHistory: Array<{ bid: number; ask: number; timestamp: number }> = [];
  private imbalanceHistory: number[] = [];
  private cooldowns = new Map<string, number>();
  private latestBook: OrderBookSample | null = null;
  private eventSequence = 0;

  constructor(symbol: string) { this.symbol = symbol; }

  private emit(input: Omit<OrderFlowEvent, "id" | "detectorVersion" | "symbol">, key: string) {
    const previous = this.cooldowns.get(key) ?? -Infinity;
    if (input.timestamp - previous < ORDER_FLOW_EVENT_CONFIG.cooldownMs) return;
    this.cooldowns.set(key, input.timestamp);
    this.eventSequence += 1;
    this.events.unshift({ ...input, id: `${this.symbol}:${input.timestamp}:${this.eventSequence}`, detectorVersion: ORDER_FLOW_EVENT_CONFIG.version, symbol: this.symbol });
    if (this.events.length > ORDER_FLOW_EVENT_CONFIG.maxEvents) this.events.length = ORDER_FLOW_EVENT_CONFIG.maxEvents;
  }

  private snapshotRef(sample = this.latestBook) {
    return { updateId: sample?.updateId ?? null, sequence: sample?.sequence ?? null, timestamp: sample?.timestamp ?? Date.now() };
  }

  private recentExecuted(side: "bid" | "ask", price: number, since: number, now: number) {
    const tolerance = Math.max(price * 0.00002, Number.EPSILON);
    return this.trades.filter((trade) => trade.timestamp >= since && trade.timestamp <= now && oppositeBookSide(trade.side) === side && Math.abs(trade.price - price) <= tolerance)
      .reduce((sum, trade) => sum + trade.size, 0);
  }

  ingestTrade(trade: PublicTrade) {
    if (trade.symbol !== this.symbol || !(trade.price > 0) || !(trade.size > 0)) return;
    if (this.trades.some((item) => item.id === trade.id)) return;
    this.trades.push({ ...trade });
    this.trades.sort((a, b) => a.timestamp - b.timestamp);
    if (this.trades.length > ORDER_FLOW_EVENT_CONFIG.maxTrades) this.trades.splice(0, this.trades.length - ORDER_FLOW_EVENT_CONFIG.maxTrades);
    for (const level of this.levels.values()) {
      if (oppositeBookSide(trade.side) === level.side && Math.abs(trade.price - level.price) <= level.price * 0.00002) level.executed += trade.size;
    }
    this.detectTradeEvents(trade.timestamp, trade.side);
  }

  private detectTradeEvents(now: number, side: "Buy" | "Sell") {
    const window = this.trades.filter((trade) => trade.side === side && trade.timestamp >= now - ORDER_FLOW_EVENT_CONFIG.absorptionWindowMs && trade.timestamp <= now);
    if (window.length < 4) return;
    const prices = window.map((trade) => trade.price);
    const sizes = window.map((trade) => trade.size);
    const priceLow = Math.min(...prices), priceHigh = Math.max(...prices);
    const rangeBps = priceLow > 0 ? (priceHigh - priceLow) / priceLow * 10_000 : Infinity;
    const totalSize = sizes.reduce((sum, value) => sum + value, 0);
    const historicalSize = median(this.trades.slice(-200).map((trade) => trade.size)) || median(sizes);
    const quality = clamp(Math.round(45 + window.length * 4 + totalSize / Math.max(historicalSize, 1e-9) * 2), 0, 95);
    const short = window.filter((trade) => trade.timestamp >= now - ORDER_FLOW_EVENT_CONFIG.sweepWindowMs);
    const distinctPrices = new Set(short.map((trade) => trade.price)).size;
    if (short.length >= 4 && distinctPrices >= 3) {
      this.emit({ type: "SWEEP", timestamp: now, side: side === "Buy" ? "buy" : "sell", priceLow, priceHigh, confidence: quality,
        durationMs: short.at(-1)!.timestamp - short[0].timestamp,
        metrics: { tradeCount: short.length, distinctPrices, executedVolume: short.reduce((sum, trade) => sum + trade.size, 0), rangeBps },
        evidence: [`${short.length} aggressive ${side.toLowerCase()} trades crossed ${distinctPrices} prices inside ${ORDER_FLOW_EVENT_CONFIG.sweepWindowMs} ms`],
        invalidation: "Invalid if trade sequence is incomplete or aggressor-side classification is unavailable.", snapshotRef: this.snapshotRef() }, `SWEEP:${side}`);
    }
    if (rangeBps <= 1.5 && totalSize >= historicalSize * 8) {
      const bookSide = oppositeBookSide(side);
      const nearby = [...this.levels.values()].filter((level) => level.side === bookSide && level.lastSeen >= now - 1_500 && Math.abs(level.price - prices.at(-1)!) <= level.price * 0.00015);
      const refills = nearby.reduce((sum, level) => sum + level.refillCount, 0);
      this.emit({ type: "ABSORPTION", timestamp: now, side: bookSide, priceLow, priceHigh, confidence: clamp(quality + Math.min(10, refills * 5), 0, 98),
        durationMs: window.at(-1)!.timestamp - window[0].timestamp,
        metrics: { aggressiveSide: side, executedVolume: totalSize, tradeCount: window.length, priceDisplacementBps: rangeBps, refillCount: refills, persistentLevels: nearby.length },
        evidence: [`Aggressive volume reached ${(totalSize / Math.max(historicalSize, 1e-9)).toFixed(1)}× median trade size while price moved ${rangeBps.toFixed(2)} bps`, `${nearby.length} opposing book levels persisted nearby`],
        invalidation: "Invalid if missing trades, stale book data, or subsequent displacement shows the level did not resist flow.", snapshotRef: this.snapshotRef() }, `ABSORPTION:${side}`);
    } else if (window.length >= 6 && totalSize < historicalSize * window.length * 1.2 && rangeBps < 2) {
      this.emit({ type: "EXHAUSTION", timestamp: now, side: side === "Buy" ? "buy" : "sell", priceLow, priceHigh, confidence: clamp(40 + window.length * 3, 0, 82),
        durationMs: window.at(-1)!.timestamp - window[0].timestamp,
        metrics: { tradeCount: window.length, executedVolume: totalSize, priceDisplacementBps: rangeBps, medianTradeSize: historicalSize },
        evidence: ["Repeated aggressive prints produced limited displacement without expanding trade size"],
        invalidation: "Invalidated by renewed aggressive volume with directional price displacement.", snapshotRef: this.snapshotRef() }, `EXHAUSTION:${side}`);
    }
  }

  ingestBook(sample: OrderBookSample) {
    if (!sample.bids.length || !sample.asks.length || sample.timestamp < (this.latestBook?.timestamp ?? -Infinity)) return;
    this.latestBook = sample;
    const now = sample.timestamp;
    const allSizes = [...sample.bids, ...sample.asks].map(([, size]) => size).filter((size) => size > 0);
    const baseline = median(allSizes);
    const threshold = baseline * ORDER_FLOW_EVENT_CONFIG.wallSizeMultiple;
    const current = new Map<string, number>();
    const visit = (rows: [number, number][], side: "bid" | "ask") => rows.forEach(([price, size]) => {
      if (!(price > 0) || !(size > 0)) return;
      const key = levelKey(side, price);
      current.set(key, size);
      const existing = this.levels.get(key);
      if (existing) {
        const priorSize = existing.lastSize;
        const reduction = priorSize > 0 ? 1 - size / priorSize : 0;
        const matchedExecuted = Math.max(existing.executed, this.recentExecuted(side, price, existing.lastSeen, now));
        if (reduction >= ORDER_FLOW_EVENT_CONFIG.pullRatio && matchedExecuted < priorSize * 0.25) {
          this.emit({ type: "LIQUIDITY_PULL", timestamp: now, side, priceLow: price, priceHigh: price,
            confidence: clamp(Math.round(55 + reduction * 30), 0, 92), durationMs: now - existing.firstSeen, state: "PULLED",
            metrics: { previousVisibleVolume: priorSize, remainingVisibleVolume: size, reductionRatio: reduction, matchedExecutedVolume: matchedExecuted, lifetimeMs: now - existing.firstSeen },
            evidence: [`Visible level fell ${(reduction * 100).toFixed(0)}% with only ${matchedExecuted.toFixed(4)} matched executed volume`],
            invalidation: "Invalid if missing public trades explain the reduction as execution.", snapshotRef: this.snapshotRef(sample) }, `PULL:${key}`);
        }
        existing.lastSeen = now; existing.samples += 1; existing.lastSize = size;
        existing.maxSize = Math.max(existing.maxSize, size); existing.minimumSize = Math.min(existing.minimumSize, size);
        const recovered = size - existing.minimumSize;
        const lost = existing.maxSize - existing.minimumSize;
        if (lost > 0 && priorSize < existing.maxSize && recovered >= lost * ORDER_FLOW_EVENT_CONFIG.refillRecoveryRatio) {
          existing.refillCount += 1;
          const executed = Math.max(existing.executed, this.recentExecuted(side, price, existing.firstSeen, now));
          this.emit({ type: "REFILL", timestamp: now, side, priceLow: price, priceHigh: price, confidence: clamp(Math.round(55 + recovered / existing.maxSize * 35 + Math.min(10, existing.refillCount * 3)), 0, 96), durationMs: now - existing.firstSeen,
            state: "REFILLED", metrics: { initialVisibleVolume: existing.initialSize, executedVolume: executed, refillAmount: recovered, refillCount: existing.refillCount, inferredLiquidity: existing.maxSize + recovered },
            evidence: [`Visible ${side} quantity recovered ${((recovered / Math.max(lost, 1e-9)) * 100).toFixed(0)}% of its prior reduction`],
            invalidation: "Candidate refill is invalid if the recovery is a new unrelated order; public L50 has no order identity.", snapshotRef: this.snapshotRef(sample) }, `REFILL:${key}`);
          if (existing.refillCount >= 2 && executed > 0) this.emit({ type: "ICEBERG_CANDIDATE", timestamp: now, side, priceLow: price, priceHigh: price, confidence: clamp(58 + existing.refillCount * 7, 0, 90), durationMs: now - existing.firstSeen,
            metrics: { refillCount: existing.refillCount, executedVolume: executed, maximumVisibleVolume: existing.maxSize, inferredLiquidity: existing.maxSize + recovered * existing.refillCount },
            evidence: ["Repeated visible replenishment followed executions at the same price"], invalidation: "Always a candidate: order identity and hidden quantity are unavailable in public L50.", snapshotRef: this.snapshotRef(sample) }, `ICEBERG:${key}`);
        }
        if (!existing.wallEmitted && size >= threshold && existing.samples >= ORDER_FLOW_EVENT_CONFIG.wallMinSamples && now - existing.firstSeen >= ORDER_FLOW_EVENT_CONFIG.wallMinDurationMs) {
          existing.wallEmitted = true;
          this.emit({ type: "LIQUIDITY_WALL", timestamp: now, side, priceLow: price, priceHigh: price, confidence: clamp(Math.round(50 + size / Math.max(baseline, 1e-9) * 8 + existing.samples * 2), 0, 96), durationMs: now - existing.firstSeen,
            state: "PERSISTENT", metrics: { visibleVolume: size, baselineVolume: baseline, sizeMultiple: size / Math.max(baseline, 1e-9), samples: existing.samples },
            evidence: [`Visible size persisted for ${existing.samples} synchronized snapshots at ${(size / Math.max(baseline, 1e-9)).toFixed(1)}× the frame median`],
            invalidation: "Invalidated if the visible level is pulled, consumed, or falls below the adaptive threshold.", snapshotRef: this.snapshotRef(sample) }, `WALL:${key}`);
        }
      } else if (size >= threshold && baseline > 0) {
        this.levels.set(key, { side, price, firstSeen: now, lastSeen: now, initialSize: size, maxSize: size, lastSize: size, minimumSize: size, samples: 1, executed: 0, refillCount: 0, wallEmitted: false });
      }
    });
    visit(sample.bids, "bid"); visit(sample.asks, "ask");
    for (const [key, level] of this.levels) {
      const size = current.get(key) ?? 0;
      if (level.lastSeen === now) continue;
      const reduction = level.lastSize > 0 ? 1 - size / level.lastSize : 0;
      const executed = Math.max(level.executed, this.recentExecuted(level.side, level.price, level.lastSeen, now));
      if (reduction >= ORDER_FLOW_EVENT_CONFIG.pullRatio && executed < level.lastSize * 0.25) {
        const fast = now - level.firstSeen < 2_000 && !level.wallEmitted;
        this.emit({ type: fast ? "SPOOFING_CANDIDATE" : "LIQUIDITY_PULL", timestamp: now, side: level.side, priceLow: level.price, priceHigh: level.price,
          confidence: fast ? 55 : clamp(Math.round(55 + reduction * 30), 0, 92), durationMs: now - level.firstSeen, state: "PULLED",
          metrics: { previousVisibleVolume: level.lastSize, remainingVisibleVolume: size, reductionRatio: reduction, matchedExecutedVolume: executed, lifetimeMs: now - level.firstSeen },
          evidence: [`Visible level fell ${(reduction * 100).toFixed(0)}% with only ${executed.toFixed(4)} matched executed volume`],
          invalidation: fast ? "Always a candidate: cancellation intent and order identity cannot be observed." : "Invalid if missing public trades explain the reduction as execution.", snapshotRef: this.snapshotRef(sample) }, `${fast ? "SPOOF" : "PULL"}:${key}`);
      }
      this.levels.delete(key);
    }
    this.detectDepthEvents(sample);
  }

  private detectDepthEvents(sample: OrderBookSample) {
    const top = (rows: [number, number][]) => rows.slice(0, 5).reduce((sum, [, size]) => sum + size, 0);
    const bid = top(sample.bids), ask = top(sample.asks);
    const previousDepth = this.depthHistory.slice(-30);
    if (previousDepth.length >= 5) for (const [side, value, history] of [["bid", bid, previousDepth.map((item) => item.bid)], ["ask", ask, previousDepth.map((item) => item.ask)]] as const) {
      const normal = median(history);
      if (normal > 0 && value < normal * ORDER_FLOW_EVENT_CONFIG.vacuumDepthRatio) this.emit({ type: "LIQUIDITY_VACUUM", timestamp: sample.timestamp, side, priceLow: side === "bid" ? sample.bids[4]?.[0] ?? sample.bids[0][0] : sample.asks[0][0], priceHigh: side === "ask" ? sample.asks[4]?.[0] ?? sample.asks[0][0] : sample.bids[0][0],
        confidence: clamp(Math.round(60 + (1 - value / normal) * 30), 0, 95), durationMs: 0, metrics: { topFiveDepth: value, rollingMedianDepth: normal, depthRatio: value / normal },
        evidence: [`Top-five ${side} depth dropped to ${(value / normal * 100).toFixed(0)}% of its rolling median`], invalidation: "Invalidated when depth normalizes or the synchronized book is stale.", snapshotRef: this.snapshotRef(sample) }, `VACUUM:${side}`);
    }
    this.depthHistory.push({ bid, ask, timestamp: sample.timestamp }); if (this.depthHistory.length > 120) this.depthHistory.shift();
    const imbalance = (bid - ask) / Math.max(bid + ask, 1e-9);
    this.imbalanceHistory.push(imbalance); if (this.imbalanceHistory.length > 20) this.imbalanceHistory.shift();
    if (this.imbalanceHistory.length >= 6) {
      const recent = this.imbalanceHistory.slice(-3), prior = this.imbalanceHistory.slice(-6, -3);
      const recentMean = recent.reduce((sum, value) => sum + value, 0) / 3, priorMean = prior.reduce((sum, value) => sum + value, 0) / 3;
      if (Math.sign(recentMean) !== Math.sign(priorMean) && Math.abs(recentMean) >= ORDER_FLOW_EVENT_CONFIG.flipImbalance && Math.abs(priorMean) >= ORDER_FLOW_EVENT_CONFIG.flipImbalance) this.emit({ type: "ORDER_BOOK_FLIP", timestamp: sample.timestamp, side: recentMean > 0 ? "bid" : "ask", priceLow: sample.bids[0][0], priceHigh: sample.asks[0][0], confidence: clamp(Math.round(55 + Math.abs(recentMean - priorMean) * 30), 0, 94), durationMs: sample.timestamp - this.depthHistory.at(-6)!.timestamp,
        metrics: { previousImbalance: priorMean, currentImbalance: recentMean, persistenceSamples: 3 }, evidence: ["Weighted top-five imbalance changed sign and persisted for three synchronized snapshots"], invalidation: "Invalidated if imbalance immediately reverts or the book sequence becomes incomplete.", snapshotRef: this.snapshotRef(sample) }, "FLIP");
    }
  }

  snapshot() { return this.events.map((event) => ({ ...event, metrics: { ...event.metrics }, evidence: [...event.evidence], snapshotRef: { ...event.snapshotRef } })); }
}
