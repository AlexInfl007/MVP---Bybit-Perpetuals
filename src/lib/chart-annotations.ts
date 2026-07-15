import { INTERVAL_MS, type SupportedInterval } from "./strategy-config.ts";
import { detectCandidate, type Candidate, type Candle, type Market, type SetupId, type TradeDirection } from "./market.ts";
import type { StructureEvent } from "./market-explanation.ts";
import type { LiquidityLevel } from "./liquidity-analysis.ts";
import type { SignalStatus } from "./signal-store.ts";
import type { HistoricalSignalOpportunity } from "./historical-signals.ts";

export type ChartAnnotationMarker = {
  time: number;
  position: "aboveBar" | "belowBar" | "inBar";
  color: string;
  shape: "arrowUp" | "arrowDown" | "circle" | "square";
  text: string;
};

export type ChartSignal = {
  id: string;
  signal?: SetupId;
  direction: TradeDirection;
  candleTime: number;
  status: SignalStatus;
  resolvedAt?: number;
};

export function alignMarkerTime(candles: Candle[], timestamp: number) {
  let best = candles[0]?.t ?? timestamp;
  for (const candle of candles) {
    if (candle.t > timestamp) break;
    best = candle.t;
  }
  return best;
}

export function buildChartAnnotationMarkers({
  candles,
  candidate,
  levels,
  structureEvents,
  signals,
  historicalSignals = [],
  market,
  showVolumeMarkers = true,
  showOpenInterestMarkers = true,
  showFundingMarkers = true,
  showLiquidationMarkers = true,
}: {
  candles: Candle[];
  candidate: Candidate | null;
  levels: LiquidityLevel[];
  structureEvents: StructureEvent[];
  signals: ChartSignal[];
  historicalSignals?: HistoricalSignalOpportunity[];
  market?: Market | null;
  showVolumeMarkers?: boolean;
  showOpenInterestMarkers?: boolean;
  showFundingMarkers?: boolean;
  showLiquidationMarkers?: boolean;
}): ChartAnnotationMarker[] {
  if (!candles.length) return [];
  const markers: ChartAnnotationMarker[] = [];
  const latest = candles.at(-1)!;

  if (candidate) {
    markers.push({
      time: latest.t,
      position: candidate.direction === "LONG" ? "belowBar" : "aboveBar",
      color: "#a58fff",
      shape: candidate.direction === "LONG" ? "arrowUp" : "arrowDown",
      text: candidate.accepted ? candidate.setup.replace(/_(LONG|SHORT)$/, "") : "FILTERED",
    });
  }

  for (const marker of buildHistoricalSetupMarkers(candles)) {
    markers.push(marker);
  }

  for (const signal of signals.slice(-12)) {
    const entryTime = alignMarkerTime(candles, signal.candleTime);
    markers.push({
      time: entryTime,
      position: signal.direction === "LONG" ? "belowBar" : "aboveBar",
      color: signal.direction === "LONG" ? "#17d89b" : "#f05a78",
      shape: signal.direction === "LONG" ? "arrowUp" : "arrowDown",
      text: signal.signal ? `${signal.signal.replace(/_(LONG|SHORT)$/, "")}` : "ENTRY",
    });
    if (signal.resolvedAt && ["TARGET_REACHED", "STOPPED", "EXPIRED"].includes(signal.status)) {
      markers.push({
        time: alignMarkerTime(candles, signal.resolvedAt),
        position: signal.direction === "LONG" ? "aboveBar" : "belowBar",
        color: signal.status === "TARGET_REACHED" ? "#17d89b" : signal.status === "STOPPED" ? "#f05a78" : "#9aa3b2",
        shape: signal.status === "TARGET_REACHED" ? "circle" : signal.status === "STOPPED" ? "square" : "circle",
        text: signal.status === "TARGET_REACHED" ? "TP" : signal.status === "STOPPED" ? "SL" : "TIME",
      });
    }
  }

  const firstTime = candles[0].t;
  const lastTime = candles.at(-1)!.t;
  for (const signal of historicalSignals
    .filter((item) => item.entryTime >= firstTime && item.entryTime <= lastTime)
    .slice(0, 40)) {
    markers.push({
      time: alignMarkerTime(candles, signal.entryTime),
      position: signal.direction === "LONG" ? "belowBar" : "aboveBar",
      color: signal.profitable ? "#17d89b" : "#f05a78",
      shape: signal.direction === "LONG" ? "arrowUp" : "arrowDown",
      text: signal.profitable ? "H+" : "H-",
    });
    if (signal.exitTime >= firstTime && signal.exitTime <= lastTime) {
      markers.push({
        time: alignMarkerTime(candles, signal.exitTime),
        position: signal.direction === "LONG" ? "aboveBar" : "belowBar",
        color: signal.outcome === "TARGET" ? "#17d89b" : signal.outcome === "STOP" ? "#f05a78" : "#9aa3b2",
        shape: signal.outcome === "STOP" ? "square" : "circle",
        text: signal.outcome === "TARGET" ? "TP" : signal.outcome === "STOP" ? "SL" : "TIME",
      });
    }
  }

  for (const event of structureEvents.slice(-14)) {
    const type = event.type;
    const bullish = event.direction === "bullish";
    markers.push({
      time: alignMarkerTime(candles, event.timestamp),
      position: bullish ? "belowBar" : event.direction === "bearish" ? "aboveBar" : "inBar",
      color: bullish ? "#17d89b" : event.direction === "bearish" ? "#f05a78" : "#6f7a8c",
      shape: type === "BREAK_OF_STRUCTURE" || type === "CHANGE_OF_CHARACTER"
        ? bullish ? "arrowUp" : "arrowDown"
        : type === "FAILED_BREAKOUT"
          ? "square"
          : "circle",
      text: structureLabel(type),
    });
  }

  for (const level of levels.filter((item) => item.sweeps > 0).slice(0, 10)) {
    markers.push({
      time: alignMarkerTime(candles, level.timestamp),
      position: "inBar",
      color: "#876cff",
      shape: "circle",
      text: `${level.sourceTimeframe}m`,
    });
    for (const timestamp of level.sweepTimestamps.slice(-2)) {
      markers.push({
        time: alignMarkerTime(candles, timestamp),
        position: "inBar",
        color: "#e3a55e",
        shape: "square",
        text: "SWEEP",
      });
    }
  }

  if (showVolumeMarkers) {
    for (const marker of buildVolumeMarkers(candles)) markers.push(marker);
  }

  if (showOpenInterestMarkers && market) {
    for (const marker of buildOpenInterestMarkers(candles, market)) markers.push(marker);
  }

  if (showFundingMarkers && market) {
    for (const marker of buildFundingMarkers(candles, market)) markers.push(marker);
  }

  if (showLiquidationMarkers && market) {
    for (const marker of buildLiquidationMarkers(candles, market)) markers.push(marker);
  }

  return dedupeMarkers(markers);
}

function structureLabel(type: StructureEvent["type"]) {
  switch (type) {
    case "HIGHER_HIGH": return "HH";
    case "HIGHER_LOW": return "HL";
    case "LOWER_HIGH": return "LH";
    case "LOWER_LOW": return "LL";
    case "BREAK_OF_STRUCTURE": return "BOS";
    case "CHANGE_OF_CHARACTER": return "CHOCH";
    case "FAILED_BREAKOUT": return "FAIL";
    case "IMPULSE": return "IMP";
    case "CORRECTION": return "PB";
    case "CONSOLIDATION": return "RANGE";
    case "VOLATILITY_COMPRESSION": return "COMP";
    case "VOLATILITY_EXPANSION": return "EXP";
  }
}

function dedupeMarkers(markers: ChartAnnotationMarker[]) {
  const seen = new Set<string>();
  return markers.filter((marker) => {
    const key = `${marker.time}:${marker.position}:${marker.shape}:${marker.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildVolumeMarkers(candles: Candle[]) {
  const markers: ChartAnnotationMarker[] = [];
  for (let index = 20; index < candles.length; index += 1) {
    const candle = candles[index];
    const baseline = candles.slice(index - 20, index).reduce((sum, item) => sum + item.v, 0) / 20;
    const ratio = candle.v / (baseline || 1);
    if (ratio >= 1.8) {
      markers.push({
        time: candle.t,
        position: candle.c >= candle.o ? "belowBar" : "aboveBar",
        color: "#4fb3ff",
        shape: "circle",
        text: "VOL",
      });
    }
  }
  return markers.slice(-8);
}

function buildOpenInterestMarkers(candles: Candle[], market: Market) {
  if (!market.oi.length || !market.interval || !(market.interval in INTERVAL_MS)) return [];
  const markers: ChartAnnotationMarker[] = [];
  const step = INTERVAL_MS[market.interval as SupportedInterval];
  const ordered = market.oi
    .map((item) => ({ timestamp: Number(item.timestamp), openInterest: Number(item.openInterest) }))
    .filter((item) => Number.isFinite(item.timestamp) && Number.isFinite(item.openInterest))
    .sort((a, b) => a.timestamp - b.timestamp);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    const changePercent = previous.openInterest ? (current.openInterest / previous.openInterest - 1) * 100 : 0;
    if (Math.abs(changePercent) < 0.5) continue;
    markers.push({
      time: alignMarkerTime(candles, current.timestamp - Math.min(step, 1)),
      position: changePercent > 0 ? "aboveBar" : "belowBar",
      color: changePercent > 0 ? "#ffd166" : "#9aa3b2",
      shape: "square",
      text: changePercent > 0 ? "OI+" : "OI-",
    });
  }
  return markers.slice(-6);
}

function buildFundingMarkers(candles: Candle[], market: Market) {
  const ordered = market.funding
    .map((item) => ({ timestamp: Number(item.fundingRateTimestamp), rate: Number(item.fundingRate) }))
    .filter((item) => Number.isFinite(item.timestamp) && Number.isFinite(item.rate))
    .sort((a, b) => a.timestamp - b.timestamp);
  if (!ordered.length) return [];
  const markers: ChartAnnotationMarker[] = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const current = ordered[index];
    const previous = ordered[index - 1];
    const extreme = Math.abs(current.rate) >= 0.0003;
    const changed = previous ? Math.sign(previous.rate) !== Math.sign(current.rate) || Math.abs(current.rate - previous.rate) >= 0.0001 : true;
    if (!extreme && !changed) continue;
    markers.push({
      time: alignMarkerTime(candles, current.timestamp),
      position: current.rate >= 0 ? "aboveBar" : "belowBar",
      color: current.rate >= 0 ? "#ffb454" : "#7bdff2",
      shape: extreme ? "square" : "circle",
      text: current.rate >= 0 ? "F+" : "F-",
    });
  }
  return markers.slice(-6);
}

function buildLiquidationMarkers(candles: Candle[], market: Market) {
  const ordered = market.liquidations
    .map((item) => ({ timestamp: Number(item.time), price: Number(item.price), size: Number(item.size), side: item.side }))
    .filter((item) => Number.isFinite(item.timestamp) && Number.isFinite(item.price) && Number.isFinite(item.size))
    .sort((a, b) => a.timestamp - b.timestamp);
  if (!ordered.length) return [];
  const sizes = ordered.map((item) => item.size).filter((size) => size > 0);
  const average = sizes.reduce((sum, size) => sum + size, 0) / Math.max(1, sizes.length);
  const threshold = average > 0 ? average : 0;
  const markers: ChartAnnotationMarker[] = [];
  for (const event of ordered) {
    if (event.size < threshold) continue;
    const sellSide = event.side.toLowerCase().includes("sell");
    markers.push({
      time: alignMarkerTime(candles, event.timestamp),
      position: sellSide ? "belowBar" : "aboveBar",
      color: sellSide ? "#17d89b" : "#f05a78",
      shape: "circle",
      text: sellSide ? "LQ-S" : "LQ-L",
    });
  }
  return markers.slice(-8);
}

function buildHistoricalSetupMarkers(candles: Candle[]) {
  const markers: ChartAnnotationMarker[] = [];
  const start = Math.max(55, candles.length - 180);
  for (let index = start; index < candles.length; index += 1) {
    const candidate = detectCandidate(candles, index);
    if (!candidate) continue;
    if (candidate.setup.startsWith("BREAKOUT_RETEST")) {
      markers.push({
        time: candles[index].t,
        position: candidate.direction === "LONG" ? "belowBar" : "aboveBar",
        color: "#5ec8ff",
        shape: candidate.direction === "LONG" ? "arrowUp" : "arrowDown",
        text: "RETEST",
      });
    } else if (candidate.setup.startsWith("TREND_PULLBACK")) {
      markers.push({
        time: candles[index].t,
        position: candidate.direction === "LONG" ? "belowBar" : "aboveBar",
        color: "#7ccf8a",
        shape: "circle",
        text: "PULLBACK",
      });
    }
  }
  return markers.slice(-12);
}
