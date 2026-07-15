import type { OrderBookSample, OrderFlowBar, PublicTrade } from "./order-flow-engine.ts";

export type LargeTradeClass = "NORMAL" | "ELEVATED" | "LARGE" | "VERY_LARGE" | "EXTREME";
export type TrackerSensitivity = "CONSERVATIVE" | "BALANCED" | "AGGRESSIVE";
export type WhalePositionState = "NO_ACTIVITY" | "POSSIBLE_ACCUMULATION" | "ENTRY_DETECTED" | "POSITION_ACTIVE" | "ADDING" | "DEFENDING" | "PARTIAL_EXIT" | "EXIT_DETECTED" | "FAILED" | "POSSIBLE_FORCED_EXIT" | "LOST_TRACK" | "INSUFFICIENT_DATA";
export type WhaleDirection = "LONG" | "SHORT";
export type WhaleSizeClass = "MEDIUM" | "LARGE" | "VERY_LARGE" | "EXTREME";

export type WhaleTrade = PublicTrade & { notional: number; blockTrade: boolean };
export type ExecutionCluster = {
  id: string; side: "BUY" | "SELL"; startedAt: number; updatedAt: number; priceLow: number; priceHigh: number;
  volume: number; notional: number; tradeCount: number; largeTradeCount: number; vwap: number;
  flowDominance: number; anomalyScore: number; confidence: number;
};
export type WhaleTrackerEvent = {
  id: string; timestamp: number; price: number; direction: WhaleDirection; state: WhalePositionState;
  entryScore: number; holdingScore: number; exitScore: number; confidence: number; reasons: string[];
};
export type TrackedWhalePosition = {
  id: string; symbol: string; interval: string; direction: WhaleDirection; state: WhalePositionState;
  entryLow: number; entryHigh: number; estimatedAverageEntry: number; whaleVwap: number;
  observedEntryNotional: number; observedAddedNotional: number; oppositeExitNotional: number; sizeClass: WhaleSizeClass;
  openedAt: number; updatedAt: number; lastEvidenceAt: number; closedAt?: number;
  entryScore: number; holdingScore: number; exitScore: number;
  entryConfidence: number; holdingConfidence: number; exitConfidence: number; dataQuality: number;
  defenseLevels: number[]; invalidationLevel?: number;
  entryEvidence: string[]; holdingEvidence: string[]; exitEvidence: string[];
};
export type WhaleTrackerSnapshot = {
  symbol: string; interval: string; updatedAt: number; dataQuality: number; stale: boolean; sequenceHealthy: boolean;
  conflict: boolean; context: "probable large-player LONG" | "probable large-player SHORT" | "position likely active" | "adding" | "defending" | "partial exit" | "exit risk rising" | "no clear whale edge";
  long: TrackedWhalePosition | null; short: TrackedWhalePosition | null;
  clusters: ExecutionCluster[]; events: WhaleTrackerEvent[];
  marketAggregates: { sampledTrades: number; rollingMedianNotional: number; openInterest: number | null; priorOpenInterest: number | null;
    buyLiquidationNotional: number; sellLiquidationNotional: number; bookPressure: number; lastTradeAt: number; lastBookAt: number; lastOpenInterestAt: number };
  duplicateTrades: number; rejectedOldSymbolEvents: number;
};

export const AWT_WEIGHTS = Object.freeze({
  entry: { anomalousFlow: .25, openInterest: .20, cluster: .15, absorption: .15, priceResponse: .10, book: .10, liquidations: .05 },
  holding: { openInterestRetention: .25, vwapRetention: .20, defense: .15, flow: .15, absenceOfExit: .15, structure: .10 },
  exit: { oppositeFlow: .25, openInterestContraction: .20, levelLoss: .15, distribution: .15, cvdDivergence: .10, disappearingLiquidity: .10, liquidations: .05 },
});

export type WhaleTrackerSettings = {
  enabled: boolean; showEntries: boolean; showAdding: boolean; showDefense: boolean; showPartialExits: boolean;
  showExits: boolean; showWhaleVwap: boolean; showEntryZone: boolean; showInvalidation: boolean;
  sensitivity: TrackerSensitivity; minimumConfidence: number;
};
export const DEFAULT_WHALE_SETTINGS: WhaleTrackerSettings = Object.freeze({
  enabled: true, showEntries: true, showAdding: true, showDefense: true, showPartialExits: true, showExits: true,
  showWhaleVwap: true, showEntryZone: true, showInvalidation: true, sensitivity: "BALANCED", minimumConfidence: 60,
});

const clamp = (value: number, low = 0, high = 100) => Math.max(low, Math.min(high, value));
const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const percentile = (values: number[], p: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
};
const round = (value: number) => Math.round(clamp(value));

export function classifyLargeTrade(notional: number, history: number[]): { classification: LargeTradeClass; robustZ: number; percentileRank: number } {
  const clean = history.filter((item) => Number.isFinite(item) && item > 0).slice(-2_048);
  if (!(notional > 0) || clean.length < 20) return { classification: "NORMAL", robustZ: 0, percentileRank: 0 };
  const center = median(clean), mad = median(clean.map((item) => Math.abs(item - center)));
  const z = mad > 0 ? (notional - center) / (1.4826 * mad) : notional > center ? 6 : 0;
  const rank = clean.filter((item) => item <= notional).length / clean.length;
  const p90 = percentile(clean, .90), p97 = percentile(clean, .97), p995 = percentile(clean, .995);
  const classification: LargeTradeClass = notional >= p995 && z >= 8 ? "EXTREME"
    : notional >= p97 && z >= 5 ? "VERY_LARGE"
      : notional >= p90 && z >= 3 ? "LARGE"
        : rank >= .75 && z >= 1.5 ? "ELEVATED" : "NORMAL";
  return { classification, robustZ: clamp(z, -20, 20), percentileRank: rank };
}

type PositionInternal = { position: TrackedWhalePosition; entryOi: number | null; lastClusterNotional: number; anomalousVolume: number; entryEventAt: number };
type ScoreSet = { entry: number; holding: number; exit: number; confidence: number; evidence: string[]; confirmations: number };

const thresholds = (sensitivity: TrackerSensitivity) => sensitivity === "CONSERVATIVE"
  ? { entry: 78, possible: 58, exit: 78, partial: 58 }
  : sensitivity === "AGGRESSIVE" ? { entry: 58, possible: 42, exit: 64, partial: 44 }
    : { entry: 68, possible: 50, exit: 72, partial: 50 };
const classWeight = (value: LargeTradeClass) => value === "EXTREME" ? 1 : value === "VERY_LARGE" ? .82 : value === "LARGE" ? .64 : value === "ELEVATED" ? .38 : 0;

export class WhaleTrackerEngine {
  private symbol: string;
  private interval: string;
  private notionals: number[] = [];
  private seen = new Set<string>();
  private seenQueue: string[] = [];
  private clusters: ExecutionCluster[] = [];
  private events: WhaleTrackerEvent[] = [];
  private positions: Partial<Record<WhaleDirection, PositionInternal>> = {};
  private lastTradeAt = 0; private lastBookAt = 0; private lastOiAt = 0; private lastLiquidationAt = 0;
  private latestPrice = 0; private latestOi: number | null = null; private priorOi: number | null = null;
  private bookPressure = 0; private bidReplenishment = 0; private askReplenishment = 0;
  private liquidationBuy = 0; private liquidationSell = 0; private duplicateTrades = 0; private rejectedOldSymbolEvents = 0;
  private sequenceHealthy = true; private lastTradeSequence: number | null = null; private settings: WhaleTrackerSettings;

  constructor(symbol: string, interval: string, settings: Partial<WhaleTrackerSettings> = {}) {
    this.symbol = symbol;
    this.interval = interval;
    this.settings = { ...DEFAULT_WHALE_SETTINGS, ...settings };
  }
  updateSettings(settings: Partial<WhaleTrackerSettings>) { this.settings = { ...this.settings, ...settings }; }
  markSequenceGap() { this.sequenceHealthy = false; }

  ingestTrade(trade: WhaleTrade, receivedAt = Date.now()) {
    if (trade.symbol !== this.symbol) { this.rejectedOldSymbolEvents += 1; return false; }
    const key = `${trade.id}:${trade.sequence ?? "n"}`;
    if (this.seen.has(key)) { this.duplicateTrades += 1; return false; }
    this.seen.add(key); this.seenQueue.push(key);
    if (this.seenQueue.length > 10_000) this.seen.delete(this.seenQueue.shift()!);
    if (trade.sequence !== null && this.lastTradeSequence !== null && trade.sequence < this.lastTradeSequence) { this.sequenceHealthy = false; return false; }
    if (trade.sequence !== null) this.lastTradeSequence = Math.max(this.lastTradeSequence ?? trade.sequence, trade.sequence);
    const classification = classifyLargeTrade(trade.notional, this.notionals);
    this.notionals.push(trade.notional); if (this.notionals.length > 2_048) this.notionals.shift();
    this.lastTradeAt = receivedAt; this.latestPrice = trade.price;
    if (classification.classification !== "NORMAL") this.mergeCluster(trade, classification);
    return true;
  }

  private mergeCluster(trade: WhaleTrade, anomaly: ReturnType<typeof classifyLargeTrade>) {
    const side: ExecutionCluster["side"] = trade.side === "Buy" ? "BUY" : "SELL";
    const latest = [...this.clusters].reverse().find((item) => item.side === side && trade.timestamp - item.updatedAt <= 12_000 &&
      Math.abs(trade.price - item.vwap) / item.vwap <= .0025);
    const weight = Math.max(classWeight(anomaly.classification), trade.blockTrade ? .82 : 0);
    if (!latest) {
      this.clusters.push({ id: `${this.symbol}:${side}:${trade.timestamp}:${trade.id}`, side, startedAt: trade.timestamp, updatedAt: trade.timestamp,
        priceLow: trade.price, priceHigh: trade.price, volume: trade.size, notional: trade.notional, tradeCount: 1,
        largeTradeCount: weight >= .64 ? 1 : 0, vwap: trade.price, flowDominance: 1, anomalyScore: round(weight * 100), confidence: round(25 + weight * 45) });
    } else {
      latest.updatedAt = trade.timestamp; latest.priceLow = Math.min(latest.priceLow, trade.price); latest.priceHigh = Math.max(latest.priceHigh, trade.price);
      latest.volume += trade.size; latest.notional += trade.notional; latest.tradeCount += 1; latest.largeTradeCount += weight >= .64 ? 1 : 0;
      latest.vwap = latest.notional / Math.max(latest.volume, 1e-9); latest.anomalyScore = round((latest.anomalyScore + weight * 100) / 2);
      latest.flowDominance = clamp(latest.largeTradeCount / Math.max(1, latest.tradeCount), 0, 1);
      latest.confidence = round(30 + Math.min(30, latest.tradeCount * 6) + latest.flowDominance * 25 + Math.min(15, latest.anomalyScore * .15));
    }
    if (this.clusters.length > 120) this.clusters.shift();
  }

  ingestBook(sample: OrderBookSample) {
    if (!sample.bids.length || !sample.asks.length) return;
    const weighted = (rows: [number, number][]) => rows.slice(0, 10).reduce((sum, [, size], index) => sum + size / (index + 1), 0);
    const bid = weighted(sample.bids), ask = weighted(sample.asks), next = (bid - ask) / Math.max(bid + ask, 1e-9);
    this.bidReplenishment = Math.max(0, next - this.bookPressure); this.askReplenishment = Math.max(0, this.bookPressure - next);
    this.bookPressure = next; this.lastBookAt = sample.timestamp;
  }
  ingestOpenInterest(value: number, timestamp: number) { if (!(value > 0)) return; this.priorOi = this.latestOi; this.latestOi = value; this.lastOiAt = timestamp; }
  ingestLiquidation(side: "Buy" | "Sell", notional: number, timestamp: number) {
    if (!(notional > 0)) return; if (side === "Buy") this.liquidationBuy += notional; else this.liquidationSell += notional;
    this.lastLiquidationAt = timestamp;
  }

  private dataQuality(now: number, aofp: OrderFlowBar | null) {
    const freshness = [this.lastTradeAt, this.lastBookAt, this.lastOiAt, this.lastLiquidationAt].map((value) => value ? clamp(1 - (now - value) / 45_000, 0, 1) : 0);
    const sample = clamp(this.notionals.length / 100, 0, 1), flow = aofp ? aofp.completeness : 0;
    return round((freshness[0] * .23 + freshness[1] * .18 + freshness[2] * .14 + freshness[3] * .05 + sample * .20 + flow * .15 + (this.sequenceHealthy ? .05 : 0)) * 100);
  }

  private latestCluster(direction: WhaleDirection) { return [...this.clusters].reverse().find((item) => item.side === (direction === "LONG" ? "BUY" : "SELL")); }
  private score(direction: WhaleDirection, aofp: OrderFlowBar | null, quality: number): ScoreSet {
    const cluster = this.latestCluster(direction), opposite = this.latestCluster(direction === "LONG" ? "SHORT" : "LONG");
    if (!cluster) return { entry: 0, holding: 0, exit: 0, confidence: quality, evidence: [], confirmations: 0 };
    const sign = direction === "LONG" ? 1 : -1, oiChange = this.priorOi && this.latestOi ? (this.latestOi - this.priorOi) / this.priorOi : 0;
    const priceResponse = this.latestPrice && cluster.vwap ? sign * (this.latestPrice - cluster.vwap) / cluster.vwap : 0;
    const aofpDirectional = aofp?.score === null || !aofp ? 0 : sign * aofp.score / 100;
    const absorption = aofp ? (direction === "LONG" ? aofp.bullishAbsorption : aofp.bearishAbsorption) : 0;
    const replenishment = direction === "LONG" ? this.bidReplenishment : this.askReplenishment;
    const liquidation = direction === "LONG" ? this.liquidationSell : this.liquidationBuy, totalLiq = this.liquidationBuy + this.liquidationSell;
    const anomaly = cluster.anomalyScore / 100, oiConfirm = clamp(sign * oiChange * 250 + (oiChange > 0 ? .35 : 0), 0, 1);
    const clusterFactor = clamp((cluster.confidence / 100) * Math.min(1, cluster.tradeCount / 3), 0, 1);
    const absorptionFactor = clamp((absorption + replenishment) / 2, 0, 1), response = clamp(priceResponse * 500 + .45, 0, 1);
    const book = clamp(sign * this.bookPressure * .5 + .5, 0, 1), liq = totalLiq ? clamp(liquidation / totalLiq, 0, 1) : 0;
    const entry = round(100 * (anomaly * AWT_WEIGHTS.entry.anomalousFlow + oiConfirm * AWT_WEIGHTS.entry.openInterest + clusterFactor * AWT_WEIGHTS.entry.cluster +
      absorptionFactor * AWT_WEIGHTS.entry.absorption + response * AWT_WEIGHTS.entry.priceResponse + book * AWT_WEIGHTS.entry.book + liq * AWT_WEIGHTS.entry.liquidations));
    const current = this.positions[direction]?.position, entryOi = this.positions[direction]?.entryOi;
    const oiRetention = entryOi && this.latestOi ? clamp((this.latestOi / entryOi - .995) * 100, 0, 1) : .35;
    const vwapRetention = current && this.latestPrice ? clamp(sign * (this.latestPrice - current.whaleVwap) / current.whaleVwap * 300 + .55, 0, 1) : response;
    const defense = clamp(absorptionFactor + book * .35, 0, 1), absenceExit = opposite ? clamp(1 - opposite.notional / Math.max(cluster.notional, 1), 0, 1) : 1;
    const holding = round(100 * (oiRetention * .25 + vwapRetention * .20 + defense * .15 + clamp(aofpDirectional * .5 + .5, 0, 1) * .15 + absenceExit * .15 + response * .10));
    const oppositeFlow = opposite ? clamp(opposite.notional / Math.max(cluster.notional, 1), 0, 1) : 0;
    const contraction = clamp(-oiChange * 300, 0, 1), levelLoss = current ? clamp(-sign * (this.latestPrice - current.whaleVwap) / current.whaleVwap * 300, 0, 1) : 0;
    const distribution = opposite ? clamp(opposite.confidence / 100 * oppositeFlow, 0, 1) : 0;
    const cvdDivergence = clamp(-aofpDirectional, 0, 1), disappearing = clamp(.5 - sign * this.bookPressure, 0, 1);
    const exit = round(100 * (oppositeFlow * .25 + contraction * .20 + levelLoss * .15 + distribution * .15 + cvdDivergence * .10 + disappearing * .10 + liq * .05));
    const evidence = [`${cluster.side} execution cluster: ${cluster.tradeCount} trades`, `anomaly ${cluster.anomalyScore}/100`, `OI change ${(oiChange * 100).toFixed(3)}%`, `AOFP ${aofp?.score ?? "unavailable"}`];
    const confirmations = [anomaly >= .5, oiConfirm >= .5, clusterFactor >= .55, absorptionFactor >= .4, response >= .55, book >= .6].filter(Boolean).length;
    return { entry, holding, exit, confidence: round(quality * .65 + cluster.confidence * .35), evidence, confirmations };
  }

  private emit(position: TrackedWhalePosition, state: WhalePositionState, timestamp: number, price: number, reasons: string[]) {
    if (position.state === state && state !== "ADDING" && state !== "DEFENDING") return;
    const previous = this.events.at(-1);
    if (previous?.state === state && previous.direction === position.direction && timestamp - previous.timestamp < 15_000 && Math.abs(previous.price - price) / Math.max(price, 1) < .001) return;
    position.state = state; position.updatedAt = timestamp;
    const event: WhaleTrackerEvent = { id: `${position.id}:${state}:${timestamp}`, timestamp, price, direction: position.direction, state,
      entryScore: position.entryScore, holdingScore: position.holdingScore, exitScore: position.exitScore,
      confidence: state.includes("EXIT") ? position.exitConfidence : state === "POSITION_ACTIVE" ? position.holdingConfidence : position.entryConfidence, reasons: [...reasons] };
    this.events.push(event); if (this.events.length > 500) this.events.shift();
  }

  private createPosition(direction: WhaleDirection, cluster: ExecutionCluster, scores: ScoreSet, quality: number, now: number, initialState: "POSSIBLE_ACCUMULATION" | "ENTRY_DETECTED") {
    const range = Math.max(cluster.priceHigh - cluster.priceLow, cluster.vwap * .0005), sizeClass: WhaleSizeClass = cluster.anomalyScore >= 90 ? "EXTREME" : cluster.anomalyScore >= 75 ? "VERY_LARGE" : cluster.anomalyScore >= 58 ? "LARGE" : "MEDIUM";
    const position: TrackedWhalePosition = { id: `${this.symbol}:${direction}:${cluster.startedAt}`, symbol: this.symbol, interval: this.interval, direction, state: "NO_ACTIVITY",
      entryLow: cluster.priceLow, entryHigh: cluster.priceHigh, estimatedAverageEntry: cluster.vwap, whaleVwap: cluster.vwap,
      observedEntryNotional: cluster.notional, observedAddedNotional: 0, oppositeExitNotional: 0, sizeClass, openedAt: now, updatedAt: now, lastEvidenceAt: now,
      entryScore: scores.entry, holdingScore: scores.holding, exitScore: scores.exit, entryConfidence: scores.confidence, holdingConfidence: scores.confidence,
      exitConfidence: 0, dataQuality: quality, defenseLevels: [], invalidationLevel: direction === "LONG" ? cluster.priceLow - range : cluster.priceHigh + range,
      entryEvidence: [...scores.evidence], holdingEvidence: [], exitEvidence: [] };
    this.positions[direction] = { position, entryOi: this.latestOi, lastClusterNotional: cluster.notional, anomalousVolume: cluster.volume, entryEventAt: now };
    this.emit(position, initialState, now, this.latestPrice || cluster.vwap, ["probable whale activity", initialState === "ENTRY_DETECTED" ? "estimated entry" : "possible accumulation", ...scores.evidence]);
  }

  update(aofp: OrderFlowBar | null, now = Date.now()): WhaleTrackerSnapshot {
    const quality = this.dataQuality(now, aofp), stale = now - Math.max(this.lastTradeAt, this.lastBookAt) > 20_000;
    const gate = thresholds(this.settings.sensitivity), scores = { LONG: this.score("LONG", aofp, quality), SHORT: this.score("SHORT", aofp, quality) };
    for (const direction of ["LONG", "SHORT"] as const) {
      const internal = this.positions[direction], cluster = this.latestCluster(direction);
      if (internal?.position.closedAt && cluster && cluster.startedAt > internal.position.closedAt + 30_000) delete this.positions[direction];
    }
    const candidates = (["LONG", "SHORT"] as const).filter((direction) => {
      const cluster = this.latestCluster(direction), score = scores[direction];
      return cluster && cluster.tradeCount >= 3 && cluster.largeTradeCount >= 2 && score.entry >= gate.entry && score.confidence >= this.settings.minimumConfidence && score.confirmations >= 2 && quality >= 60;
    });
    const longCluster = this.latestCluster("LONG"), shortCluster = this.latestCluster("SHORT");
    const conflict = Boolean(longCluster && shortCluster && longCluster.tradeCount >= 3 && shortCluster.tradeCount >= 3 &&
      scores.LONG.entry >= gate.possible && scores.SHORT.entry >= gate.possible && Math.abs(scores.LONG.entry - scores.SHORT.entry) <= 10);
    if (!conflict) {
      for (const direction of ["LONG", "SHORT"] as const) {
        const cluster = this.latestCluster(direction), score = scores[direction];
        if (!cluster) continue;
        if (!this.positions[direction] && cluster.tradeCount >= 2 && cluster.largeTradeCount >= 1 && score.entry >= gate.possible && quality >= 50)
          this.createPosition(direction, cluster, score, quality, now, candidates.includes(direction) ? "ENTRY_DETECTED" : "POSSIBLE_ACCUMULATION");
        else if (candidates.includes(direction) && this.positions[direction]?.position.state === "POSSIBLE_ACCUMULATION") {
          const position = this.positions[direction]!.position;
          position.entryScore = score.entry; position.entryConfidence = score.confidence; position.entryEvidence = [...score.evidence];
          this.emit(position, "ENTRY_DETECTED", now, this.latestPrice || cluster.vwap, ["probable whale activity", "estimated entry", ...score.evidence]);
        }
      }
    }

    for (const direction of ["LONG", "SHORT"] as const) {
      const internal = this.positions[direction]; if (!internal) continue;
      const position = internal.position, score = scores[direction], cluster = this.latestCluster(direction), opposite = this.latestCluster(direction === "LONG" ? "SHORT" : "LONG");
      position.entryScore = score.entry; position.holdingScore = score.holding; position.exitScore = score.exit; position.holdingConfidence = score.confidence;
      position.exitConfidence = round(quality * .55 + score.exit * .45); position.dataQuality = quality; position.updatedAt = now;
      position.holdingEvidence = [`position likely active`, ...score.evidence]; position.exitEvidence = score.exit >= gate.partial ? ["exit probability rising", ...score.evidence] : [];
      if (quality < 35 || stale) { position.holdingScore = Math.max(0, position.holdingScore - 25); this.emit(position, "LOST_TRACK", now, this.latestPrice, ["hypothesis lost", stale ? "stale market data" : "low data quality"]); continue; }
      const oiContracting = internal.entryOi && this.latestOi ? this.latestOi < internal.entryOi * .995 : false;
      const levelLost = direction === "LONG" ? this.latestPrice < position.whaleVwap : this.latestPrice > position.whaleVwap;
      const relevantLiquidation = direction === "LONG" ? this.liquidationBuy : this.liquidationSell;
      if (score.exit >= gate.exit && oiContracting && levelLost && relevantLiquidation > 0) {
        position.closedAt = now; this.emit(position, "POSSIBLE_FORCED_EXIT", now, this.latestPrice, ["possible forced exit", "OI contraction", "liquidation acceleration", "Whale VWAP lost"]); continue;
      }
      if (score.exit >= gate.exit && oiContracting && levelLost) { position.closedAt = now; this.emit(position, "EXIT_DETECTED", now, this.latestPrice, ["exit probability high", "OI contraction", "Whale VWAP lost"]); continue; }
      if (score.exit >= gate.partial && opposite) { position.oppositeExitNotional = opposite.notional; this.emit(position, "PARTIAL_EXIT", now, this.latestPrice, ["possible partial exit", "opposite anomalous flow"]); continue; }
      if (now - internal.entryEventAt < 120_000 && levelLost && score.holding < 35 && !oiContracting) { this.emit(position, "FAILED", now, this.latestPrice, ["entry hypothesis failed", "level lost without OI confirmation"]); continue; }
      if (cluster && cluster.notional > internal.lastClusterNotional * 1.2 && score.entry >= gate.possible) {
        const added = cluster.notional - internal.lastClusterNotional; position.observedAddedNotional += added;
        const addedVolume = added / Math.max(cluster.vwap, 1e-9);
        position.whaleVwap = (position.whaleVwap * internal.anomalousVolume + cluster.vwap * addedVolume) / (internal.anomalousVolume + addedVolume);
        internal.anomalousVolume += addedVolume;
        internal.lastClusterNotional = cluster.notional; position.lastEvidenceAt = now; this.emit(position, "ADDING", now, this.latestPrice, ["adding", "new same-direction anomalous cluster", "observed notional increased"]); continue;
      }
      const nearVwap = Math.abs(this.latestPrice - position.whaleVwap) / position.whaleVwap <= .0025;
      const defended = direction === "LONG" ? (aofp?.bullishAbsorption ?? 0) + this.bidReplenishment > .15 : (aofp?.bearishAbsorption ?? 0) + this.askReplenishment > .15;
      if (nearVwap && defended) { if (!position.defenseLevels.some((level) => Math.abs(level - this.latestPrice) / level < .001)) position.defenseLevels.push(this.latestPrice); position.lastEvidenceAt = now; this.emit(position, "DEFENDING", now, this.latestPrice, ["defending", "entry/VWAP retest absorbed", "liquidity replenished"]); continue; }
      if (position.state === "ENTRY_DETECTED" || position.state === "ADDING" || position.state === "DEFENDING" || position.state === "PARTIAL_EXIT") this.emit(position, "POSITION_ACTIVE", now, this.latestPrice, ["position likely active", `holding score ${score.holding}`]);
    }
    const active = this.positions.LONG?.position ?? this.positions.SHORT?.position ?? null;
    const context: WhaleTrackerSnapshot["context"] = conflict ? "no clear whale edge" : active?.state === "ADDING" ? "adding" : active?.state === "DEFENDING" ? "defending" : active?.state === "PARTIAL_EXIT" ? "partial exit" : active && active.exitScore >= gate.partial ? "exit risk rising" : active?.state === "POSITION_ACTIVE" ? "position likely active" : candidates[0] === "LONG" ? "probable large-player LONG" : candidates[0] === "SHORT" ? "probable large-player SHORT" : "no clear whale edge";
    return { symbol: this.symbol, interval: this.interval, updatedAt: now, dataQuality: quality, stale, sequenceHealthy: this.sequenceHealthy, conflict, context,
      long: this.positions.LONG?.position ? structuredClone(this.positions.LONG.position) : null, short: this.positions.SHORT?.position ? structuredClone(this.positions.SHORT.position) : null,
      clusters: this.clusters.slice(-30).map((item) => ({ ...item })), events: this.events.slice(-200).map((item) => ({ ...item, reasons: [...item.reasons] })),
      marketAggregates: { sampledTrades: this.notionals.length, rollingMedianNotional: round(median(this.notionals)), openInterest: this.latestOi,
        priorOpenInterest: this.priorOi, buyLiquidationNotional: this.liquidationBuy, sellLiquidationNotional: this.liquidationSell,
        bookPressure: round(this.bookPressure * 1000) / 1000, lastTradeAt: this.lastTradeAt, lastBookAt: this.lastBookAt, lastOpenInterestAt: this.lastOiAt },
      duplicateTrades: this.duplicateTrades, rejectedOldSymbolEvents: this.rejectedOldSymbolEvents };
  }
}

export type WhaleValidationReport = {
  status: "INSUFFICIENT_MICROSTRUCTURE_HISTORY" | "RESEARCH_ONLY";
  sample: number;
  chronologicalSplit: "60/20/20";
  walkForwardFolds: number;
  metrics: {
    entries: number;
    falseEntryRate: number | null;
    falseExitRate: number | null;
    mfe: number | null;
    mae: number | null;
    averageMove: number | null;
    winRate: number | null;
    expectancy: number | null;
    profitFactor: number | null;
    drawdown: number | null;
    exitAccuracy: number | null;
    scoreBuckets: Record<string, number>;
    confidenceBuckets: Record<string, number>;
    calibrationReport: Record<string, number>;
  };
  note: string;
};
export function validateWhaleHistory(snapshots: WhaleTrackerSnapshot[], minimumEntries = 200): WhaleValidationReport {
  const ordered = [...snapshots].sort((a, b) => a.updatedAt - b.updatedAt);
  const eventMap = new Map(ordered.flatMap((item) => item.events).map((event) => [event.id, event]));
  const entries = [...eventMap.values()].filter((event) => event.state === "ENTRY_DETECTED");
  const bucket = (values: number[]) => values.reduce<Record<string, number>>((result, value) => {
    const low = Math.floor(Math.min(99, value) / 10) * 10, key = `${low}-${low + 9}`;
    result[key] = (result[key] ?? 0) + 1;
    return result;
  }, {});
  // Outcome metrics deliberately remain unavailable until candle/trade paths and execution costs
  // are persisted alongside every entry. Returning null prevents an OHLCV proxy from masquerading
  // as validated microstructure performance.
  return { status: entries.length >= minimumEntries ? "RESEARCH_ONLY" : "INSUFFICIENT_MICROSTRUCTURE_HISTORY", sample: entries.length,
    chronologicalSplit: "60/20/20", walkForwardFolds: entries.length >= minimumEntries ? 3 : 0,
    metrics: { entries: entries.length, falseEntryRate: null, falseExitRate: null, mfe: null, mae: null, averageMove: null, winRate: null,
      expectancy: null, profitFactor: null, drawdown: null, exitAccuracy: null, scoreBuckets: bucket(entries.map((event) => event.entryScore)),
      confidenceBuckets: bucket(entries.map((event) => event.confidence)), calibrationReport: {} },
    note: "AWT validation accepts timestamped microstructure snapshots only; OHLCV cannot reconstruct whale activity. Fees, spread, slippage and latency are mandatory before any OOS claim." };
}
