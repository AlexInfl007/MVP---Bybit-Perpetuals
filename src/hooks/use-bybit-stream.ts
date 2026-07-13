"use client";

import { useEffect, useEffectEvent, useState } from "react";
import type { Market, RawCandle } from "@/lib/market";

export type StreamStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "stale"
  | "error";
export type StreamEvent =
  | {
      type: "ticker";
      symbol: string;
      interval: string;
      data: Partial<Market["ticker"]>;
      receivedAt: number;
    }
  | {
      type: "orderbook";
      symbol: string;
      interval: string;
      bids: string[][];
      asks: string[][];
      receivedAt: number;
    }
  | {
      type: "kline";
      symbol: string;
      interval: string;
      candle: RawCandle;
      receivedAt: number;
    }
  | {
      type: "liquidation";
      symbol: string;
      interval: string;
      items: Market["liquidations"];
      receivedAt: number;
    };

type BookSide = Map<string, string>;
type BybitMessage = {
  topic?: string;
  type?: "snapshot" | "delta";
  ts?: number;
  data?: unknown;
  success?: boolean;
};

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
        let parsed: BybitMessage;
        try {
          parsed = JSON.parse(message.data as string) as BybitMessage;
        } catch {
          return;
        }
        if (!parsed.topic) return;
        if (parsed.topic.startsWith("tickers.")) {
          const data = parsed.data as Record<string, string>;
          const ticker: Partial<Market["ticker"]> = {};
          const tickerKeys = [
            "lastPrice",
            "price24hPcnt",
            "turnover24h",
            "fundingRate",
            "nextFundingTime",
            "openInterest",
          ] as const;
          for (const key of tickerKeys)
            if (typeof data[key] === "string") ticker[key] = data[key];
          emitEvent({
            type: "ticker",
            symbol,
            interval,
            receivedAt,
            data: ticker,
          });
        } else if (parsed.topic.startsWith("orderbook.")) {
          const data = parsed.data as { b?: string[][]; a?: string[][] };
          if (parsed.type === "snapshot") {
            bids.clear();
            asks.clear();
          }
          applyBook(bids, data.b ?? []);
          applyBook(asks, data.a ?? []);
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
        } else if (parsed.topic.startsWith("allLiquidation.")) {
          const items = (parsed.data as Array<Record<string, string | number>> || []).map((item) => ({
            price: String(item.p ?? "0"), size: String(item.v ?? "0"), side: String(item.S ?? ""), time: String(item.T ?? receivedAt),
          }));
          emitEvent({ type: "liquidation", symbol, interval, receivedAt, items });
        } else if (parsed.topic.startsWith("kline.")) {
          const item = (
            parsed.data as Array<Record<string, string | number>>
          )?.[0];
          if (!item) return;
          emitEvent({
            type: "kline",
            symbol,
            interval,
            receivedAt,
            candle: [
              String(item.start),
              String(item.open),
              String(item.high),
              String(item.low),
              String(item.close),
              String(item.volume),
              String(item.turnover ?? "0"),
            ],
          });
        }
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
