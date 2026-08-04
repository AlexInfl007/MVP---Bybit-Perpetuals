export type LiquidityHeatmapLevel = { price: number; quantity: number; side: "bid" | "ask" };
export type LiquidityHeatmapFrame = { symbol: string; timestamp: number; levels: LiquidityHeatmapLevel[] };

export class LiquidityHeatmapBuffer {
  private readonly frames: LiquidityHeatmapFrame[] = [];
  private readonly symbol: string;
  private readonly bucketMs: number;
  private readonly frameLimit: number;
  private readonly levelsPerSide: number;

  constructor(symbol: string, bucketMs = 1_000, frameLimit = 300, levelsPerSide = 25) {
    this.symbol = symbol;
    this.bucketMs = Math.max(100, bucketMs);
    this.frameLimit = Math.max(1, frameLimit);
    this.levelsPerSide = Math.max(1, levelsPerSide);
  }

  ingest(timestamp: number, bids: [number, number][], asks: [number, number][]) {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return;
    const bucket = Math.floor(timestamp / this.bucketMs) * this.bucketMs;
    const select = (rows: [number, number][], side: "bid" | "ask") => rows
      .filter(([price, quantity]) => Number.isFinite(price) && price > 0 && Number.isFinite(quantity) && quantity > 0)
      .slice(0, this.levelsPerSide)
      .map(([price, quantity]) => ({ price, quantity, side }));
    const frame = { symbol: this.symbol, timestamp: bucket, levels: [...select(bids, "bid"), ...select(asks, "ask")] };
    const current = this.frames.at(-1);
    if (current?.timestamp === bucket) this.frames[this.frames.length - 1] = frame;
    else {
      this.frames.push(frame);
      if (this.frames.length > this.frameLimit) this.frames.splice(0, this.frames.length - this.frameLimit);
    }
  }

  latestTimestamp() { return this.frames.at(-1)?.timestamp ?? null; }
  snapshot() { return this.frames.map((frame) => ({ ...frame, levels: frame.levels.map((level) => ({ ...level })) })); }
}

export function heatmapIntensity(quantity: number, reference: number) {
  if (!(quantity > 0) || !(reference > 0)) return 0;
  return Math.max(0, Math.min(1, Math.log1p(quantity) / Math.log1p(reference)));
}
