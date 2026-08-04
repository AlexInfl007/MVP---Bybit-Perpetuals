"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { BybitOrderBook, parseBybitStreamMessage, type OrderBookDiagnostics, type StreamEvent } from "@/lib/bybit-stream";
import { OrderFlowEngine, type OrderFlowBar } from "@/lib/order-flow-engine";
import { INTERVAL_MS, isSupportedInterval } from "@/lib/strategy-config";
import { DEFAULT_WHALE_SETTINGS, WhaleTrackerEngine, type WhaleTrackerSettings, type WhaleTrackerSnapshot } from "@/lib/whale-tracker-engine";
import { TradeTapeBuffer, type TradeTapeItem } from "@/lib/order-flow-workspace";
import { LiquidityHeatmapBuffer, type LiquidityHeatmapFrame } from "@/lib/liquidity-heatmap";
import { OrderFlowEventEngine, type OrderFlowEvent } from "@/lib/order-flow-events";

export type StreamStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "stale"
  | "error";
export type { StreamEvent } from "@/lib/bybit-stream";

export function useBybitStream(
  symbol: string,
  interval: string,
  onEvent: (event: StreamEvent) => void,
) {
  const connectionKey = `${symbol}:${interval}`;
  const [state, setState] = useState<{
    key: string;
    status: StreamStatus;
    lastMessageAt: number | null;
  }>({ key: "", status: "connecting", lastMessageAt: null });
  const [orderFlow, setOrderFlow] = useState<{ key: string; bars: OrderFlowBar[] }>({ key: "", bars: [] });
  const [whaleTracker, setWhaleTracker] = useState<{ key: string; snapshot: WhaleTrackerSnapshot | null }>({ key: "", snapshot: null });
  const [orderBookHealth, setOrderBookHealth] = useState<{ key: string; value: OrderBookDiagnostics | null }>({ key: "", value: null });
  const [tradeTape, setTradeTape] = useState<{ key: string; value: TradeTapeItem[] }>({ key: "", value: [] });
  const [liquidityHeatmap, setLiquidityHeatmap] = useState<{ key: string; value: LiquidityHeatmapFrame[] }>({ key: "", value: [] });
  const [orderFlowEvents, setOrderFlowEvents] = useState<{ key: string; value: OrderFlowEvent[] }>({ key: "", value: [] });
  const emitEvent = useEffectEvent(onEvent);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let heartbeatTimer: number | null = null;
    let staleTimer: number | null = null;
    let stopped = false;
    let attempts = 0;
    let latestMessage = 0;
    let lastUiStatus = 0;
    let flushTimer: number | null = null;
    const orderBook = new BybitOrderBook();
    const intervalMs = isSupportedInterval(interval) ? INTERVAL_MS[interval] : 60_000;
    const savedMode = window.localStorage.getItem("axiom-flow:aofp-mode:v1");
    let engine = new OrderFlowEngine(symbol, intervalMs, savedMode === "auto" || savedMode === "conservative" || savedMode === "aggressive" ? savedMode : "balanced");
    const readWhaleSettings = (): WhaleTrackerSettings => {
      try { return { ...DEFAULT_WHALE_SETTINGS, ...JSON.parse(window.localStorage.getItem("axiom-flow:whale-tracker:v1") || "{}") }; }
      catch { return { ...DEFAULT_WHALE_SETTINGS }; }
    };
    const whaleEngine = new WhaleTrackerEngine(symbol, interval, readWhaleSettings());
    const tapeBuffer = new TradeTapeBuffer(500);
    const heatmapBuffer = new LiquidityHeatmapBuffer(symbol, 1_000, 300, 25);
    const eventEngine = new OrderFlowEventEngine(symbol);
    let publishedHeatmapTimestamp: number | null = null;
    let pendingBook: StreamEvent | null = null;
    let previousOpenInterest: number | null = null;
    const settingsListener = () => {
      const mode = window.localStorage.getItem("axiom-flow:aofp-mode:v1");
      engine = new OrderFlowEngine(symbol, intervalMs, mode === "auto" || mode === "conservative" || mode === "aggressive" ? mode : "balanced");
      setOrderFlow({ key: connectionKey, bars: [] });
    };
    window.addEventListener("axiom-flow:aofp-settings", settingsListener);
    const whaleSettingsListener = () => whaleEngine.updateSettings(readWhaleSettings());
    window.addEventListener("axiom-flow:whale-settings", whaleSettingsListener);
    const updateStatus = (
      status: StreamStatus,
      messageAt: number | null = null,
    ) =>
      setState((current) => ({
        key: connectionKey,
        status,
        lastMessageAt: messageAt ?? current.lastMessageAt,
      }));

    const connect = () => {
      if (stopped) return;
      socket = new WebSocket("wss://stream.bybit.com/v5/public/linear");
      socket.onopen = () => {
        attempts = 0;
        updateStatus("connected");
        socket?.send(
          JSON.stringify({
            op: "subscribe",
            args: [
              `tickers.${symbol}`,
              `orderbook.50.${symbol}`,
              `kline.${interval}.${symbol}`,
              `allLiquidation.${symbol}`,
              `publicTrade.${symbol}`,
            ],
          }),
        );
        heartbeatTimer = window.setInterval(
          () =>
            socket?.readyState === WebSocket.OPEN &&
            socket.send(JSON.stringify({ op: "ping" })),
          20000,
        );
      };
      socket.onmessage = (message) => {
        const receivedAt = Date.now();
        latestMessage = receivedAt;
        if (receivedAt - lastUiStatus > 1_000) { updateStatus("connected", receivedAt); lastUiStatus = receivedAt; }
        let payload: unknown;
        try {
          payload = JSON.parse(message.data as string) as unknown;
        } catch {
          return;
        }
        const parsed = parseBybitStreamMessage(payload, symbol, interval, receivedAt);
        if (!parsed) return;
        if (parsed.type === "orderbook-update") {
          const nextBook = orderBook.apply(parsed);
          if (nextBook.status === "gap") {
            whaleEngine.markSequenceGap();
            setOrderBookHealth({ key: connectionKey, value: orderBook.diagnostics(receivedAt) });
            socket?.close(4001, "orderbook sequence gap");
            return;
          }
          if (nextBook.status === "ignored") {
            setOrderBookHealth({ key: connectionKey, value: orderBook.diagnostics(receivedAt) });
            return;
          }
          const sortedBids = nextBook.bids, sortedAsks = nextBook.asks;
          pendingBook = {
            type: "orderbook",
            symbol,
            interval,
            bids: sortedBids,
            asks: sortedAsks,
            receivedAt,
          };
          const bookSample = { timestamp: receivedAt, bids: sortedBids.map(([p, q]) => [+p, +q] as [number, number]), asks: sortedAsks.map(([p, q]) => [+p, +q] as [number, number]), updateId: parsed.updateId, sequence: parsed.sequence, engineTimestamp: parsed.engineTimestamp };
          heatmapBuffer.ingest(receivedAt, bookSample.bids, bookSample.asks);
          eventEngine.ingestBook(bookSample);
          engine.ingestBook(bookSample);
          whaleEngine.ingestBook(bookSample);
        } else if (parsed.type === "public-trade") {
          tapeBuffer.ingest(parsed.items.map((item) => ({
            id: item.id, symbol, price: +item.price, quantity: +item.size, notional: item.notional,
            side: item.side, timestamp: +item.time, sequence: item.sequence, blockTrade: item.blockTrade,
          })));
          for (const item of parsed.items) {
            const trade = { id: item.id, symbol, timestamp: +item.time, price: +item.price, size: +item.size, side: item.side, sequence: item.sequence };
            engine.ingestTrade(trade, receivedAt);
            eventEngine.ingestTrade(trade);
            whaleEngine.ingestTrade({ ...trade, notional: item.notional, blockTrade: item.blockTrade }, receivedAt);
          }
        } else {
          if (parsed.type === "liquidation") for (const item of parsed.items) {
            engine.ingestLiquidation(item.side as "Buy" | "Sell", +item.size, +item.time);
            whaleEngine.ingestLiquidation(item.side as "Buy" | "Sell", +item.size * +item.price, +item.time);
          }
          if (parsed.type === "ticker" && parsed.data.openInterest) {
            engine.ingestOpenInterest(+parsed.data.openInterest, previousOpenInterest, receivedAt);
            whaleEngine.ingestOpenInterest(+parsed.data.openInterest, receivedAt);
            previousOpenInterest = +parsed.data.openInterest;
          }
          emitEvent(parsed);
        }
        if (flushTimer === null) flushTimer = window.setTimeout(() => {
          flushTimer = null;
          if (pendingBook) { emitEvent(pendingBook); pendingBook = null; }
          const bars = engine.snapshot();
          setOrderFlow({ key: connectionKey, bars });
          setWhaleTracker({ key: connectionKey, snapshot: whaleEngine.update(bars.at(-1) ?? null) });
          setOrderBookHealth({ key: connectionKey, value: orderBook.diagnostics() });
          setTradeTape({ key: connectionKey, value: tapeBuffer.snapshot() });
          setOrderFlowEvents({ key: connectionKey, value: eventEngine.snapshot() });
          const latestHeatmapTimestamp = heatmapBuffer.latestTimestamp();
          if (latestHeatmapTimestamp !== publishedHeatmapTimestamp) {
            publishedHeatmapTimestamp = latestHeatmapTimestamp;
            setLiquidityHeatmap({ key: connectionKey, value: heatmapBuffer.snapshot() });
          }
        }, 250);
      };
      socket.onerror = () => updateStatus("error");
      socket.onclose = () => {
        orderBook.markDisconnected();
        setOrderBookHealth({ key: connectionKey, value: orderBook.diagnostics() });
        if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
        if (stopped) return;
        updateStatus("reconnecting");
        const delay =
          Math.min(1000 * 2 ** attempts, 30000) + Math.random() * 500;
        attempts += 1;
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };

    connect();
    staleTimer = window.setInterval(() => {
      if (latestMessage && Date.now() - latestMessage > 15000)
        updateStatus("stale");
      setOrderBookHealth({ key: connectionKey, value: orderBook.diagnostics() });
    }, 3000);
    return () => {
      stopped = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
      if (staleTimer !== null) window.clearInterval(staleTimer);
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      window.removeEventListener("axiom-flow:aofp-settings", settingsListener);
      window.removeEventListener("axiom-flow:whale-settings", whaleSettingsListener);
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, [symbol, interval, connectionKey]);

  return state.key === connectionKey
    ? { status: state.status, lastMessageAt: state.lastMessageAt, orderFlowBars: orderFlow.key === connectionKey ? orderFlow.bars : [], whaleTracker: whaleTracker.key === connectionKey ? whaleTracker.snapshot : null, orderBookHealth: orderBookHealth.key === connectionKey ? orderBookHealth.value : null, tradeTape: tradeTape.key === connectionKey ? tradeTape.value : [], liquidityHeatmap: liquidityHeatmap.key === connectionKey ? liquidityHeatmap.value : [], orderFlowEvents: orderFlowEvents.key === connectionKey ? orderFlowEvents.value : [] }
    : { status: "connecting" as const, lastMessageAt: null, orderFlowBars: [] as OrderFlowBar[], whaleTracker: null as WhaleTrackerSnapshot | null, orderBookHealth: null as OrderBookDiagnostics | null, tradeTape: [] as TradeTapeItem[], liquidityHeatmap: [] as LiquidityHeatmapFrame[], orderFlowEvents: [] as OrderFlowEvent[] };
}
