export type ChartLogicalRange = { from: number; to: number };

const MIN_VISIBLE_BARS = 12;
const MAX_VISIBLE_BARS = 5_000;

export function defaultChartLogicalRange(candleCount: number): ChartLogicalRange {
  const count = Math.max(1, Math.floor(candleCount));
  return { from: Math.max(0, count - 180), to: count + 8 };
}

export function restoreChartLogicalRange(saved: Partial<ChartLogicalRange> | null, candleCount: number): ChartLogicalRange {
  if (!saved || !Number.isFinite(saved.from) || !Number.isFinite(saved.to) || Number(saved.to) <= Number(saved.from)) {
    return defaultChartLogicalRange(candleCount);
  }

  const count = Math.max(1, Math.floor(candleCount));
  const requestedWidth = Math.max(MIN_VISIBLE_BARS, Math.min(Number(saved.to) - Number(saved.from), MAX_VISIBLE_BARS));
  const margin = Math.max(60, requestedWidth * .5);
  const minimum = -margin;
  const maximum = count + margin;
  const width = Math.min(requestedWidth, maximum - minimum);
  const from = Math.min(Math.max(Number(saved.from), minimum), maximum - width);

  return { from, to: from + width };
}

export function zoomChartLogicalRange(range: ChartLogicalRange, factor: number): ChartLogicalRange {
  if (!Number.isFinite(factor) || factor <= 0 || !Number.isFinite(range.from) || !Number.isFinite(range.to) || range.to <= range.from) return range;
  const center = (range.from + range.to) / 2;
  const width = Math.max(MIN_VISIBLE_BARS, Math.min(MAX_VISIBLE_BARS, (range.to - range.from) / factor));
  return { from: center - width / 2, to: center + width / 2 };
}

export function panChartLogicalRange(range: ChartLogicalRange, direction: -1 | 1, fraction = .2): ChartLogicalRange {
  if (!Number.isFinite(range.from) || !Number.isFinite(range.to) || range.to <= range.from) return range;
  const shift = (range.to - range.from) * Math.max(.05, Math.min(1, fraction)) * direction;
  return { from: range.from + shift, to: range.to + shift };
}
