export type ChartLogicalRange = { from: number; to: number };

export function defaultChartLogicalRange(candleCount: number): ChartLogicalRange {
  const count = Math.max(1, Math.floor(candleCount));
  return { from: Math.max(0, count - 180), to: count + 8 };
}

export function restoreChartLogicalRange(saved: Partial<ChartLogicalRange> | null, candleCount: number): ChartLogicalRange {
  if (!saved || !Number.isFinite(saved.from) || !Number.isFinite(saved.to) || Number(saved.to) <= Number(saved.from)) {
    return defaultChartLogicalRange(candleCount);
  }

  const count = Math.max(1, Math.floor(candleCount));
  const minimum = -10;
  const maximum = count + 20;
  const width = Math.max(1, Math.min(Number(saved.to) - Number(saved.from), maximum - minimum));
  const from = Math.min(Math.max(Number(saved.from), minimum), maximum - width);

  return { from, to: from + width };
}
