"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { parseBybitStreamMessage, type StreamEvent } from "@/lib/bybit-stream";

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
  const emitEvent = useEffectEvent(onEvent);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let heartbeatTimer: number | null = null;
    let staleTimer: number | null = null;
    let stopped = false;
    let attempts = 0;
    let latestMessage = 0;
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
        updateStatus("connected", receivedAt);
        let payload: unknown;
        try {
          payload = JSON.parse(message.data as string) as unknown;
        } catch {
          return;
        }
        const parsed = parseBybitStreamMessage(payload, symbol, interval, receivedAt);
        if (!parsed) return;
        if (parsed.type === "orderbook-update") {
          if (parsed.snapshot) {
            bids.clear();
            asks.clear();
          }
          applyBook(bids, parsed.bids);
          applyBook(asks, parsed.asks);
          const sortedBids = [...bids.entries()]
            .sort((a, b) => +b[0] - +a[0])
            .slice(0, 50);
          const sortedAsks = [...asks.entries()]
            .sort((a, b) => +a[0] - +b[0])
            .slice(0, 50);
          emitEvent({
            type: "orderbook",
            symbol,
            interval,
            bids: sortedBids,
            asks: sortedAsks,
            receivedAt,
          });
        } else emitEvent(parsed);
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
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, [symbol, interval, connectionKey]);

  return state.key === connectionKey
    ? { status: state.status, lastMessageAt: state.lastMessageAt }
    : { status: "connecting" as const, lastMessageAt: null };
}
