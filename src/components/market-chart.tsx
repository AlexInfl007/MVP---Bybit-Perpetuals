"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { Analysis, Candle, Market } from "@/lib/market";
import { compact, formatPrice } from "@/lib/market";
import { buildCandleDecisionSnapshot } from "@/lib/candle-decision";
import { buildChartAnnotationMarkers } from "@/lib/chart-annotations";
import type { LiquidityLevel } from "@/lib/liquidity-analysis";
import { detectMarketStructure } from "@/lib/market-explanation";
import type { SignalRecord } from "@/components/terminal-views";
import { DATA_WINDOWS, INTERVAL_MS, type SupportedInterval } from "@/lib/strategy-config";
import type { HistoricalSignalOpportunity } from "@/lib/historical-signals";

type LayerKey = "signals" | "liquidity" | "swings" | "openInterest" | "volume" | "funding" | "structure" | "higherTimeframes";
const layerLabels: Record<LayerKey, string> = {
  signals: "Signals",
  liquidity: "Estimated liquidity",
  swings: "Swing levels",
  openInterest: "Open interest",
  volume: "Volume",
  funding: "Funding",
  structure: "Market structure",
  higherTimeframes: "Higher TF levels",
};
const defaultLayers: Record<LayerKey, boolean> = {
  signals: true,
  liquidity: true,
  swings: true,
  openInterest: false,
  volume: true,
  funding: false,
  structure: true,
  higherTimeframes: true,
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

export function MarketChart({ symbol, interval, livePrice, fundingRate, analysis, liveCandle, levels, market, signals, historicalSignals }: MarketChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const liveLineRef = useRef<IPriceLine | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const candlesRef = useRef<Candle[]>([]);
  const olderEndRef = useRef<number | null>(null);
  const exhaustedRef = useRef(false);
  const loadingRef = useRef(false);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [historyKey, setHistoryKey] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [tooltip, setTooltip] = useState("");
  const [inspectedTimestamp, setInspectedTimestamp] = useState<number | null>(null);
  const [autoScale, setAutoScale] = useState(true);
  const [countdown, setCountdown] = useState("");
  const [layers, setLayers] = useState<Record<LayerKey, boolean>>(() => {
    if (typeof window === "undefined") return defaultLayers;
    try {
      const saved = window.localStorage.getItem("axiom-flow:chart-layers:v1");
      return saved ? { ...defaultLayers, ...JSON.parse(saved) } : defaultLayers;
    } catch {
      return defaultLayers;
    }
  });
  const loading = historyKey !== `${symbol}:${interval}`;
  const inspected = useMemo(() => {
    if (inspectedTimestamp === null) return null;
    const index = candles.findIndex((candle) => candle.t === inspectedTimestamp);
    return buildCandleDecisionSnapshot(candles, index, interval, market);
  }, [candles, inspectedTimestamp, interval, market]);
  const structureEvents = useMemo(() => detectMarketStructure(candles).slice(-18), [candles]);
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
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#202635", autoScale: true },
      timeScale: { borderColor: "#202635", timeVisible: true, secondsVisible: false, rightOffset: 8, barSpacing: 7, minBarSpacing: 2 },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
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
    chartRef.current = chart;
    candleSeriesRef.current = series;
    volumeSeriesRef.current = volume;
    markersRef.current = createSeriesMarkers(series, []);
    const visibleHandler = (range: { from: number; to: number } | null) => {
      if (range && range.from < 60) loadOlderEvent();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(visibleHandler);
    const crosshairHandler = (param: MouseEventParams<Time>) => {
      const bar = param.seriesData.get(series) as CandlestickData<Time> | undefined;
      const vol = param.seriesData.get(volume) as HistogramData<Time> | undefined;
      setTooltip(bar && "open" in bar ? `O ${formatPrice(bar.open)}  H ${formatPrice(bar.high)}  L ${formatPrice(bar.low)}  C ${formatPrice(bar.close)}  V ${compact(vol?.value || 0)}` : "");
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
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      markersRef.current = null;
      liveLineRef.current = null;
    };
  }, []);

  useEffect(() => {
    const series = candleSeriesRef.current;
    const volume = volumeSeriesRef.current;
    if (!series || !volume || !candles.length) return;
    series.setData(candles.map(chartCandle));
    volume.setData(candles.map(volumeBar));
    if (candles.length <= DATA_WINDOWS.visibleInitial) chartRef.current?.timeScale().fitContent();
  }, [candles]);

  useEffect(() => {
    volumeSeriesRef.current?.applyOptions({ visible: layers.volume });
  }, [layers.volume]);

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
    ).slice(0, 18);
    priceLinesRef.current.push(...visibleLevels.map((level) => series.createPriceLine({
      price: level.price,
      color: level.status === "active" ? "#876cff" : "#796a9e",
      lineWidth: level.relevance > 70 ? 2 : 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: `${level.hypothesis} · ${level.sourceTimeframe}m · ${level.status} · strength ${level.strength}/100`,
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
    markersRef.current?.setMarkers(markers);
  }, [analysis, candles, historicalSignals, interval, layers, levels, market, signals, structureEvents, symbol]);

  useEffect(() => {
    if (!liveCandle || !candleSeriesRef.current || !volumeSeriesRef.current) return;
    candleSeriesRef.current.update(chartCandle(liveCandle));
    volumeSeriesRef.current.update(volumeBar(liveCandle));
  }, [liveCandle]);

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
      window.localStorage.setItem("axiom-flow:chart-layers:v1", JSON.stringify(next));
    } catch {
      // ignore localStorage failures
    }
    return next;
  });

  const showBars = (count: number) => {
    const total = candlesRef.current.length;
    chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, total - count), to: total + 5 });
  };

  const toggleAutoScale = () => setAutoScale((current) => {
    chartRef.current?.priceScale("right").applyOptions({ autoScale: !current });
    return !current;
  });

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) shellRef.current?.requestFullscreen();
    else document.exitFullscreen();
  };

  return (
    <div className="pro-chart" ref={shellRef}>
      <div className="chart-toolbar">
        <div className="period-buttons" aria-label="Visible period">
          {[100, 250, 500, 1000].map((count) => <button key={count} onClick={() => showBars(count)}>{count}</button>)}
        </div>
        <button onClick={() => chartRef.current?.timeScale().scrollToRealTime()} className="go-live">Current price</button>
        <button onClick={toggleAutoScale}>{autoScale ? "Auto price" : "Manual price"}</button>
        <button onClick={toggleFullscreen}>Fullscreen</button>
        <span className="candle-countdown">Candle closes in {countdown}</span>
      </div>
      <div className="layer-switches" aria-label="Analytical layers">
        {(Object.keys(layerLabels) as LayerKey[]).map((key) => (
          <button key={key} className={layers[key] ? "active" : ""} aria-pressed={layers[key]} onClick={() => toggleLayer(key)}>{layerLabels[key]}</button>
        ))}
      </div>
      <div className="chart-canvas" ref={containerRef} aria-label={`${symbol} ${interval} minute interactive candlestick chart`} />
      <div className="context-overlays">
        {layers.openInterest && analysis && <span>OI Δ {analysis.oiChange.toFixed(2)}%</span>}
        {layers.funding && <span>Funding {(fundingRate * 100).toFixed(4)}%</span>}
        {layers.structure && analysis && <span>Structure {analysis.regime}</span>}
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
        <span>Wheel zoom · drag pan/price scale · mobile pinch</span>
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">Charts by TradingView</a>
      </div>
    </div>
  );
}
