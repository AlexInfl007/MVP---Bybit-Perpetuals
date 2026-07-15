export type OrderFlowMode = "auto" | "conservative" | "balanced" | "aggressive";

export type PublicTrade = {
  id: string;
  symbol: string;
  timestamp: number;
  price: number;
  size: number;
  side: "Buy" | "Sell";
  sequence: number | null;
};

export type OrderBookSample = {
  timestamp: number;
  bids: [number, number][];
  asks: [number, number][];
  updateId: number;
  sequence: number;
  engineTimestamp: number | null;
};

export type OrderFlowBar = {
  symbol: string;
  intervalMs: number;
  start: number;
  end: number;
  finalized: boolean;
  openPrice: number | null;
  closePrice: number | null;
  takerBuyVolume: number;
  takerSellVolume: number;
  aggressiveDelta: number;
  normalizedDelta: number;
  cvd: number;
  cvdSlope: number;
  cvdAcceleration: number;
  tradeCount: number;
  averageTradeSize: number;
  largeBuyVolume: number;
  largeSellVolume: number;
  bookPressure: number;
  persistentImbalance: number;
  additions: number;
  cancellations: number;
  executions: number;
  replenishment: number;
  absorption: number;
  bullishAbsorption: number;
  bearishAbsorption: number;
  priceEfficiency: number;
  openInterestChange: number | null;
  buyLiquidationVolume: number;
  sellLiquidationVolume: number;
  completeness: number;
  latencyMs: number;
  score: number | null;
  confidence: number;
  state: "INSUFFICIENT_DATA" | "STRONG_BUYING" | "BUYING" | "BALANCED" | "SELLING" | "STRONG_SELLING";
  explanations: string[];
  possibleSpoofing: boolean;
};

export const AOFP_WEIGHTS = Object.freeze({
  aggressiveDelta: 0.30,
  cvd: 0.15,
  book: 0.15,
  absorptionReplenishment: 0.15,
  priceEfficiency: 0.10,
  openInterest: 0.10,
  liquidations: 0.05,
});

type MutableBar = OrderFlowBar & { firstPrice: number | null; lastPrice: number | null; trades: { size: number; side: "Buy" | "Sell" }[]; bookSamples: number };

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const robustZ = (value: number, history: number[]) => {
  if (history.length < 8) return 0;
  const center = median(history);
  const mad = median(history.map((item) => Math.abs(item - center)));
  return mad > 0 ? clamp((value - center) / (1.4826 * mad), -3, 3) : 0;
};
const copyBar = (source: MutableBar): OrderFlowBar => ({
  symbol: source.symbol, intervalMs: source.intervalMs, start: source.start, end: source.end, finalized: source.finalized, openPrice: source.firstPrice, closePrice: source.lastPrice,
  takerBuyVolume: source.takerBuyVolume, takerSellVolume: source.takerSellVolume, aggressiveDelta: source.aggressiveDelta,
  normalizedDelta: source.normalizedDelta, cvd: source.cvd, cvdSlope: source.cvdSlope, cvdAcceleration: source.cvdAcceleration,
  tradeCount: source.tradeCount, averageTradeSize: source.averageTradeSize, largeBuyVolume: source.largeBuyVolume,
  largeSellVolume: source.largeSellVolume, bookPressure: source.bookPressure, persistentImbalance: source.persistentImbalance,
  additions: source.additions, cancellations: source.cancellations, executions: source.executions, replenishment: source.replenishment, absorption: source.absorption,
  bullishAbsorption: source.bullishAbsorption, bearishAbsorption: source.bearishAbsorption,
  priceEfficiency: source.priceEfficiency, openInterestChange: source.openInterestChange, buyLiquidationVolume: source.buyLiquidationVolume,
  sellLiquidationVolume: source.sellLiquidationVolume, completeness: source.completeness, latencyMs: source.latencyMs, score: source.score,
  confidence: source.confidence, state: source.state, explanations: [...source.explanations], possibleSpoofing: source.possibleSpoofing,
});

export class OrderFlowEngine {
  private current: MutableBar | null = null;
  private closed: OrderFlowBar[] = [];
  private priorBook: OrderBookSample | null = null;
  private cumulativeDelta = 0;
  private readonly symbol: string;
  private readonly intervalMs: number;
  private readonly mode: OrderFlowMode;

  constructor(symbol: string, intervalMs: number, mode: OrderFlowMode = "balanced") {
    this.symbol = symbol;
    this.intervalMs = intervalMs;
    this.mode = mode;
  }

  private create(timestamp: number): MutableBar {
    const start = Math.floor(timestamp / this.intervalMs) * this.intervalMs;
    return {
      symbol: this.symbol, intervalMs: this.intervalMs, start, end: start + this.intervalMs, finalized: false, openPrice: null, closePrice: null,
      takerBuyVolume: 0, takerSellVolume: 0, aggressiveDelta: 0, normalizedDelta: 0, cvd: this.cumulativeDelta,
      cvdSlope: 0, cvdAcceleration: 0, tradeCount: 0, averageTradeSize: 0, largeBuyVolume: 0, largeSellVolume: 0,
      bookPressure: 0, persistentImbalance: 0, additions: 0, cancellations: 0, executions: 0, replenishment: 0, absorption: 0, bullishAbsorption: 0, bearishAbsorption: 0,
      priceEfficiency: 0, openInterestChange: null, buyLiquidationVolume: 0, sellLiquidationVolume: 0,
      completeness: 0, latencyMs: 0, score: null, confidence: 0, state: "INSUFFICIENT_DATA", explanations: [],
      possibleSpoofing: false, firstPrice: null, lastPrice: null, trades: [], bookSamples: 0,
    };
  }

  private ensure(timestamp: number) {
    if (!this.current) this.current = this.create(timestamp);
    if (timestamp >= this.current.end) {
      this.finalizeCurrent();
      this.current = this.create(timestamp);
    }
    return this.current;
  }

  private expectedTrades() {
    if (this.mode === "conservative") return 40;
    if (this.mode === "aggressive") return 12;
    if (this.mode === "auto") return Math.max(12, Math.round(median(this.closed.slice(-30).map((bar) => bar.tradeCount)) || 20));
    return 20;
  }

  ingestTrade(trade: PublicTrade, receivedAt = Date.now()) {
    if (trade.symbol !== this.symbol || !(trade.price > 0) || !(trade.size > 0)) return;
    const bar = this.ensure(trade.timestamp);
    if (trade.timestamp < bar.start) return;
    if (bar.firstPrice === null) bar.firstPrice = trade.price;
    bar.lastPrice = trade.price;
    bar.tradeCount += 1;
    bar.trades.push({ size: trade.size, side: trade.side });
    if (trade.side === "Buy") bar.takerBuyVolume += trade.size;
    else bar.takerSellVolume += trade.size;
    bar.latencyMs = Math.max(bar.latencyMs, receivedAt - trade.timestamp);
  }

  ingestLiquidation(side: "Buy" | "Sell", size: number, timestamp: number) {
    if (!(size > 0)) return;
    const bar = this.ensure(timestamp);
    if (side === "Buy") bar.buyLiquidationVolume += size;
    else bar.sellLiquidationVolume += size;
  }

  ingestOpenInterest(value: number, previous: number | null, timestamp: number) {
    const bar = this.ensure(timestamp);
    bar.openInterestChange = previous && previous > 0 ? (value - previous) / previous : null;
  }

  ingestBook(sample: OrderBookSample) {
    const bar = this.ensure(sample.timestamp);
    const weighted = (rows: [number, number][]) => rows.slice(0, 10).reduce((sum, [, size], index) => sum + size / (index + 1), 0);
    const bid = weighted(sample.bids), ask = weighted(sample.asks);
    const pressure = (bid - ask) / Math.max(bid + ask, 1e-9);
    bar.bookPressure += pressure;
    bar.bookSamples += 1;
    if (this.priorBook) {
      const totals = (book: OrderBookSample) => [book.bids.reduce((s, [, q]) => s + q, 0), book.asks.reduce((s, [, q]) => s + q, 0)];
      const [pb, pa] = totals(this.priorBook), [nb, na] = totals(sample);
      const bidChange = nb - pb, askChange = na - pa;
      bar.additions += Math.max(0, bidChange) + Math.max(0, askChange);
      bar.cancellations += Math.max(0, -bidChange) + Math.max(0, -askChange);
      const churn = bar.additions + bar.cancellations;
      if (churn > 0 && bar.cancellations / churn > 0.82 && sample.timestamp - this.priorBook.timestamp < 2_000) bar.possibleSpoofing = true;
    }
    this.priorBook = sample;
  }

  private finalizeCurrent() {
    const bar = this.current;
    if (!bar) return;
    const total = bar.takerBuyVolume + bar.takerSellVolume;
    bar.aggressiveDelta = bar.takerBuyVolume - bar.takerSellVolume;
    bar.executions = total;
    bar.normalizedDelta = total > 0 ? bar.aggressiveDelta / total : 0;
    this.cumulativeDelta += bar.aggressiveDelta;
    bar.cvd = this.cumulativeDelta;
    const previous = this.closed.at(-1), before = this.closed.at(-2);
    bar.cvdSlope = previous ? bar.cvd - previous.cvd : 0;
    bar.cvdAcceleration = before && previous ? bar.cvdSlope - previous.cvdSlope : 0;
    bar.averageTradeSize = bar.tradeCount ? total / bar.tradeCount : 0;
    const threshold = median(bar.trades.map((trade) => trade.size)) * 3;
    // Large trades are classified relative to this bar; no cross-symbol absolute threshold.
    bar.largeBuyVolume = bar.trades.filter((trade) => trade.side === "Buy" && trade.size >= threshold).reduce((sum, trade) => sum + trade.size, 0);
    bar.largeSellVolume = bar.trades.filter((trade) => trade.side === "Sell" && trade.size >= threshold).reduce((sum, trade) => sum + trade.size, 0);
    bar.bookPressure = bar.bookSamples ? bar.bookPressure / bar.bookSamples : 0;
    bar.persistentImbalance = previous ? (Math.sign(previous.bookPressure) === Math.sign(bar.bookPressure) ? bar.bookPressure : 0) : 0;
    const priceMove = bar.firstPrice && bar.lastPrice ? (bar.lastPrice - bar.firstPrice) / bar.firstPrice : 0;
    bar.priceEfficiency = total > 0 ? clamp(priceMove / Math.max(Math.abs(bar.normalizedDelta), 0.01), -1, 1) : 0;
    const priceResistance = 1 - Math.min(1, Math.abs(priceMove) * 1_000);
    bar.bullishAbsorption = Math.max(0, -bar.normalizedDelta) * priceResistance;
    bar.bearishAbsorption = Math.max(0, bar.normalizedDelta) * priceResistance;
    bar.absorption = bar.bullishAbsorption - bar.bearishAbsorption;
    bar.replenishment = (bar.additions - bar.cancellations) / Math.max(bar.additions + bar.cancellations, 1);
    const expectedTrades = this.expectedTrades();
    bar.completeness = clamp(Math.min(bar.tradeCount / expectedTrades, bar.bookSamples / 3), 0, 1);
    const deltaHistory = this.closed.slice(-60).map((item) => item.normalizedDelta);
    const cvdHistory = this.closed.slice(-60).map((item) => item.cvdSlope);
    const liqNet = bar.sellLiquidationVolume - bar.buyLiquidationVolume;
    const deltaComponent = deltaHistory.length >= 8 ? robustZ(bar.normalizedDelta, deltaHistory) / 3 : bar.normalizedDelta;
    const cvdComponent = cvdHistory.length >= 8 ? robustZ(bar.cvdSlope, cvdHistory) / 3 : Math.sign(bar.cvdSlope) * Math.min(1, Math.abs(bar.normalizedDelta));
    const oiComponent = bar.openInterestChange === null ? 0 : clamp(bar.openInterestChange * 100, -1, 1);
    const liqComponent = total ? clamp(liqNet / total, -1, 1) : 0;
    const raw = deltaComponent * AOFP_WEIGHTS.aggressiveDelta + cvdComponent * AOFP_WEIGHTS.cvd + bar.bookPressure * AOFP_WEIGHTS.book +
      clamp((bar.absorption + bar.replenishment) / 2, -1, 1) * AOFP_WEIGHTS.absorptionReplenishment + bar.priceEfficiency * AOFP_WEIGHTS.priceEfficiency +
      oiComponent * AOFP_WEIGHTS.openInterest + liqComponent * AOFP_WEIGHTS.liquidations;
    bar.confidence = Math.round(100 * bar.completeness * (bar.possibleSpoofing ? 0.7 : 1) * (bar.openInterestChange === null ? 0.9 : 1));
    if (bar.completeness >= 0.65) {
      bar.score = Math.round(clamp(raw * 100, -100, 100));
      bar.state = bar.score >= 55 ? "STRONG_BUYING" : bar.score >= 18 ? "BUYING" : bar.score <= -55 ? "STRONG_SELLING" : bar.score <= -18 ? "SELLING" : "BALANCED";
      bar.explanations = [
        `Aggressive delta ${(bar.normalizedDelta * 100).toFixed(1)}%`,
        `Weighted book pressure ${(bar.bookPressure * 100).toFixed(1)}%`,
        bar.possibleSpoofing ? "Possible spoof-like short-lived book churn detected" : "No dominant spoof-like churn detected",
      ];
    } else {
      bar.score = null;
      bar.state = "INSUFFICIENT_DATA";
      bar.explanations = ["Insufficient synchronized trades and order-book samples"];
    }
    bar.finalized = true;
    this.closed.push(copyBar(bar));
    if (this.closed.length > 500) this.closed.shift();
  }

  snapshot(now = Date.now()): OrderFlowBar[] {
    if (this.current && now >= this.current.end) this.ensure(now);
    const live = this.current ? (() => {
      const source = this.current!;
      const copy = copyBar(source);
      const total = source.takerBuyVolume + source.takerSellVolume;
      copy.aggressiveDelta = source.takerBuyVolume - source.takerSellVolume;
      copy.executions = total;
      copy.normalizedDelta = total ? copy.aggressiveDelta / total : 0;
      copy.bookPressure = source.bookSamples ? source.bookPressure / source.bookSamples : 0;
      const expectedTrades = this.expectedTrades();
      copy.completeness = clamp(Math.min(source.tradeCount / expectedTrades, source.bookSamples / 3), 0, 1);
      copy.confidence = Math.round(copy.completeness * 100 * (source.possibleSpoofing ? 0.7 : 1));
      if (copy.completeness >= 0.65) {
        copy.score = Math.round(clamp((copy.normalizedDelta * AOFP_WEIGHTS.aggressiveDelta + copy.bookPressure * AOFP_WEIGHTS.book) * 100, -100, 100));
        copy.state = copy.score >= 18 ? "BUYING" : copy.score <= -18 ? "SELLING" : "BALANCED";
        copy.explanations = ["Live partial bar; score may change until candle close"];
      } else {
        copy.score = null;
        copy.state = "INSUFFICIENT_DATA";
        copy.explanations = ["Collecting synchronized live trades and order-book samples"];
      }
      copy.finalized = false;
      return copy;
    })() : null;
    return live ? [...this.closed, live] : [...this.closed];
  }
}

export type OrderFlowBacktest = {
  status: "INSUFFICIENT_MICROSTRUCTURE_HISTORY" | "RESEARCH_ONLY";
  sample: number;
  directionalAccuracy: number | null;
  averageNextBarReturnBps: number | null;
  note: string;
};

/** Research-only validation. It accepts AOFP microstructure bars and never reconstructs flow from OHLCV. */
export function backtestOrderFlowBars(bars: OrderFlowBar[], minimumSample = 200): OrderFlowBacktest {
  const ordered = bars.filter((bar) => bar.finalized && bar.score !== null && bar.completeness >= 0.65 && bar.closePrice !== null)
    .sort((a, b) => a.start - b.start);
  const observations = ordered.slice(0, -1).flatMap((bar, index) => {
    const next = ordered[index + 1];
    if (!next || next.start !== bar.end || !(bar.closePrice! > 0) || next.closePrice === null) return [];
    const returnBps = ((next.closePrice - bar.closePrice!) / bar.closePrice!) * 10_000;
    return [{ correct: Math.sign(bar.score!) === Math.sign(returnBps), signedReturn: Math.sign(bar.score!) * returnBps }];
  });
  if (observations.length < minimumSample) return { status: "INSUFFICIENT_MICROSTRUCTURE_HISTORY", sample: observations.length, directionalAccuracy: null, averageNextBarReturnBps: null, note: "AOFP remains context-only and historically unvalidated." };
  return {
    status: "RESEARCH_ONLY", sample: observations.length,
    directionalAccuracy: observations.filter((item) => item.correct).length / observations.length,
    averageNextBarReturnBps: observations.reduce((sum, item) => sum + item.signedReturn, 0) / observations.length,
    note: "Research metric only; it does not authorize live trading or convert AOFP into a standalone signal.",
  };
}
