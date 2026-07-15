"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { parseBybitStreamMessage, type StreamEvent } from "@/lib/bybit-stream";
import { OrderFlowEngine, type OrderFlowBar } from "@/lib/order-flow-engine";
import { INTERVAL_MS, isSupportedInterval } from "@/lib/strategy-config";

export type StreamStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "stale"
  | "error";
export type { StreamEvent } from "@/lib/bybit-stream";

type BookSide = Map<string, string>;
function applyBook(side: BookSide, updates: string[][]) {
  for (const [price, size] of updates) {
    if (+size === 0) side.delete(price);
    else side.set(price, size);
  }
}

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
    let lastUpdateId = -1, lastSequence = -1;
    let synchronized = false;
    const intervalMs = isSupportedInterval(interval) ? INTERVAL_MS[interval] : 60_000;
    const savedMode = window.localStorage.getItem("axiom-flow:aofp-mode:v1");
    let engine = new OrderFlowEngine(symbol, intervalMs, savedMode === "auto" || savedMode === "conservative" || savedMode === "aggressive" ? savedMode : "balanced");
    let pendingBook: StreamEvent | null = null;
    let previousOpenInterest: number | null = null;
    const settingsListener = () => {
      const mode = window.localStorage.getItem("axiom-flow:aofp-mode:v1");
      engine = new OrderFlowEngine(symbol, intervalMs, mode === "auto" || mode === "conservative" || mode === "aggressive" ? mode : "balanced");
      setOrderFlow({ key: connectionKey, bars: [] });
    };
    window.addEventListener("axiom-flow:aofp-settings", settingsListener);
    const bids: BookSide = new Map(),
      asks: BookSide = new Map();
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
          if (parsed.snapshot || parsed.updateId === 1) {
            bids.clear();
            asks.clear();
            synchronized = true;
          } else if (!synchronized || parsed.updateId <= lastUpdateId || parsed.sequence < lastSequence || parsed.updateId > lastUpdateId + 1) {
            synchronized = false;
            socket?.close(4001, "orderbook sequence gap");
            return;
          }
          lastUpdateId = parsed.updateId;
          lastSequence = parsed.sequence;
          applyBook(bids, parsed.bids);
          applyBook(asks, parsed.asks);
          const sortedBids = [...bids.entries()]
            .sort((a, b) => +b[0] - +a[0])
            .slice(0, 50);
          const sortedAsks = [...asks.entries()]
            .sort((a, b) => +a[0] - +b[0])
            .slice(0, 50);
          pendingBook = {
            type: "orderbook",
            symbol,
            interval,
            bids: sortedBids,
            asks: sortedAsks,
            receivedAt,
          };
          engine.ingestBook({ timestamp: receivedAt, bids: sortedBids.map(([p, q]) => [+p, +q]), asks: sortedAsks.map(([p, q]) => [+p, +q]), updateId: parsed.updateId, sequence: parsed.sequence, engineTimestamp: parsed.engineTimestamp });
        } else if (parsed.type === "public-trade") {
          for (const item of parsed.items) engine.ingestTrade({ id: item.id, symbol, timestamp: +item.time, price: +item.price, size: +item.size, side: item.side, sequence: item.sequence }, receivedAt);
        } else {
          if (parsed.type === "liquidation") for (const item of parsed.items) engine.ingestLiquidation(item.side as "Buy" | "Sell", +item.size, +item.time);
          if (parsed.type === "ticker" && parsed.data.openInterest) {
            engine.ingestOpenInterest(+parsed.data.openInterest, previousOpenInterest, receivedAt);
            previousOpenInterest = +parsed.data.openInterest;
          }
          emitEvent(parsed);
        }
        if (flushTimer === null) flushTimer = window.setTimeout(() => {
          flushTimer = null;
          if (pendingBook) { emitEvent(pendingBook); pendingBook = null; }
          setOrderFlow({ key: connectionKey, bars: engine.snapshot() });
        }, 250);
      };
      socket.onerror = () => updateStatus("error");
      socket.onclose = () => {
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
    }, 3000);
    return () => {
      stopped = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
      if (staleTimer !== null) window.clearInterval(staleTimer);
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      window.removeEventListener("axiom-flow:aofp-settings", settingsListener);
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, [symbol, interval, connectionKey]);

  return state.key === connectionKey
    ? { status: state.status, lastMessageAt: state.lastMessageAt, orderFlowBars: orderFlow.key === connectionKey ? orderFlow.bars : [] }
    : { status: "connecting" as const, lastMessageAt: null, orderFlowBars: [] as OrderFlowBar[] };
}
