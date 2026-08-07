import type { Candle } from "./market.ts";

export type ElliottDirection = "BULLISH" | "BEARISH";
export type ElliottPivot = {
  index: number;
  time: number;
  price: number;
  type: "HIGH" | "LOW";
  confirmedAt: number;
};

export type ElliottWavePoint = ElliottPivot & { label: "0" | "1" | "2" | "3" | "4" | "5" | "A" | "B" | "C" };
export type ElliottPattern = {
  id: string;
  direction: ElliottDirection;
  status: "IMPULSE_COMPLETE" | "CORRECTION_COMPLETE";
  points: ElliottWavePoint[];
  confidence: number;
  variant: "STANDARD_IMPULSE" | "TRUNCATED_FIFTH_CANDIDATE";
  confirmationTime: number;
  invalidationPrice: number;
  ratios: { wave2: number; wave3: number; wave4: number; wave5: number };
  rules: string[];
};

export type ElliottDevelopingWave = {
  direction: ElliottDirection;
  points: ElliottWavePoint[];
  confidence: number;
  invalidationPrice: number;
};

export type ElliottProjectionPoint = {
  label: "1?" | "2?" | "3?" | "4?" | "5?" | "A?" | "B?" | "C?";
  price: number;
  priceLow: number;
  priceHigh: number;
  barsAhead: number;
};
export type ElliottProjection = {
  source: "DEVELOPING_IMPULSE" | "POST_IMPULSE_CORRECTION" | "POST_CORRECTION_IMPULSE";
  direction: ElliottDirection;
  anchorTime: number;
  anchorPrice: number;
  points: ElliottProjectionPoint[];
  confirmedPoints: ElliottWavePoint[];
  invalidationPrice: number;
  confidence: number;
};

export type ElliottAnalysis = {
  pivots: ElliottPivot[];
  patterns: ElliottPattern[];
  developing: ElliottDevelopingWave | null;
  projection: ElliottProjection | null;
  status: "INSUFFICIENT_DATA" | "NO_VALID_COUNT" | "DEVELOPING" | "IMPULSE_COMPLETE" | "CORRECTION_COMPLETE";
};

export type ElliottOptions = { pivotRadius?: number; minimumAtrMove?: number; minimumPercentMove?: number; maximumPatterns?: number };

const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));
const directionSign = (direction: ElliottDirection) => direction === "BULLISH" ? 1 : -1;

function localAtr(candles: Candle[], index: number, period = 14) {
  const from = Math.max(0, index - period + 1);
  let total = 0;
  for (let cursor = from; cursor <= index; cursor += 1) {
    const candle = candles[cursor];
    const previousClose = cursor > 0 ? candles[cursor - 1].c : candle.o;
    total += Math.max(candle.h - candle.l, Math.abs(candle.h - previousClose), Math.abs(candle.l - previousClose));
  }
  return total / Math.max(1, index - from + 1);
}

export function detectElliottPivots(candles: Candle[], options: ElliottOptions = {}): ElliottPivot[] {
  const radius = clamp(Math.round(options.pivotRadius ?? 3), 2, 8);
  const minimumAtrMove = options.minimumAtrMove ?? 0.65;
  const minimumPercentMove = options.minimumPercentMove ?? 0.0025;
  if (candles.length < radius * 2 + 3) return [];
  const raw: ElliottPivot[] = [];
  for (let index = radius; index < candles.length - radius; index += 1) {
    const candle = candles[index];
    const neighbours = candles.slice(index - radius, index + radius + 1);
    const other = neighbours.filter((_, offset) => offset !== radius);
    const high = other.every((item) => candle.h >= item.h) && other.some((item) => candle.h > item.h);
    const low = other.every((item) => candle.l <= item.l) && other.some((item) => candle.l < item.l);
    if (high === low) continue;
    raw.push({ index, time: candle.t, price: high ? candle.h : candle.l, type: high ? "HIGH" : "LOW", confirmedAt: candles[index + radius].t });
  }
  const pivots: ElliottPivot[] = [];
  for (const candidate of raw) {
    const previous = pivots.at(-1);
    if (!previous) { pivots.push(candidate); continue; }
    if (candidate.type === previous.type) {
      const moreExtreme = candidate.type === "HIGH" ? candidate.price >= previous.price : candidate.price <= previous.price;
      if (moreExtreme) pivots[pivots.length - 1] = candidate;
      continue;
    }
    const threshold = Math.max(candidate.price * minimumPercentMove, localAtr(candles, candidate.index) * minimumAtrMove);
    if (Math.abs(candidate.price - previous.price) >= threshold) pivots.push(candidate);
  }
  return pivots;
}

function fibonacciFit(value: number, targets: number[], tolerance: number) {
  const distance = Math.min(...targets.map((target) => Math.abs(value - target)));
  return clamp(1 - distance / tolerance, 0, 1);
}

export function evaluateElliottImpulse(points: ElliottPivot[]): ElliottPattern | null {
  if (points.length !== 6) return null;
  const direction: ElliottDirection = points[0].type === "LOW" ? "BULLISH" : "BEARISH";
  const expected = direction === "BULLISH" ? ["LOW", "HIGH", "LOW", "HIGH", "LOW", "HIGH"] : ["HIGH", "LOW", "HIGH", "LOW", "HIGH", "LOW"];
  if (points.some((point, index) => point.type !== expected[index])) return null;
  const sign = directionSign(direction);
  const advance = (from: number, to: number) => sign * (to - from);
  const wave1 = advance(points[0].price, points[1].price);
  const wave2Move = advance(points[2].price, points[1].price);
  const wave3 = advance(points[2].price, points[3].price);
  const wave4Move = advance(points[4].price, points[3].price);
  const wave5 = advance(points[4].price, points[5].price);
  if (![wave1, wave2Move, wave3, wave4Move, wave5].every((value) => Number.isFinite(value) && value > 0)) return null;
  const wave2 = wave2Move / wave1;
  const wave3Ratio = wave3 / wave1;
  const wave4 = wave4Move / wave3;
  const wave5Ratio = wave5 / wave1;
  const wave2HoldsOrigin = advance(points[0].price, points[2].price) > 0;
  const wave3BreaksWave1 = advance(points[1].price, points[3].price) > 0;
  const wave4DoesNotOverlap = advance(points[1].price, points[4].price) > 0;
  const wave5BreaksWave3 = advance(points[3].price, points[5].price) > 0;
  const wave3NotShortest = wave3 >= Math.min(wave1, wave5);
  const ratiosPlausible = wave2 >= .1 && wave2 <= .95 && wave3Ratio >= .8 && wave4 >= .08 && wave4 <= .78 && wave5Ratio >= .2;
  const truncationGap = Math.max(0, advance(points[5].price, points[3].price));
  const truncatedFifthCandidate = !wave5BreaksWave3 && wave3Ratio >= 1.4 && truncationGap <= wave1 * .5;
  const path = points.slice(1).reduce((sum, point, index) => sum + Math.abs(point.price - points[index].price), 0);
  const efficiency = Math.abs(points[5].price - points[0].price) / Math.max(path, Number.EPSILON);
  if (!wave2HoldsOrigin || !wave3BreaksWave1 || !wave4DoesNotOverlap || (!wave5BreaksWave3 && !truncatedFifthCandidate) || !wave3NotShortest || !ratiosPlausible || efficiency < .2) return null;
  const confidence = Math.round(clamp(
    58 +
    fibonacciFit(wave2, [.382, .5, .618, .786], .28) * 9 +
    fibonacciFit(wave3Ratio, [1, 1.618, 2.618], .72) * 11 +
    fibonacciFit(wave4, [.236, .382, .5], .24) * 8 +
    fibonacciFit(wave5Ratio, [.382, .618, 1, 1.618], .42) * 7 +
    clamp(efficiency, 0, 1) * 5 -
    (truncatedFifthCandidate ? 11 : 0),
    0, 96,
  ));
  const labels = ["0", "1", "2", "3", "4", "5"] as const;
  return {
    id: `elliott:${points[0].time}:${points[5].time}`,
    direction,
    status: "IMPULSE_COMPLETE",
    variant: truncatedFifthCandidate ? "TRUNCATED_FIFTH_CANDIDATE" : "STANDARD_IMPULSE",
    points: points.map((point, index) => ({ ...point, label: labels[index] })),
    confidence,
    confirmationTime: points[5].confirmedAt,
    invalidationPrice: points[0].price,
    ratios: { wave2, wave3: wave3Ratio, wave4, wave5: wave5Ratio },
    rules: [
      "wave 2 holds wave 0",
      "wave 3 exceeds wave 1",
      "wave 4 does not overlap wave 1",
      "wave 3 is not shortest",
      truncatedFifthCandidate ? "wave 5 is a bounded truncation candidate after an extended wave 3" : "wave 5 exceeds wave 3",
    ],
  };
}

function withCorrection(pattern: ElliottPattern, tail: ElliottPivot[]): ElliottPattern {
  if (tail.length < 3) return pattern;
  const [a, b, c] = tail;
  const sign = directionSign(pattern.direction);
  const wave5 = pattern.points[5];
  const total = Math.abs(wave5.price - pattern.points[0].price);
  const expected = pattern.direction === "BULLISH" ? ["LOW", "HIGH", "LOW"] : ["HIGH", "LOW", "HIGH"];
  if ([a, b, c].some((point, index) => point.type !== expected[index])) return pattern;
  const aMove = sign * (wave5.price - a.price);
  const bMove = sign * (b.price - a.price);
  const cMove = sign * (b.price - c.price);
  const aRatio = aMove / total;
  const bRatio = bMove / aMove;
  const cRatio = cMove / aMove;
  const cBeyondA = sign * (a.price - c.price) > 0;
  const originHolds = sign * (c.price - pattern.points[0].price) > 0;
  if (!(aRatio >= .15 && aRatio <= .82 && bRatio >= .2 && bRatio <= .9 && cRatio >= .5 && cRatio <= 1.8 && cBeyondA && originHolds)) return pattern;
  const labels = ["A", "B", "C"] as const;
  return {
    ...pattern,
    status: "CORRECTION_COMPLETE",
    points: [...pattern.points, ...[a, b, c].map((point, index) => ({ ...point, label: labels[index] }))],
    confidence: Math.round(clamp(pattern.confidence * .82 + fibonacciFit(aRatio, [.382, .5, .618], .25) * 6 + fibonacciFit(bRatio, [.382, .5, .618], .3) * 5 + fibonacciFit(cRatio, [.618, 1, 1.618], .45) * 5, 0, 96)),
    confirmationTime: c.confirmedAt,
  };
}

function developingImpulse(pivots: ElliottPivot[]): ElliottDevelopingWave | null {
  let best: ElliottDevelopingWave | null = null;
  for (const length of [5, 4, 3]) {
    for (let start = Math.max(0, pivots.length - 14); start <= pivots.length - length; start += 1) {
      const points = pivots.slice(start, start + length);
      const direction: ElliottDirection = points[0].type === "LOW" ? "BULLISH" : "BEARISH";
      const expected = direction === "BULLISH" ? ["LOW", "HIGH", "LOW", "HIGH", "LOW"] : ["HIGH", "LOW", "HIGH", "LOW", "HIGH"];
      if (points.some((point, index) => point.type !== expected[index])) continue;
      const sign = directionSign(direction);
      const wave1 = sign * (points[1].price - points[0].price);
      const wave2Ratio = sign * (points[1].price - points[2].price) / wave1;
      if (!(wave1 > 0 && wave2Ratio >= .1 && wave2Ratio <= .95 && sign * (points[2].price - points[0].price) > 0)) continue;
      if (length >= 4) {
        const wave3 = sign * (points[3].price - points[2].price);
        if (!(sign * (points[3].price - points[1].price) > 0 && wave3 / wave1 >= .8)) continue;
      }
      if (length >= 5) {
        const wave3 = sign * (points[3].price - points[2].price);
        const wave4Ratio = sign * (points[3].price - points[4].price) / wave3;
        if (!(sign * (points[4].price - points[1].price) > 0 && wave4Ratio >= .08 && wave4Ratio <= .78)) continue;
      }
      const labels = ["0", "1", "2", "3", "4"] as const;
      const candidate: ElliottDevelopingWave = {
        direction,
        points: points.map((point, index) => ({ ...point, label: labels[index] })),
        confidence: Math.min(82, 48 + length * 7),
        invalidationPrice: points[0].price,
      };
      if (!best || candidate.points.at(-1)!.index > best.points.at(-1)!.index || (candidate.points.at(-1)!.index === best.points.at(-1)!.index && candidate.points.length > best.points.length)) best = candidate;
    }
    if (best) break;
  }
  return best;
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 6;
}

function projectionPoint(label: ElliottProjectionPoint["label"], firstPrice: number, secondPrice: number, barsAhead: number): ElliottProjectionPoint {
  const priceLow = Math.min(firstPrice, secondPrice);
  const priceHigh = Math.max(firstPrice, secondPrice);
  return { label, price: (priceLow + priceHigh) / 2, priceLow, priceHigh, barsAhead };
}

function buildProjection(candles: Candle[], pattern: ElliottPattern | null, developing: ElliottDevelopingWave | null, pivots: ElliottPivot[]): ElliottProjection | null {
  const lastCandle = candles.at(-1);
  if (!lastCandle) return null;
  const patternEnd = pattern?.points.at(-1)?.index ?? -1;
  const developingEnd = developing?.points.at(-1)?.index ?? -1;
  if (developing && developingEnd > patternEnd) {
    const points = developing.points;
    const sign = directionSign(developing.direction);
    const wave1 = Math.abs(points[1].price - points[0].price);
    const durations = points.slice(1).map((point, index) => point.index - points[index].index);
    const spacing = clamp(Math.round(median(durations)), 3, 8);
    const projected: ElliottProjectionPoint[] = [];
    if (points.length === 3) {
      const wave3 = projectionPoint("3?", points[2].price + sign * wave1, points[2].price + sign * wave1 * 1.618, spacing);
      const wave3Length = Math.abs(wave3.price - points[2].price);
      const wave4 = projectionPoint("4?", wave3.price - sign * wave3Length * .5, wave3.price - sign * wave3Length * .236, spacing * 2);
      projected.push(wave3, wave4, projectionPoint("5?", wave4.price + sign * wave1 * .618, wave4.price + sign * wave1, spacing * 3));
    } else if (points.length === 4) {
      const wave3Length = Math.abs(points[3].price - points[2].price);
      const wave4 = projectionPoint("4?", points[3].price - sign * wave3Length * .5, points[3].price - sign * wave3Length * .236, spacing);
      projected.push(wave4, projectionPoint("5?", wave4.price + sign * wave1 * .618, wave4.price + sign * wave1, spacing * 2));
    } else {
      const truncatedBoundary = points[3].price - sign * wave1 * .25;
      const minimumAdvance = points[4].price + sign * wave1 * .2;
      const lowerTarget = sign * truncatedBoundary > sign * minimumAdvance ? truncatedBoundary : minimumAdvance;
      projected.push(projectionPoint("5?", lowerTarget, points[4].price + sign * wave1, spacing));
    }
    return { source: "DEVELOPING_IMPULSE", direction: developing.direction, anchorTime: lastCandle.t, anchorPrice: lastCandle.c, points: projected, confirmedPoints: [], invalidationPrice: developing.invalidationPrice, confidence: Math.round(developing.confidence * .72) };
  }
  if (!pattern || lastCandle.t - pattern.confirmationTime > (candles[1]?.t - candles[0]?.t || 1) * 160) return null;
  const sign = directionSign(pattern.direction);
  const start = pattern.points[0];
  const fifth = pattern.points[5];
  const range = Math.abs(fifth.price - start.price);
  const durations = pattern.points.slice(1, 6).map((point, index) => point.index - pattern.points[index].index);
  const spacing = clamp(Math.round(median(durations)), 3, 8);
  if (pattern.status === "CORRECTION_COMPLETE") {
    const correction = pattern.points[8];
    const wave1 = projectionPoint("1?", correction.price + sign * range * .236, correction.price + sign * range * .5, spacing);
    const wave2 = projectionPoint("2?", wave1.price - sign * range * .25, wave1.price - sign * range * .118, spacing * 2);
    return {
      source: "POST_CORRECTION_IMPULSE", direction: pattern.direction, anchorTime: lastCandle.t, anchorPrice: lastCandle.c,
      points: [wave1, wave2, projectionPoint("3?", wave2.price + sign * range * .5, wave2.price + sign * range, spacing * 3)],
      confirmedPoints: [],
      invalidationPrice: correction.price - sign * range * .1, confidence: Math.round(pattern.confidence * .62),
    };
  }
  const tail = pivots.filter((pivot) => pivot.index > fifth.index).slice(0, 2);
  const expectedA = pattern.direction === "BULLISH" ? "LOW" : "HIGH";
  const expectedB = pattern.direction === "BULLISH" ? "HIGH" : "LOW";
  const a = tail[0];
  const aMove = a && a.type === expectedA ? sign * (fifth.price - a.price) : 0;
  const validA = Boolean(a && aMove / range >= .1 && aMove / range <= .9);
  const b = tail[1];
  const bMove = validA && b && b.type === expectedB ? sign * (b.price - a.price) : 0;
  const validB = Boolean(validA && b && bMove / aMove >= .15 && bMove / aMove <= 1.25);
  const confirmedPoints: ElliottWavePoint[] = [];
  if (validA) confirmedPoints.push({ ...a, label: "A" });
  if (validB) confirmedPoints.push({ ...b, label: "B" });
  let points: ElliottProjectionPoint[];
  if (validB) {
    points = [projectionPoint("C?", b.price - sign * aMove * 1.618, b.price - sign * aMove * .618, spacing)];
  } else if (validA) {
    const projectedB = projectionPoint("B?", a.price + sign * aMove * .382, a.price + sign * aMove * .786, spacing);
    points = [projectedB, projectionPoint("C?", projectedB.price - sign * aMove * 1.618, projectedB.price - sign * aMove * .618, spacing * 2)];
  } else {
    const projectedA = projectionPoint("A?", fifth.price - sign * range * .5, fifth.price - sign * range * .236, spacing);
    const projectedB = projectionPoint("B?", projectedA.price + sign * Math.abs(fifth.price - projectedA.price) * .382, projectedA.price + sign * Math.abs(fifth.price - projectedA.price) * .786, spacing * 2);
    points = [projectedA, projectedB, projectionPoint("C?", fifth.price - sign * range * .786, fifth.price - sign * range * .5, spacing * 3)];
  }
  return {
    source: "POST_IMPULSE_CORRECTION", direction: pattern.direction, anchorTime: lastCandle.t, anchorPrice: lastCandle.c,
    points,
    confirmedPoints,
    invalidationPrice: start.price, confidence: Math.round(pattern.confidence * .62),
  };
}

export function analyzeElliottWaves(candles: Candle[], options: ElliottOptions = {}): ElliottAnalysis {
  if (candles.length < 40) return { pivots: [], patterns: [], developing: null, projection: null, status: "INSUFFICIENT_DATA" };
  const pivots = detectElliottPivots(candles, options);
  const candidates: ElliottPattern[] = [];
  for (let start = 0; start <= pivots.length - 6; start += 1) {
    const impulse = evaluateElliottImpulse(pivots.slice(start, start + 6));
    if (impulse && impulse.confidence >= 64) candidates.push(withCorrection(impulse, pivots.slice(start + 6, start + 9)));
  }
  const patterns: ElliottPattern[] = [];
  for (const candidate of candidates.sort((a, b) => a.points[5].index - b.points[5].index || b.confidence - a.confidence)) {
    const previous = patterns.at(-1);
    if (!previous || candidate.points[0].index > previous.points.at(-1)!.index) patterns.push(candidate);
    else if (candidate.points.at(-1)!.index >= previous.points.at(-1)!.index && candidate.confidence > previous.confidence + 5) patterns[patterns.length - 1] = candidate;
  }
  const limitedPatterns = patterns.slice(-(options.maximumPatterns ?? 6));
  const latestPattern = limitedPatterns.at(-1) ?? null;
  const developing = developingImpulse(pivots);
  const projection = buildProjection(candles, latestPattern, developing, pivots);
  const developingIsNewer = developing && developing.points.at(-1)!.index > (latestPattern?.points.at(-1)?.index ?? -1);
  const status = developingIsNewer ? "DEVELOPING" : latestPattern?.status ?? (pivots.length >= 3 ? "NO_VALID_COUNT" : "INSUFFICIENT_DATA");
  return { pivots, patterns: limitedPatterns, developing: developingIsNewer ? developing : null, projection, status };
}
