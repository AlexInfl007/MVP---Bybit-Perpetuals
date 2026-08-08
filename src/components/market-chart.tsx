"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  PriceScaleMode,
  createChart,
  createSeriesMarkers,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type Logical,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { Analysis, Candle, Market } from "@/lib/market";
import { compact, formatPrice } from "@/lib/market";
import { buildCandleDecisionSnapshot } from "@/lib/candle-decision";
import { alignMarkerTime, buildChartAnnotationMarkers } from "@/lib/chart-annotations";
import type { LiquidityLevel } from "@/lib/liquidity-analysis";
import { detectMarketStructure } from "@/lib/market-explanation";
import type { SignalRecord } from "@/components/terminal-views";
import { DATA_WINDOWS, INTERVAL_MS, type SupportedInterval } from "@/lib/strategy-config";
import type { HistoricalSignalOpportunity } from "@/lib/historical-signals";
import type { OrderFlowBar, OrderFlowMode } from "@/lib/order-flow-engine";
import type { TrackedWhalePosition, WhaleTrackerSettings, WhaleTrackerSnapshot } from "@/lib/whale-tracker-engine";
import { panChartLogicalRange, restoreChartLogicalRange, zoomChartLogicalRange } from "@/lib/chart-viewport";
import { heatmapIntensity, type LiquidityHeatmapFrame } from "@/lib/liquidity-heatmap";
import { analyzeElliottWaves, applyElliottLiveCandle, type ElliottAnalysis, type ElliottWavePoint } from "@/lib/elliott-wave";
import { DAILY_INTERVAL_MS, analyzeClosedDailyCandles, applyDailyLivePrice, type DailyCandleAnalysis, type DailyEntryStatus } from "@/lib/daily-candle-analysis";

type LayerKey = "signals" | "liquidity" | "heatmap" | "swings" | "openInterest" | "volume" | "funding" | "structure" | "higherTimeframes" | "orderFlow" | "whaleTracker" | "elliottWaves" | "dailyCandle";
const layerLabels: Record<LayerKey, string> = {
  signals: "Signals",
  liquidity: "Estimated liquidity",
  heatmap: "Live liquidity heatmap",
  swings: "Swing levels",
  openInterest: "Open interest",
  volume: "Volume",
  funding: "Funding",
  structure: "Market structure",
  higherTimeframes: "Higher TF levels",
  orderFlow: "ORDER FLOW PRESSURE",
  whaleTracker: "WHALE TRACKER",
  elliottWaves: "Волны Эллиотта",
  dailyCandle: "Закрытая свеча 1D",
};
const defaultLayers: Record<LayerKey, boolean> = {
  signals: true,
  liquidity: true,
  heatmap: false,
  swings: false,
  openInterest: false,
  volume: true,
  funding: false,
  structure: false,
  higherTimeframes: false,
  orderFlow: false,
  whaleTracker: false,
  elliottWaves: true,
  dailyCandle: true,
};
const chartPresets: Record<"clean" | "flow" | "research", Record<LayerKey, boolean>> = {
  clean: { ...defaultLayers },
  flow: { ...defaultLayers, liquidity: false, heatmap: true, orderFlow: true },
  research: { signals: true, liquidity: true, heatmap: true, swings: true, openInterest: true, volume: true, funding: true, structure: true, higherTimeframes: true, orderFlow: true, whaleTracker: true, elliottWaves: true, dailyCandle: true },
};
const CHART_LAYER_STORAGE = "axiom-flow:chart-layers:v4";
const elliottStageLabels: Record<ElliottAnalysis["marketStage"], string> = {
  AWAITING_VALID_COUNT: "ожидание валидного счёта",
  WAVE_1_DEVELOPING: "формируется возможная волна 1",
  WAVE_2_DEVELOPING: "формируется возможная волна 2",
  WAVE_3_DEVELOPING: "формируется волна 3",
  WAVE_4_DEVELOPING: "формируется волна 4",
  WAVE_5_DEVELOPING: "формируется волна 5",
  CORRECTION_A_DEVELOPING: "формируется коррекция A",
  CORRECTION_B_DEVELOPING: "формируется коррекция B",
  CORRECTION_C_DEVELOPING: "формируется коррекция C",
};
const dailyEntryLabels: Record<DailyEntryStatus, string> = {
  WAITING_TRIGGER: "ожидание пробоя",
  WAITING_RETEST: "ожидание ретеста",
  IN_ENTRY_ZONE: "цена в зоне входа — нужно подтверждение",
  TRIGGERED_AWAIT_CONFIRMATION: "уровень активирован — нужно закрытие подтверждающей свечи",
  MISSED_WAIT_REASSESS: "вход упущен — не догонять цену",
  INVALIDATED: "сценарий отменён",
};

type HistoryPayload = {
  candles: Candle[];
  nextEnd: number | null;
  exhausted: boolean;
};

type MarketChartProps = {
  symbol: string;
  interval: SupportedInterval;
  livePrice: number;
  fundingRate: number;
  analysis: Analysis | null;
  liveCandle: Candle | null;
  levels: LiquidityLevel[];
  market: Market;
  signals: SignalRecord[];
  historicalSignals: HistoricalSignalOpportunity[];
  orderFlowBars: OrderFlowBar[];
  liquidityHeatmap: LiquidityHeatmapFrame[];
  whaleTracker: WhaleTrackerSnapshot | null;
  whaleSettings: WhaleTrackerSettings;
};

const chartCandle = (item: Candle): CandlestickData<Time> => ({
  time: Math.floor(item.t / 1_000) as UTCTimestamp,
  open: item.o,
  high: item.h,
  low: item.l,
  close: item.c,
});

const volumeBar = (item: Candle): HistogramData<Time> => ({
  time: Math.floor(item.t / 1_000) as UTCTimestamp,
  value: item.v,
  color: item.c >= item.o ? "rgba(19,217,155,.35)" : "rgba(244,91,119,.35)",
});

export function MarketChart({ symbol, interval, livePrice, fundingRate, analysis, liveCandle, levels, market, signals, historicalSignals, orderFlowBars, liquidityHeatmap, whaleTracker, whaleSettings }: MarketChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const orderFlowSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const heatmapCanvasRef = useRef<HTMLCanvasElement>(null);
  const elliottCanvasRef = useRef<HTMLCanvasElement>(null);
  const dailyCandleCanvasRef = useRef<HTMLCanvasElement>(null);
  const heatmapFramesRef = useRef<LiquidityHeatmapFrame[]>([]);
  const heatmapVisibleRef = useRef(true);
  const elliottAnalysisRef = useRef<ElliottAnalysis | null>(null);
  const elliottVisibleRef = useRef(true);
  const dailyAnalysisRef = useRef<DailyCandleAnalysis | null>(null);
  const dailyVisibleRef = useRef(true);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const liveLineRef = useRef<IPriceLine | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const candlesRef = useRef<Candle[]>([]);
  const orderFlowBarsRef = useRef<OrderFlowBar[]>([]);
  const olderEndRef = useRef<number | null>(null);
  const exhaustedRef = useRef(false);
  const loadingRef = useRef(false);
  const chartKeyRef = useRef(`${symbol}:${interval}`);
  const viewportSaveTimerRef = useRef<number | null>(null);
  const restoredViewportRef = useRef("");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [dailyCandles, setDailyCandles] = useState<Candle[]>([]);
  const [dailyBenchmarks, setDailyBenchmarks] = useState<Record<string, Candle[]>>({});
  const [dailyAnalysisNow, setDailyAnalysisNow] = useState<number>(0);
  const [dailyHistoryError, setDailyHistoryError] = useState("");
  const [historyKey, setHistoryKey] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [orderFlowPersistence, setOrderFlowPersistence] = useState<"durable" | "live-only">("live-only");
  const [storedOrderFlow, setStoredOrderFlow] = useState<OrderFlowBar[]>([]);
  const [tooltip, setTooltip] = useState("");
  const [inspectedTimestamp, setInspectedTimestamp] = useState<number | null>(null);
  const [autoScale, setAutoScale] = useState(true);
  const [logScale, setLogScale] = useState(() => typeof window !== "undefined" && window.localStorage.getItem("axiom-flow:chart-log-scale:v1") === "true");
  const [magnetCrosshair, setMagnetCrosshair] = useState(() => typeof window === "undefined" || window.localStorage.getItem("axiom-flow:chart-magnet:v1") !== "false");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showLevelLabels, setShowLevelLabels] = useState(false);
  const [orderFlowMode, setOrderFlowMode] = useState<OrderFlowMode>(() => {
    if (typeof window === "undefined") return "balanced";
    const saved = window.localStorage.getItem("axiom-flow:aofp-mode:v1");
    return saved === "auto" || saved === "conservative" || saved === "aggressive" ? saved : "balanced";
  });
  const [orderFlowIndicators, setOrderFlowIndicators] = useState<{ cvd: boolean; absorption: boolean; liquidations: boolean }>(() => {
    const defaults = { cvd: true, absorption: true, liquidations: true };
    if (typeof window === "undefined") return defaults;
    try {
      const saved = window.localStorage.getItem("axiom-flow:aofp-indicators:v1");
      return saved ? { ...defaults, ...JSON.parse(saved) } : defaults;
    } catch { return defaults; }
  });
  const toggleOrderFlowIndicator = (key: "cvd" | "absorption" | "liquidations") => setOrderFlowIndicators((current) => {
    const next = { ...current, [key]: !current[key] };
    try { window.localStorage.setItem("axiom-flow:aofp-indicators:v1", JSON.stringify(next)); } catch { /* optional preference */ }
    return next;
  });
  const [countdown, setCountdown] = useState("");
  const [layers, setLayers] = useState<Record<LayerKey, boolean>>(() => {
    if (typeof window === "undefined") return defaultLayers;
    try {
      const saved = window.localStorage.getItem(CHART_LAYER_STORAGE);
      return saved ? { ...defaultLayers, ...JSON.parse(saved) } : defaultLayers;
    } catch {
      return defaultLayers;
    }
  });
  const loading = historyKey !== `${symbol}:${interval}`;
  useEffect(() => { chartKeyRef.current = `${symbol}:${interval}`; }, [interval, symbol]);
  useEffect(() => { orderFlowBarsRef.current = orderFlowBars; }, [orderFlowBars]);
  useEffect(() => {
    const update = () => setDailyAnalysisNow(Date.now());
    update();
    const timer = window.setInterval(update, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const symbols = [...new Set([symbol, "BTCUSDT", "ETHUSDT"])];
    Promise.allSettled(symbols.map(async (dailySymbol) => {
      const query = new URLSearchParams({ symbol: dailySymbol, interval: "D", purpose: "visible", count: "180" });
      const response = await fetch(`/api/history?${query}`, { signal: controller.signal });
      const payload = await response.json() as HistoryPayload & { error?: string };
      if (!response.ok) throw new Error(`${dailySymbol}: ${payload.error || "дневная история недоступна"}`);
      return [dailySymbol, payload.candles] as const;
    })).then((results) => {
      const entries = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
      const histories = Object.fromEntries(entries) as Record<string, Candle[]>;
      const selected = histories[symbol];
      if (!selected) throw new Error("Дневная история выбранной монеты недоступна");
      setDailyCandles(selected);
      setDailyBenchmarks(histories);
      setDailyHistoryError("");
    }).catch((error) => {
      if (!controller.signal.aborted) {
        setDailyCandles([]);
        setDailyBenchmarks({});
        setDailyHistoryError(error instanceof Error ? error.message : "Дневная история недоступна");
      }
    });
    return () => controller.abort();
  }, [symbol]);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/order-flow?symbol=${symbol}&interval=${interval}`, { signal: controller.signal }).then(async (response) => {
      const payload = await response.json() as { bars?: OrderFlowBar[]; persistence?: { durable?: boolean } };
      if (!response.ok) throw new Error("unavailable");
      setStoredOrderFlow(Array.isArray(payload.bars) ? payload.bars : []);
      setOrderFlowPersistence(payload.persistence?.durable ? "durable" : "live-only");
    }).catch(() => { if (!controller.signal.aborted) { setStoredOrderFlow([]); setOrderFlowPersistence("live-only"); } });
    return () => controller.abort();
  }, [interval, symbol]);
  useEffect(() => {
    const finalized = orderFlowBars.filter((bar) => bar.finalized).slice(-10);
    if (!finalized.length) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => fetch(`/api/order-flow?symbol=${symbol}&interval=${interval}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bars: finalized }), signal: controller.signal,
    }).then((response) => { if (response.ok) setOrderFlowPersistence("durable"); else setOrderFlowPersistence("live-only"); }).catch(() => setOrderFlowPersistence("live-only")), 1_000);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [interval, orderFlowBars, symbol]);
  const inspected = useMemo(() => {
    if (inspectedTimestamp === null) return null;
    const index = candles.findIndex((candle) => candle.t === inspectedTimestamp);
    return buildCandleDecisionSnapshot(candles, index, interval, market);
  }, [candles, inspectedTimestamp, interval, market]);
  const structureEvents = useMemo(() => detectMarketStructure(candles).slice(-18), [candles]);
  const historicalElliottAnalysis = useMemo(() => analyzeElliottWaves(candles), [candles]);
  const elliottAnalysis = useMemo(() => applyElliottLiveCandle(historicalElliottAnalysis, liveCandle), [historicalElliottAnalysis, liveCandle]);
  const hasActiveElliottProjection = Boolean(layers.elliottWaves && elliottAnalysis.projection && elliottAnalysis.scenarioState !== "INVALIDATED");
  const historicalDailyAnalysis = useMemo(
    () => analyzeClosedDailyCandles(
      interval === "D" ? candles : dailyCandles,
      Number.NaN,
      dailyAnalysisNow,
      ["BTCUSDT", "ETHUSDT"].flatMap((benchmarkSymbol) => {
        const benchmarkCandles = dailyBenchmarks[benchmarkSymbol];
        return benchmarkSymbol !== symbol && benchmarkCandles?.length ? [{ symbol: benchmarkSymbol, candles: benchmarkCandles }] : [];
      }),
    ),
    [candles, dailyAnalysisNow, dailyBenchmarks, dailyCandles, interval, symbol],
  );
  const dailyAnalysis = useMemo(() => applyDailyLivePrice(historicalDailyAnalysis, livePrice), [historicalDailyAnalysis, livePrice]);
  const dailyEntry = dailyAnalysis.plan?.entry ?? null;
  const dailyStop = dailyAnalysis.plan?.stop ?? null;
  const dailyTarget = dailyAnalysis.plan?.target ?? null;
  const dailyDirection = dailyAnalysis.plan?.direction ?? null;
  const dailyPlanStatus = dailyAnalysis.plan?.status ?? null;
  const whalePosition = useMemo<TrackedWhalePosition | null>(() => {
    const positions = [whaleTracker?.long, whaleTracker?.short].filter((item): item is TrackedWhalePosition => Boolean(item));
    return positions.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
  }, [whaleTracker]);
  const inspectedSignals = useMemo(() => {
    if (inspectedTimestamp === null) return [];
    return signals.filter((signal) =>
      signal.symbol === symbol &&
      signal.interval === interval &&
      signal.candleTime <= inspectedTimestamp &&
      (!signal.resolvedAt || signal.resolvedAt >= inspectedTimestamp),
    ).slice(-4);
  }, [inspectedTimestamp, interval, signals, symbol]);

  const fetchPage = useCallback(async (end?: number, signal?: AbortSignal) => {
    const query = new URLSearchParams({ symbol, interval, count: String(end ? DATA_WINDOWS.visiblePage : DATA_WINDOWS.visibleInitial) });
    if (end) query.set("end", String(end));
    const response = await fetch(`/api/history?${query}`, { signal });
    const payload = await response.json() as HistoryPayload & { error?: string };
    if (!response.ok) throw new Error(payload.error || "History unavailable");
    return payload;
  }, [symbol, interval]);

  const loadOlder = useCallback(async () => {
    if (loadingRef.current || exhaustedRef.current || !olderEndRef.current) return;
    loadingRef.current = true;
    setLoadingOlder(true);
    try {
      const payload = await fetchPage(olderEndRef.current);
      const current = candlesRef.current;
      const oldest = current[0]?.t;
      const older = payload.candles.filter((item) => oldest === undefined || item.t < oldest);
      if (!older.length) exhaustedRef.current = true;
      const merged = [...older, ...current].slice(-DATA_WINDOWS.visibleClientMax);
      const range = chartRef.current?.timeScale().getVisibleLogicalRange();
      candlesRef.current = merged;
      setCandles(merged);
      olderEndRef.current = payload.nextEnd;
      exhaustedRef.current = payload.exhausted;
      if (range && older.length)
        requestAnimationFrame(() => chartRef.current?.timeScale().setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length }));
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "History unavailable");
    } finally {
      loadingRef.current = false;
      setLoadingOlder(false);
    }
  }, [fetchPage]);
  const loadOlderEvent = useEffectEvent(loadOlder);
  const drawHeatmap = useCallback(() => {
    const canvas = heatmapCanvasRef.current;
    const series = candleSeriesRef.current;
    if (!canvas || !series) return;
    const bounds = canvas.getBoundingClientRect();
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.floor(bounds.width)), height = Math.max(1, Math.floor(bounds.height));
    if (canvas.width !== Math.floor(width * ratio) || canvas.height !== Math.floor(height * ratio)) {
      canvas.width = Math.floor(width * ratio); canvas.height = Math.floor(height * ratio);
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const frames = heatmapFramesRef.current;
    if (!heatmapVisibleRef.current || !frames.length) return;
    const quantities = frames.flatMap((frame) => frame.levels.map((level) => level.quantity)).sort((a, b) => a - b);
    const reference = quantities[Math.min(quantities.length - 1, Math.floor(quantities.length * .95))] ?? 1;
    const startX = width * .55, endX = Math.max(startX + 1, width - 70);
    const cellWidth = Math.max(1, (endX - startX) / frames.length + .35);
    for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
      const x = startX + frameIndex / Math.max(1, frames.length - 1) * (endX - startX);
      for (const level of frames[frameIndex].levels) {
        const intensity = heatmapIntensity(level.quantity, reference);
        if (intensity < .18) continue;
        const y = series.priceToCoordinate(level.price);
        if (y === null || y < 0 || y > height) continue;
        const alpha = .04 + intensity * .42;
        context.fillStyle = level.side === "bid" ? `rgba(23,216,155,${alpha})` : `rgba(240,90,120,${alpha})`;
        context.fillRect(x, y - 2, cellWidth, 4);
      }
    }
  }, []);

  const drawDailyCandle = useCallback(() => {
    const canvas = dailyCandleCanvasRef.current;
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const daily = dailyAnalysisRef.current;
    if (!canvas || !chart || !series) return;
    const bounds = canvas.getBoundingClientRect();
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.floor(bounds.width));
    const height = Math.max(1, Math.floor(bounds.height));
    if (canvas.width !== Math.floor(width * ratio) || canvas.height !== Math.floor(height * ratio)) {
      canvas.width = Math.floor(width * ratio);
      canvas.height = Math.floor(height * ratio);
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const candle = daily?.closedCandle;
    if (!dailyVisibleRef.current || !candle) return;

    const dayEnd = candle.t + DAILY_INTERVAL_MS;
    const firstIndex = candlesRef.current.findIndex((item) => item.t >= candle.t && item.t < dayEnd);
    let lastIndex = -1;
    for (let index = candlesRef.current.length - 1; index >= 0; index -= 1) {
      const item = candlesRef.current[index];
      if (item.t >= candle.t && item.t < dayEnd) { lastIndex = index; break; }
    }
    if (firstIndex < 0 || lastIndex < 0) return;
    const firstX = chart.timeScale().logicalToCoordinate(firstIndex as Logical);
    const lastX = chart.timeScale().logicalToCoordinate(lastIndex as Logical);
    const highY = series.priceToCoordinate(candle.h);
    const lowY = series.priceToCoordinate(candle.l);
    const openY = series.priceToCoordinate(candle.o);
    const closeY = series.priceToCoordinate(candle.c);
    if (firstX === null || lastX === null || highY === null || lowY === null || openY === null || closeY === null) return;

    const bullish = candle.c >= candle.o;
    const barWidth = Math.max(7, chart.timeScale().options().barSpacing);
    const left = Number(firstX) - barWidth * .48;
    const right = Number(lastX) + barWidth * .48;
    const rangeTop = Math.min(Number(highY), Number(lowY));
    const rangeHeight = Math.max(2, Math.abs(Number(lowY) - Number(highY)));
    const color = bullish ? "53,214,163" : "255,120,146";
    context.save();
    context.fillStyle = `rgba(${color},.055)`;
    context.strokeStyle = `rgba(${color},.42)`;
    context.setLineDash([4, 4]);
    context.fillRect(left, rangeTop, Math.max(12, right - left), rangeHeight);
    context.strokeRect(left, rangeTop, Math.max(12, right - left), rangeHeight);
    context.setLineDash([]);
    const center = (left + right) / 2;
    context.lineWidth = 2;
    context.strokeStyle = `rgba(${color},.82)`;
    context.beginPath();
    context.moveTo(center, Number(highY));
    context.lineTo(center, Number(lowY));
    context.stroke();
    const bodyTop = Math.min(Number(openY), Number(closeY));
    const bodyHeight = Math.max(3, Math.abs(Number(closeY) - Number(openY)));
    context.fillStyle = `rgba(${color},.72)`;
    context.fillRect(center - Math.min(14, Math.max(5, (right - left) * .08)), bodyTop, Math.min(28, Math.max(10, (right - left) * .16)), bodyHeight);
    if (right >= 0 && left <= width) {
      const label = `1D CLOSED · ${daily.pattern.replaceAll("_", " ")}`;
      context.font = "bold 9px Consolas, monospace";
      const labelWidth = context.measureText(label).width;
      const labelX = Math.max(4, Math.min(width - labelWidth - 10, left + 5));
      const labelY = Math.max(15, Math.min(height - 5, rangeTop + 14));
      context.fillStyle = "rgba(8,10,16,.88)";
      context.fillRect(labelX - 4, labelY - 11, labelWidth + 8, 15);
      context.fillStyle = bullish ? "#62e4ba" : "#ff91a7";
      context.fillText(label, labelX, labelY);
    }
    context.restore();
  }, []);

  const drawElliott = useCallback(() => {
    const canvas = elliottCanvasRef.current;
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const waveAnalysis = elliottAnalysisRef.current;
    if (!canvas || !chart || !series) return;
    const bounds = canvas.getBoundingClientRect();
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.floor(bounds.width));
    const height = Math.max(1, Math.floor(bounds.height));
    if (canvas.width !== Math.floor(width * ratio) || canvas.height !== Math.floor(height * ratio)) {
      canvas.width = Math.floor(width * ratio);
      canvas.height = Math.floor(height * ratio);
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    if (!elliottVisibleRef.current || !waveAnalysis) return;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.font = "bold 10px Consolas, monospace";
    const coordinate = (point: Pick<ElliottWavePoint, "time" | "price">) => {
      const x = chart.timeScale().timeToCoordinate(Math.floor(point.time / 1_000) as UTCTimestamp);
      const y = series.priceToCoordinate(point.price);
      return x === null || y === null ? null : { x, y };
    };
    const label = (text: string, x: number, y: number, high: boolean, projected = false) => {
      if (x < -30 || x > width + 30 || y < -30 || y > height + 30) return;
      const labelY = high ? y - 15 : y + 16;
      const textWidth = context.measureText(text).width;
      context.fillStyle = projected ? "rgba(31,27,18,.94)" : "rgba(10,13,20,.94)";
      context.fillRect(x - textWidth / 2 - 4, labelY - 9, textWidth + 8, 15);
      context.strokeStyle = projected ? "rgba(244,201,93,.75)" : "rgba(169,149,255,.65)";
      context.strokeRect(x - textWidth / 2 - 4, labelY - 9, textWidth + 8, 15);
      context.fillStyle = projected ? "#f4c95d" : "#e1d9ff";
      context.fillText(text, x - textWidth / 2, labelY + 2);
    };
    const drawPath = (points: ElliottWavePoint[], color: string, alpha: number, prefix = "") => {
      const plotted: Array<{ point: ElliottWavePoint; xy: { x: number; y: number } }> = [];
      for (const point of points) {
        const xy = coordinate(point);
        if (xy) plotted.push({ point, xy: { x: Number(xy.x), y: Number(xy.y) } });
      }
      if (plotted.length < 2) return;
      context.save();
      context.globalAlpha = alpha;
      context.strokeStyle = color;
      context.lineWidth = 2;
      context.setLineDash([]);
      context.beginPath();
      plotted.forEach(({ xy }, index) => index ? context.lineTo(xy.x, xy.y) : context.moveTo(xy.x, xy.y));
      context.stroke();
      for (const { point, xy } of plotted) {
        context.fillStyle = color;
        context.beginPath();
        context.arc(xy.x, xy.y, 3, 0, Math.PI * 2);
        context.fill();
        label(`${prefix}${point.label}`, xy.x, xy.y, point.type === "HIGH");
      }
      context.restore();
    };
    waveAnalysis.patterns.forEach((pattern, index) => drawPath(pattern.points, pattern.direction === "BULLISH" ? "#35d6a3" : "#ff7892", .48 + index / Math.max(1, waveAnalysis.patterns.length) * .42));
    if (waveAnalysis.developing) drawPath(waveAnalysis.developing.points, "#b59cff", .95, "~");
    const projection = waveAnalysis.projection;
    if (!projection || waveAnalysis.scenarioState === "INVALIDATED") return;
    if (projection.confirmedPoints.length) {
      const fifth = waveAnalysis.patterns.at(-1)?.points[5];
      if (fifth) drawPath([fifth, ...projection.confirmedPoints], "#8fd7ff", .9);
    }
    const anchorX = chart.timeScale().timeToCoordinate(Math.floor(projection.anchorTime / 1_000) as UTCTimestamp);
    const anchorY = series.priceToCoordinate(projection.anchorPrice);
    if (anchorX === null || anchorY === null) return;
    const plottedProjection: Array<{ point: typeof projection.points[number]; x: number; y: number; yLow: number; yHigh: number }> = [];
    for (const point of projection.points) {
      const x = chart.timeScale().logicalToCoordinate(Math.max(0, candlesRef.current.length - 1 + point.barsAhead) as Logical);
      const y = series.priceToCoordinate(point.price);
      const yLow = series.priceToCoordinate(point.priceLow);
      const yHigh = series.priceToCoordinate(point.priceHigh);
      if (x !== null && y !== null && yLow !== null && yHigh !== null) plottedProjection.push({ point, x: Number(x), y: Number(y), yLow: Number(yLow), yHigh: Number(yHigh) });
    }
    if (!plottedProjection.length) return;
    context.save();
    context.strokeStyle = "#f4c95d";
    context.fillStyle = "rgba(244,201,93,.07)";
    context.lineWidth = 2;
    context.setLineDash([6, 5]);
    context.beginPath();
    context.moveTo(anchorX, anchorY);
    for (const item of plottedProjection) context.lineTo(item.x, item.y);
    context.stroke();
    context.setLineDash([]);
    for (const item of plottedProjection) {
      const zoneTop = Math.min(item.yLow, item.yHigh);
      const zoneHeight = Math.max(4, Math.abs(item.yHigh - item.yLow));
      context.fillStyle = "rgba(244,201,93,.13)";
      context.fillRect(item.x - 8, zoneTop, 16, zoneHeight);
      context.strokeStyle = "rgba(244,201,93,.65)";
      context.strokeRect(item.x - 8, zoneTop, 16, zoneHeight);
      context.fillStyle = "#f4c95d";
      context.beginPath();
      context.arc(item.x, item.y, 4, 0, Math.PI * 2);
      context.fill();
      label(item.point.label, item.x, item.y, item.point.price >= projection.anchorPrice, true);
    }
    context.restore();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadingRef.current = true;
    exhaustedRef.current = false;
    fetchPage(undefined, controller.signal).then((payload) => {
      if (controller.signal.aborted) return;
      candlesRef.current = payload.candles;
      setCandles(payload.candles);
      olderEndRef.current = payload.nextEnd;
      exhaustedRef.current = payload.exhausted;
      setHistoryKey(`${symbol}:${interval}`);
      setHistoryError("");
    }).catch((error) => {
      if (!controller.signal.aborted) setHistoryError(error instanceof Error ? error.message : "History unavailable");
    }).finally(() => {
      if (!controller.signal.aborted) loadingRef.current = false;
    });
    return () => controller.abort();
  }, [fetchPage, symbol, interval]);

  useEffect(() => {
    if (!containerRef.current) return;
    const chart = createChart(containerRef.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#080a10" }, textColor: "#697386", attributionLogo: true },
      grid: { vertLines: { color: "#151a24" }, horzLines: { color: "#151a24" } },
      crosshair: { mode: CrosshairMode.Magnet, vertLine: { color: "#626b80", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#30384a" }, horzLine: { color: "#626b80", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#30384a" } },
      rightPriceScale: { borderColor: "#202635", autoScale: true },
      timeScale: { borderColor: "#202635", timeVisible: true, secondsVisible: false, rightOffset: 8, rightOffsetPixels: 64, barSpacing: 7, minBarSpacing: 2, fixLeftEdge: false, lockVisibleTimeRangeOnResize: true },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      kineticScroll: { mouse: true, touch: true },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#13d99b",
      downColor: "#f45b77",
      borderVisible: false,
      wickUpColor: "#13d99b",
      wickDownColor: "#f45b77",
      priceLineVisible: true,
    });
    const volume = chart.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "volume" });
    chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.78, bottom: 0 } });
    const orderFlow = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "custom", formatter: (value: number) => `${value.toFixed(0)}` },
      priceScaleId: "right",
      base: 0,
      priceLineVisible: false,
      lastValueVisible: true,
    }, 1);
    orderFlow.createPriceLine({
      price: 0,
      color: "rgba(135,108,255,.55)",
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      axisLabelVisible: true,
      title: "AOFP",
    });
    chart.panes()[1]?.setHeight(120);
    chartRef.current = chart;
    candleSeriesRef.current = series;
    volumeSeriesRef.current = volume;
    orderFlowSeriesRef.current = orderFlow;
    markersRef.current = createSeriesMarkers(series, []);
    const visibleHandler = (range: { from: number; to: number } | null) => {
      window.requestAnimationFrame(drawElliott);
      window.requestAnimationFrame(drawHeatmap);
      window.requestAnimationFrame(drawDailyCandle);
      if (range && range.from < 60) loadOlderEvent();
      if (range && viewportSaveTimerRef.current === null) viewportSaveTimerRef.current = window.setTimeout(() => {
        viewportSaveTimerRef.current = null;
        try { window.localStorage.setItem(`axiom-flow:chart-viewport:${chartKeyRef.current}`, JSON.stringify(range)); } catch { /* optional preference */ }
      }, 250);
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(visibleHandler);
    const crosshairHandler = (param: MouseEventParams<Time>) => {
      const bar = param.seriesData.get(series) as CandlestickData<Time> | undefined;
      const vol = param.seriesData.get(volume) as HistogramData<Time> | undefined;
      const timestamp = param.time ? Number(param.time) * 1_000 : null;
      const flow = timestamp === null ? null : orderFlowBarsRef.current.find((item) => item.start === timestamp);
      setTooltip(bar && "open" in bar ? `O ${formatPrice(bar.open)}  H ${formatPrice(bar.high)}  L ${formatPrice(bar.low)}  C ${formatPrice(bar.close)}  V ${compact(vol?.value || 0)}${flow ? `  · AOFP ${flow.score ?? "INSUFFICIENT"}  · CONF ${flow.confidence}%  · Δ ${(flow.normalizedDelta * 100).toFixed(1)}%  · CVD ${compact(flow.cvd)}` : ""}` : "");
    };
    chart.subscribeCrosshairMove(crosshairHandler);
    const clickHandler = (param: MouseEventParams<Time>) => {
      if (!param.time) return;
      const timestamp = Number(param.time) * 1_000;
      setInspectedTimestamp(candlesRef.current.some((candle) => candle.t === timestamp) ? timestamp : null);
    };
    chart.subscribeClick(clickHandler);
    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(visibleHandler);
      chart.unsubscribeCrosshairMove(crosshairHandler);
      chart.unsubscribeClick(clickHandler);
      if (viewportSaveTimerRef.current !== null) window.clearTimeout(viewportSaveTimerRef.current);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      orderFlowSeriesRef.current = null;
      markersRef.current = null;
      liveLineRef.current = null;
    };
  }, [drawDailyCandle, drawElliott, drawHeatmap]);

  useEffect(() => {
    const canvas = heatmapCanvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(drawHeatmap);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [drawHeatmap]);

  useEffect(() => {
    const canvas = elliottCanvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(drawElliott);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [drawElliott]);

  useEffect(() => {
    const canvas = dailyCandleCanvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(drawDailyCandle);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [drawDailyCandle]);

  useEffect(() => {
    heatmapFramesRef.current = liquidityHeatmap;
    heatmapVisibleRef.current = layers.heatmap;
    const frame = window.requestAnimationFrame(drawHeatmap);
    return () => window.cancelAnimationFrame(frame);
  }, [drawHeatmap, layers.heatmap, liquidityHeatmap]);

  useEffect(() => {
    elliottAnalysisRef.current = elliottAnalysis;
    elliottVisibleRef.current = layers.elliottWaves;
    const frame = window.requestAnimationFrame(drawElliott);
    return () => window.cancelAnimationFrame(frame);
  }, [drawElliott, elliottAnalysis, layers.elliottWaves]);

  useEffect(() => {
    chartRef.current?.timeScale().applyOptions({ rightOffsetPixels: hasActiveElliottProjection ? 168 : 64 });
  }, [hasActiveElliottProjection]);

  useEffect(() => {
    dailyAnalysisRef.current = dailyAnalysis;
    dailyVisibleRef.current = layers.dailyCandle;
    const frame = window.requestAnimationFrame(drawDailyCandle);
    return () => window.cancelAnimationFrame(frame);
  }, [dailyAnalysis, drawDailyCandle, layers.dailyCandle]);

  useEffect(() => {
    chartRef.current?.applyOptions({ crosshair: { mode: magnetCrosshair ? CrosshairMode.Magnet : CrosshairMode.Normal } });
    try { window.localStorage.setItem("axiom-flow:chart-magnet:v1", String(magnetCrosshair)); } catch { /* optional preference */ }
  }, [magnetCrosshair]);

  useEffect(() => {
    chartRef.current?.priceScale("right").applyOptions({ mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal, autoScale: true });
    try { window.localStorage.setItem("axiom-flow:chart-log-scale:v1", String(logScale)); } catch { /* optional preference */ }
  }, [logScale]);

  useEffect(() => {
    const update = () => setIsFullscreen(document.fullscreenElement === shellRef.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  useEffect(() => {
    const series = candleSeriesRef.current;
    const volume = volumeSeriesRef.current;
    if (!series || !volume || !candles.length) return;
    series.setData(candles.map(chartCandle));
    volume.setData(candles.map(volumeBar));
    window.requestAnimationFrame(drawDailyCandle);
    const key = `${symbol}:${interval}`;
    if (restoredViewportRef.current !== key) {
      restoredViewportRef.current = key;
      let saved: { from?: number; to?: number } | null = null;
      try { saved = JSON.parse(window.localStorage.getItem(`axiom-flow:chart-viewport:${key}`) || "null") as { from?: number; to?: number } | null; } catch { saved = null; }
      chartRef.current?.timeScale().setVisibleLogicalRange(restoreChartLogicalRange(saved, candles.length));
    }
  }, [candles, drawDailyCandle, interval, symbol]);

  useEffect(() => {
    volumeSeriesRef.current?.applyOptions({ visible: layers.volume });
  }, [layers.volume]);

  useEffect(() => {
    const series = orderFlowSeriesRef.current;
    if (!series) return;
    series.applyOptions({ visible: layers.orderFlow });
    const combined = new Map(storedOrderFlow.map((bar) => [bar.start, bar]));
    for (const bar of orderFlowBars) combined.set(bar.start, bar);
    series.setData([...combined.values()].sort((a, b) => a.start - b.start).map((bar) => ({
      time: Math.floor(bar.start / 1_000) as UTCTimestamp,
      value: bar.score ?? 0,
      color: bar.score === null || bar.confidence < 45 ? "rgba(105,115,134,.72)" : bar.score >= 0 ? "rgba(19,217,155,.82)" : "rgba(244,91,119,.82)",
    })));
  }, [layers.orderFlow, orderFlowBars, storedOrderFlow]);

  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;
    for (const line of priceLinesRef.current) series.removePriceLine(line);
    priceLinesRef.current = [];
    const visibleLevels = levels.filter((level) =>
      level.status !== "invalidated" &&
      level.status !== "consumed" &&
      layers.liquidity &&
      (layers.higherTimeframes || level.sourceTimeframe === interval) &&
      (layers.swings || !level.kind.startsWith("swing")),
    ).slice(0, showLevelLabels ? 8 : 5);
    priceLinesRef.current.push(...visibleLevels.map((level) => series.createPriceLine({
      price: level.price,
      color: level.status === "active" ? "#876cff" : "#796a9e",
      lineWidth: level.relevance > 70 ? 2 : 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: showLevelLabels ? `LQ ${level.sourceTimeframe}m · ${level.strength}` : "",
    })));
    if (layers.signals && analysis?.candidate) {
      const signalLines = [
        [analysis.candidate.entry, "ENTRY", "#876cff"],
        [analysis.candidate.stop, "STOP", "#f05a78"],
        [analysis.candidate.target, "TARGET", "#17d89b"],
      ] as const;
      priceLinesRef.current.push(...signalLines.map(([price, title, color]) => (
        series.createPriceLine({ price, title, color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true })
      )));
    }
    if (layers.dailyCandle && dailyEntry !== null && dailyStop !== null && dailyTarget !== null && dailyDirection && dailyPlanStatus && !["INVALIDATED", "MISSED_WAIT_REASSESS"].includes(dailyPlanStatus)) {
      const dailyLines = [
        [dailyEntry, `1D ${dailyDirection} ENTRY`, "#f4c95d", LineStyle.Solid],
        [dailyStop, "1D STOP", "#f05a78", LineStyle.Dashed],
        [dailyTarget, "1D TARGET", "#17d89b", LineStyle.Dashed],
      ] as const;
      priceLinesRef.current.push(...dailyLines.map(([price, title, color, lineStyle]) => series.createPriceLine({
        price, title, color, lineWidth: title.includes("ENTRY") ? 2 : 1, lineStyle, axisLabelVisible: true,
      })));
    }
    if (layers.whaleTracker && whaleSettings.enabled && whalePosition) {
      if (whaleSettings.showWhaleVwap) priceLinesRef.current.push(series.createPriceLine({ price: whalePosition.whaleVwap, title: showLevelLabels ? "WHALE VWAP" : "", color: "#f4c95d", lineWidth: 2, lineStyle: LineStyle.Solid, axisLabelVisible: true }));
      if (whaleSettings.showEntryZone) priceLinesRef.current.push(
        series.createPriceLine({ price: whalePosition.entryLow, title: showLevelLabels ? "AWT LOW" : "", color: "#b28aff", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true }),
        series.createPriceLine({ price: whalePosition.entryHigh, title: showLevelLabels ? "AWT HIGH" : "", color: "#b28aff", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true }),
      );
      if (whaleSettings.showDefense) priceLinesRef.current.push(...whalePosition.defenseLevels.slice(-2).map((price) => series.createPriceLine({ price, title: showLevelLabels ? "AWT DEF" : "", color: "#56d7c2", lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true })));
      if (whaleSettings.showInvalidation && whalePosition.invalidationLevel) priceLinesRef.current.push(series.createPriceLine({ price: whalePosition.invalidationLevel, title: showLevelLabels ? "AWT INV" : "", color: "#f05a78", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true }));
    }
    const markers = buildChartAnnotationMarkers({
      candles,
      candidate: layers.signals ? analysis?.candidate ?? null : null,
      levels: layers.liquidity ? levels : [],
      structureEvents: layers.structure ? structureEvents : [],
      signals: layers.signals ? signals.filter((signal) => signal.symbol === symbol && signal.interval === interval) : [],
      historicalSignals: layers.signals ? historicalSignals : [],
      market,
      showVolumeMarkers: layers.volume,
      showOpenInterestMarkers: layers.openInterest,
      showFundingMarkers: layers.funding,
      showLiquidationMarkers: layers.liquidity,
    }).map((marker) => ({ ...marker, time: Math.floor(marker.time / 1_000) as UTCTimestamp }));
    if (layers.whaleTracker && whaleSettings.enabled && whaleTracker) {
      for (const event of whaleTracker.events.slice(-40)) {
        const visible = event.state === "ENTRY_DETECTED" ? whaleSettings.showEntries
          : event.state === "ADDING" ? whaleSettings.showAdding
            : event.state === "DEFENDING" ? whaleSettings.showDefense
              : event.state === "PARTIAL_EXIT" ? whaleSettings.showPartialExits
                : ["EXIT_DETECTED", "FAILED", "POSSIBLE_FORCED_EXIT", "LOST_TRACK"].includes(event.state) ? whaleSettings.showExits : false;
        if (!visible) continue;
        const bullish = event.direction === "LONG", exit = ["PARTIAL_EXIT", "EXIT_DETECTED", "FAILED", "POSSIBLE_FORCED_EXIT", "LOST_TRACK"].includes(event.state);
        markers.push({ time: Math.floor(alignMarkerTime(candles, event.timestamp) / 1_000) as UTCTimestamp, position: (exit ? bullish ? "aboveBar" : "belowBar" : bullish ? "belowBar" : "aboveBar") as "aboveBar" | "belowBar", color: event.state === "FAILED" || event.state === "POSSIBLE_FORCED_EXIT" ? "#f05a78" : event.state === "DEFENDING" ? "#56d7c2" : event.state === "ADDING" ? "#f4c95d" : bullish ? "#17d89b" : "#f05a78", shape: exit ? "square" : bullish ? "arrowUp" : "arrowDown", text: event.state === "ENTRY_DETECTED" ? `${event.direction} ENTRY` : event.state.replace("POSSIBLE_", "").replace("_DETECTED", "").replaceAll("_", " ") });
      }
      markers.sort((a, b) => Number(a.time) - Number(b.time));
    }
    markersRef.current?.setMarkers(showLevelLabels ? markers : markers.map((marker) => ({ ...marker, text: "" })));
  }, [analysis, candles, dailyDirection, dailyEntry, dailyPlanStatus, dailyStop, dailyTarget, historicalSignals, interval, layers, levels, market, showLevelLabels, signals, structureEvents, symbol, whalePosition, whaleSettings, whaleTracker]);

  useEffect(() => {
    if (!liveCandle || !candleSeriesRef.current || !volumeSeriesRef.current) return;
    candleSeriesRef.current.update(chartCandle(liveCandle));
    volumeSeriesRef.current.update(volumeBar(liveCandle));
    window.requestAnimationFrame(drawDailyCandle);
  }, [drawDailyCandle, liveCandle]);

  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series || !Number.isFinite(livePrice) || livePrice <= 0) return;
    if (!liveLineRef.current) {
      liveLineRef.current = series.createPriceLine({
        price: livePrice,
        color: "#17d89b",
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: "LIVE",
      });
    } else {
      liveLineRef.current.applyOptions({ price: livePrice });
    }
  }, [livePrice]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const remaining = INTERVAL_MS[interval] - (Date.now() % INTERVAL_MS[interval]);
      const minutes = Math.floor(remaining / 60_000);
      const seconds = Math.floor((remaining % 60_000) / 1_000);
      setCountdown(`${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`);
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [interval]);

  const toggleLayer = (key: LayerKey) => setLayers((current) => {
    const next = { ...current, [key]: !current[key] };
    try {
      window.localStorage.setItem(CHART_LAYER_STORAGE, JSON.stringify(next));
    } catch {
      // ignore localStorage failures
    }
    return next;
  });

  const activePreset = (Object.keys(chartPresets) as Array<keyof typeof chartPresets>).find((preset) =>
    (Object.keys(chartPresets[preset]) as LayerKey[]).every((key) => chartPresets[preset][key] === layers[key]),
  ) ?? "custom";

  const applyPreset = (preset: "clean" | "flow" | "research") => {
    const next = chartPresets[preset];
    setLayers(next);
    setShowLevelLabels(preset === "research");
    try { window.localStorage.setItem(CHART_LAYER_STORAGE, JSON.stringify(next)); } catch { /* optional preference */ }
  };

  const showBars = (count: number) => {
    const total = candlesRef.current.length;
    chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, total - count), to: total + 5 });
  };

  const toggleAutoScale = () => setAutoScale((current) => {
    chartRef.current?.priceScale("right").applyOptions({ autoScale: !current });
    return !current;
  });

  const toggleLogScale = () => {
    setLogScale((current) => !current);
    setAutoScale(true);
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) shellRef.current?.requestFullscreen();
    else document.exitFullscreen();
  };

  const zoom = (factor: number) => {
    const scale = chartRef.current?.timeScale();
    if (!scale) return;
    const range = scale.getVisibleLogicalRange();
    if (range) scale.setVisibleLogicalRange(zoomChartLogicalRange(range, factor));
  };

  const pan = (direction: -1 | 1) => {
    const scale = chartRef.current?.timeScale();
    const range = scale?.getVisibleLogicalRange();
    if (scale && range) scale.setVisibleLogicalRange(panChartLogicalRange(range, direction));
  };

  const resetChart = () => {
    chartRef.current?.timeScale().resetTimeScale();
    chartRef.current?.timeScale().fitContent();
    chartRef.current?.priceScale("right").applyOptions({ autoScale: true });
    setAutoScale(true);
  };

  const saveScreenshot = () => {
    const canvas = chartRef.current?.takeScreenshot(true, true);
    canvas?.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob), anchor = document.createElement("a");
      anchor.href = url; anchor.download = `${symbol}-${interval}m-${new Date().toISOString().replaceAll(":", "-")}.png`; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    }, "image/png");
  };

  const handleKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLButtonElement) return;
    const key = event.key.toLowerCase();
    if (key === "+" || key === "=") zoom(1.25);
    else if (key === "-") zoom(.8);
    else if (key === "arrowleft") pan(-1);
    else if (key === "arrowright") pan(1);
    else if (key === "0") resetChart();
    else if (key === "end") chartRef.current?.timeScale().scrollToRealTime();
    else if (key === "l") toggleLogScale();
    else if (key === "m") setMagnetCrosshair((current) => !current);
    else if (key === "f") toggleFullscreen();
    else if (key === "s") saveScreenshot();
    else return;
    event.preventDefault();
  };

  const latestElliottPattern = elliottAnalysis.patterns.at(-1) ?? null;
  const elliottDirection = elliottAnalysis.developing?.direction ?? latestElliottPattern?.direction ?? null;
  const elliottConfidence = elliottAnalysis.developing?.confidence ?? latestElliottPattern?.confidence ?? 0;
  const projectionLabels = elliottAnalysis.scenarioState === "INVALIDATED"
    ? "сценарий отменён текущей ценой — требуется новый подтверждённый счёт"
    : elliottAnalysis.projection?.points.map((point) => `${point.label} ${formatPrice(point.priceLow)}–${formatPrice(point.priceHigh)}`).join(" · ") ?? "проекция недоступна";
  const dailyPlanLabel = dailyAnalysis.plan
    ? `Вход ${formatPrice(dailyAnalysis.plan.entry)} · стоп ${formatPrice(dailyAnalysis.plan.stop)} · цель ${formatPrice(dailyAnalysis.plan.target)}`
    : dailyAnalysis.warnings.at(-1) ?? "Условная точка входа не сформирована";
  const dailyStateLabel = dailyAnalysis.plan ? dailyEntryLabels[dailyAnalysis.plan.status] : dailyAnalysis.status === "READY" ? "ожидание направленного подтверждения" : "нет достаточных дневных данных";
  const dailyMarketLabel = dailyAnalysis.marketContext.benchmarks.length
    ? `${dailyAnalysis.marketContext.alignment === "ALIGNED" ? "рынок подтверждает" : dailyAnalysis.marketContext.alignment === "CONFLICTING" ? "конфликт с рынком" : "рынок смешанный"} · ${dailyAnalysis.marketContext.benchmarks.map((item) => `${item.symbol.replace("USDT", "")} ${item.returnPercent >= 0 ? "+" : ""}${item.returnPercent.toFixed(2)}%`).join(" · ")}${dailyAnalysis.marketContext.relativeStrengthPercent === null ? "" : ` · RS к BTC ${dailyAnalysis.marketContext.relativeStrengthPercent >= 0 ? "+" : ""}${dailyAnalysis.marketContext.relativeStrengthPercent.toFixed(2)}%`}`
    : "контекст BTC/ETH недоступен";

  return (
    <div className="pro-chart" ref={shellRef} tabIndex={0} onKeyDown={handleKeyboard}>
      <div className="chart-toolbar">
        <div className="period-buttons" aria-label="Visible period">
          {[100, 250, 500, 1000].map((count) => <button key={count} onClick={() => showBars(count)}>{count}</button>)}
        </div>
        <div className="chart-nav-buttons" aria-label="Chart navigation">
          <button onClick={() => pan(-1)} title="Scroll left (←)" aria-label="Scroll left">←</button>
          <button onClick={() => zoom(1.25)} title="Zoom in (+)" aria-label="Zoom in">＋</button>
          <button onClick={() => zoom(.8)} title="Zoom out (-)" aria-label="Zoom out">−</button>
          <button onClick={() => pan(1)} title="Scroll right (→)" aria-label="Scroll right">→</button>
          <button onClick={resetChart} title="Fit all data (0)">Fit</button>
        </div>
        <button onClick={() => chartRef.current?.timeScale().scrollToRealTime()} className="go-live" title="Go to current price (End)">Live</button>
        <button onClick={toggleAutoScale} className={autoScale ? "active" : ""}>{autoScale ? "Auto" : "Manual"}</button>
        <button onClick={toggleLogScale} className={logScale ? "active" : ""} title="Toggle logarithmic scale (L)">Log</button>
        <button onClick={() => setMagnetCrosshair((current) => !current)} className={magnetCrosshair ? "active" : ""} title="Snap crosshair to candles (M)">Magnet</button>
        <button onClick={saveScreenshot} title="Save chart image (S)">Snapshot</button>
        <button onClick={toggleFullscreen} title="Toggle fullscreen (F)">{isFullscreen ? "Exit fullscreen" : "Fullscreen"}</button>
        <span className="candle-countdown">Candle closes in {countdown}</span>
      </div>
      <div className="layer-switches" aria-label="Analytical layers">
        <div className="chart-presets" aria-label="Chart display presets">
          {(["clean", "flow", "research"] as const).map((preset) => <button key={preset} className={activePreset === preset ? "active" : ""} onClick={() => applyPreset(preset)}>{preset.toUpperCase()}</button>)}
        </div>
        <button className={showLevelLabels ? "active" : ""} aria-pressed={showLevelLabels} onClick={() => setShowLevelLabels((current) => !current)}>{showLevelLabels ? "LABELS ON" : "LABELS OFF"}</button>
        <span className="layer-divider" />
        {(Object.keys(layerLabels) as LayerKey[]).map((key) => (
          <button key={key} className={layers[key] ? "active" : ""} aria-pressed={layers[key]} onClick={() => toggleLayer(key)}>{layerLabels[key]}</button>
        ))}
      </div>
      <div className="aofp-controls" aria-label="AOFP settings">
        <strong>AOFP LIVE · NOT YET HISTORICALLY VALIDATED</strong>
        <span>Context only · never a standalone trade signal</span>
        {orderFlowPersistence === "live-only" && <span>LIVE SESSION ONLY · HISTORICAL ORDER FLOW IS NOT AVAILABLE</span>}
        <label>Sensitivity
          <select value={orderFlowMode} onChange={(event) => {
            const next = event.target.value as OrderFlowMode;
            setOrderFlowMode(next);
            try { window.localStorage.setItem("axiom-flow:aofp-mode:v1", next); } catch { /* optional preference */ }
            window.dispatchEvent(new Event("axiom-flow:aofp-settings"));
          }}>
            <option value="auto">Auto sensitivity</option>
            <option value="conservative">Conservative</option>
            <option value="balanced">Balanced</option>
            <option value="aggressive">Aggressive</option>
          </select>
        </label>
        {(["cvd", "absorption", "liquidations"] as const).map((key) => (
          <button key={key} className={orderFlowIndicators[key] ? "active" : ""} aria-pressed={orderFlowIndicators[key]} onClick={() => toggleOrderFlowIndicator(key)}>
            {key === "cvd" ? "Show CVD" : key === "absorption" ? "Show absorption" : "Show liquidations"}
          </button>
        ))}
      </div>
      <div className="chart-canvas-wrap">
        <div className="chart-canvas" ref={containerRef} aria-label={`${symbol} ${interval} minute interactive candlestick chart`} />
        <canvas className="liquidity-heatmap-canvas" ref={heatmapCanvasRef} aria-hidden="true" />
        <canvas className="daily-candle-canvas" ref={dailyCandleCanvasRef} aria-hidden="true" />
        <canvas className="elliott-wave-canvas" ref={elliottCanvasRef} aria-hidden="true" />
        {layers.heatmap ? <span className="heatmap-legend">LIVE L50 HEATMAP · {liquidityHeatmap.length}s · SESSION ONLY</span> : null}
        {layers.dailyCandle ? <div className={`daily-candle-legend ${dailyAnalysis.bias.toLowerCase()}`} aria-live="polite">
          <div><b>ЗАКРЫТАЯ СВЕЧА 1D</b><span>{dailyAnalysis.closedAt ? new Date(dailyAnalysis.closedAt).toLocaleDateString("ru-RU") : dailyHistoryError || "загрузка"}</span></div>
          <strong>{dailyAnalysis.bias === "BULLISH" ? "ВОСХОДЯЩИЙ КОНТЕКСТ" : dailyAnalysis.bias === "BEARISH" ? "НИСХОДЯЩИЙ КОНТЕКСТ" : "НЕЙТРАЛЬНО / ОЖИДАНИЕ"} · КАЧЕСТВО {dailyAnalysis.quality}%</strong>
          <small>{dailyAnalysis.pattern.replaceAll("_", " ")} · {dailyAnalysis.regime}</small>
          <small>{dailyMarketLabel}</small>
          <em>{dailyPlanLabel}</em>
          <i>{dailyStateLabel} · требуется младшее подтверждение · модель ещё не валидирована исторически</i>
        </div> : null}
        {layers.elliottWaves ? <div className={`elliott-wave-legend ${elliottDirection?.toLowerCase() ?? "neutral"}`} aria-live="polite">
          <div><b>ВОЛНЫ ЭЛЛИОТТА</b><span>{elliottAnalysis.status === "SCENARIO_INVALIDATED" ? "сценарий отменён" : elliottStageLabels[elliottAnalysis.marketStage]}</span></div>
          {elliottDirection ? <strong>{elliottDirection === "BULLISH" ? "ВОСХОДЯЩИЙ СЧЁТ" : "НИСХОДЯЩИЙ СЧЁТ"} · КАЧЕСТВО {elliottConfidence}%{latestElliottPattern?.variant === "TRUNCATED_FIFTH_CANDIDATE" ? " · УСЕЧЁННАЯ 5?" : ""}</strong> : <strong>ОЖИДАНИЕ ПОДТВЕРЖДЁННЫХ ЭКСТРЕМУМОВ</strong>}
          <small>{projectionLabels}</small>
          {elliottAnalysis.projection ? <em>{elliottAnalysis.scenarioState === "TARGET_ZONE_REACHED" ? "Целевая зона достигнута · ожидается подтверждение экстремума" : elliottAnalysis.scenarioState === "INVALIDATED" ? "Цена пересекла уровень отмены · пунктир скрыт" : "Показывается только следующая волна"} · отмена: {formatPrice(elliottAnalysis.projection.invalidationPrice)}</em> : <em>Разметка строится только по подтверждённым закрытым свечам</em>}
        </div> : null}
      </div>
      {layers.orderFlow && (
        <div className="aofp-pane-label" aria-live="polite">
          <b>AXIOM ORDER FLOW PRESSURE</b>
          <span>{orderFlowBars.at(-1)?.state ?? "CONNECTING"}</span>
          <strong>{orderFlowBars.at(-1)?.score ?? "—"}</strong>
          <small>CONF {orderFlowBars.at(-1)?.confidence ?? 0}%</small>
        </div>
      )}
      <div className="context-overlays">
        {layers.openInterest && analysis && <span>OI Δ {analysis.oiChange.toFixed(2)}%</span>}
        {layers.funding && <span>Funding {(fundingRate * 100).toFixed(4)}%</span>}
        {layers.structure && analysis && <span>Structure {analysis.regime}</span>}
        {layers.orderFlow && <span>AOFP {orderFlowBars.at(-1)?.score ?? "INSUFFICIENT_DATA"} · confidence {orderFlowBars.at(-1)?.confidence ?? 0}%</span>}
        {layers.orderFlow && orderFlowIndicators.cvd && <span>CVD {compact(orderFlowBars.at(-1)?.cvd ?? 0)}</span>}
        {layers.orderFlow && orderFlowIndicators.absorption && <span>Absorption {((orderFlowBars.at(-1)?.absorption ?? 0) * 100).toFixed(1)}%</span>}
        {layers.orderFlow && orderFlowIndicators.liquidations && <span>Liq B/S {compact(orderFlowBars.at(-1)?.buyLiquidationVolume ?? 0)}/{compact(orderFlowBars.at(-1)?.sellLiquidationVolume ?? 0)}</span>}
      </div>
      {tooltip && <div className="ohlcv-tooltip">{tooltip}</div>}
      {inspected && (
        <div className="candle-inspector" aria-label="Candle inspector">
          <div><small>CANDLE DECISION SNAPSHOT · NO FUTURE DATA</small><button onClick={() => setInspectedTimestamp(null)} aria-label="Close candle inspector">×</button></div>
          <b>{new Date(inspected.timestamp).toLocaleString("ru-RU")} · {interval}m · {inspected.regime}</b>
          <p>O {formatPrice(inspected.candle.o)} · H {formatPrice(inspected.candle.h)} · L {formatPrice(inspected.candle.l)} · C {formatPrice(inspected.candle.c)} · V {compact(inspected.candle.v)}</p>
          <p>Relative volume {inspected.relativeVolume.toFixed(2)}x · ATR {formatPrice(inspected.atr)} ({inspected.atrPercent.toFixed(2)}%)</p>
          <div className="inspector-evidence">
            {[inspected.external.openInterest, inspected.external.funding, inspected.external.orderFlow, inspected.external.liquidations].map((evidence) => (
              <span key={evidence.source} className={evidence.status === "available" ? "gate-pass" : "gate-fail"} title={evidence.explanation}>
                {evidence.source}: {evidence.value ?? "UNAVAILABLE"}
              </span>
            ))}
          </div>
          <p>Structure: {inspected.structureEvents.slice(-3).map((event) => `${event.type} @ ${formatPrice(event.price)}`).join(" · ") || "no confirmed event"}</p>
          <p>Nearest estimated liquidity: {inspected.nearestLiquidity.slice(0, 2).map((level) => `${level.label} ${formatPrice(level.price)} (${level.status}, strength ${level.strength}/100)`).join(" · ") || "unavailable"}</p>
          <p>Signals at this moment: {inspectedSignals.length ? inspectedSignals.map((signal) => `${signal.signal} ${signal.status}`).join(" · ") : "none active or unresolved at this candle"}</p>
          <div className="inspector-gates">
            {inspected.strategyConditions.map((gate) => (
              <span key={gate.stage} className={gate.passed ? "gate-pass" : "gate-fail"}>
                {gate.passed ? "PASS" : "FAIL"} · {gate.stage}: {gate.reason}
              </span>
            ))}
          </div>
          <p>{inspected.interpretation.join(" · ")}</p>
        </div>
      )}
      {(loading || loadingOlder) && <div className="history-loader">{loading ? "Loading visible history..." : "Loading older candles..."}</div>}
      {historyError && <div className="chart-error">{historyError}</div>}
      <div className="chart-status">
        <span>{candles.length.toLocaleString()} candles in client buffer · max {DATA_WINDOWS.visibleClientMax.toLocaleString()}</span>
        <span>Wheel/pinch zoom · drag/←→ scroll · hotkeys + − 0 End L M F S</span>
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">Charts by TradingView</a>
      </div>
    </div>
  );
}
