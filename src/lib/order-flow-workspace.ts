export type TradeTapeItem = {
  id: string;
  symbol: string;
  price: number;
  quantity: number;
  notional: number;
  side: "Buy" | "Sell";
  timestamp: number;
  sequence: number | null;
  blockTrade: boolean;
};

export type TradeBurst = {
  id: string;
  side: "Buy" | "Sell";
  startedAt: number;
  endedAt: number;
  price: number;
  quantity: number;
  notional: number;
  trades: number;
  blockTrade: boolean;
};

export type AggregatedBookLevel = { price: number; quantity: number; notional: number };
export type CumulativeBookLevel = AggregatedBookLevel & { cumulativeQuantity: number; cumulativeNotional: number };

export class TradeTapeBuffer {
  private readonly items: TradeTapeItem[] = [];
  private readonly ids = new Set<string>();
  private readonly limit: number;

  constructor(limit = 500) { this.limit = limit; }

  ingest(incoming: TradeTapeItem[]) {
    for (const item of incoming) {
      if (this.ids.has(item.id) || !item.id || !item.symbol || !(item.price > 0) || !(item.quantity > 0) ||
        !(item.notional > 0) || !Number.isInteger(item.timestamp) || item.timestamp <= 0) continue;
      this.ids.add(item.id);
      this.items.push({ ...item });
    }
    this.items.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
    while (this.items.length > this.limit) {
      const removed = this.items.shift();
      if (removed) this.ids.delete(removed.id);
    }
  }

  snapshot() { return [...this.items].reverse().map((item) => ({ ...item })); }
}

export function groupTradeBursts(trades: TradeTapeItem[], windowMs = 250, priceToleranceBps = 1): TradeBurst[] {
  const ordered = trades.toSorted((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
  const bursts: TradeBurst[] = [];
  for (const trade of ordered) {
    const current = bursts.at(-1);
    const priceDistanceBps = current ? Math.abs(trade.price - current.price) / current.price * 10_000 : Infinity;
    if (current && current.side === trade.side && trade.timestamp - current.endedAt <= windowMs && priceDistanceBps <= priceToleranceBps) {
      const notional = current.notional + trade.notional;
      current.price = (current.price * current.quantity + trade.price * trade.quantity) / (current.quantity + trade.quantity);
      current.quantity += trade.quantity;
      current.notional = notional;
      current.trades += 1;
      current.endedAt = trade.timestamp;
      current.blockTrade ||= trade.blockTrade;
      current.id = `${current.id.split(":")[0]}:${trade.id}`;
    } else {
      bursts.push({ id: `${trade.id}:${trade.id}`, side: trade.side, startedAt: trade.timestamp, endedAt: trade.timestamp, price: trade.price,
        quantity: trade.quantity, notional: trade.notional, trades: 1, blockTrade: trade.blockTrade });
    }
  }
  return [...bursts].reverse();
}

export function aggregateBookLevels(rows: [number, number][], side: "bid" | "ask", tickSize: number, multiplier = 1, depth = 20): AggregatedBookLevel[] {
  const bucket = tickSize > 0 && multiplier > 0 ? tickSize * multiplier : 0;
  const levels = new Map<number, number>();
  for (const [price, quantity] of rows) {
    if (!(price > 0) || !(quantity > 0)) continue;
    const groupedPrice = bucket > 0
      ? (side === "bid" ? Math.floor((price + bucket * 1e-9) / bucket) : Math.ceil((price - bucket * 1e-9) / bucket)) * bucket
      : price;
    const normalized = Number(groupedPrice.toPrecision(15));
    levels.set(normalized, (levels.get(normalized) ?? 0) + quantity);
  }
  return [...levels].map(([price, quantity]) => ({ price, quantity, notional: price * quantity }))
    .sort((a, b) => side === "bid" ? b.price - a.price : a.price - b.price).slice(0, Math.max(1, depth));
}

/** Adds running depth from best price outwards without changing book order. */
export function cumulativeBookLevels(items: AggregatedBookLevel[]): CumulativeBookLevel[] {
  let cumulativeQuantity = 0, cumulativeNotional = 0;
  return items.map((item) => ({ ...item, cumulativeQuantity: cumulativeQuantity += item.quantity, cumulativeNotional: cumulativeNotional += item.notional }));
}

/** Keeps DOM zoom, depth and volume-bar scale independent for every market. */
export function orderFlowWorkspaceStorageKey(symbol: string) {
  return `axiom-flow:workspace:v3:${symbol.trim().toUpperCase()}`;
}
