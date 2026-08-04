"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import type { OrderBookDiagnostics } from "@/lib/bybit-stream";
import { compact, formatPrice } from "@/lib/market";
import { aggregateBookLevels, cumulativeBookLevels, groupTradeBursts, orderFlowWorkspaceStorageKey, type TradeTapeItem } from "@/lib/order-flow-workspace";
import type { OrderFlowEvent } from "@/lib/order-flow-events";

type VolumeScale = .5 | 1 | 2 | 4;
type Settings = { aggregation: 1 | 5 | 10; depth: 10 | 20 | 30; sizeMode: "coin" | "quote"; density: "compact" | "normal"; volumeScale: VolumeScale };
const DEFAULT_SETTINGS: Settings = { aggregation: 1, depth: 20, sizeMode: "coin", density: "compact", volumeScale: 1 };
const SETTINGS_EVENT = "axiom-flow:workspace-settings";

function validSettings(value: unknown): value is Settings {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<Settings>;
  return (item.aggregation === 1 || item.aggregation === 5 || item.aggregation === 10) &&
    (item.depth === 10 || item.depth === 20 || item.depth === 30) && (item.sizeMode === "coin" || item.sizeMode === "quote") &&
    (item.density === "compact" || item.density === "normal") && (item.volumeScale === .5 || item.volumeScale === 1 || item.volumeScale === 2 || item.volumeScale === 4);
}

function subscribeSettings(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(SETTINGS_EVENT, onChange);
  return () => { window.removeEventListener("storage", onChange); window.removeEventListener(SETTINGS_EVENT, onChange); };
}
const settingsSnapshot = (symbol: string) => window.localStorage.getItem(orderFlowWorkspaceStorageKey(symbol)) ?? "";
const serverSettingsSnapshot = () => "";

export function OrderFlowWorkspace({ symbol, bids, asks, lastPrice, imbalance, tickSize, trades, events, health, locale = "en", full = false }: {
  symbol: string;
  bids: [number, number][];
  asks: [number, number][];
  lastPrice: number;
  imbalance: number;
  tickSize: number;
  trades: TradeTapeItem[];
  events: OrderFlowEvent[];
  health: OrderBookDiagnostics | null;
  locale?: "en" | "ru";
  full?: boolean;
}) {
  const ru = locale === "ru";
  const [panel, setPanel] = useState<"dom" | "tape" | "events">("dom");
  const [pausedTrades, setPausedTrades] = useState<TradeTapeItem[] | null>(null);
  const settingsJson = useSyncExternalStore(subscribeSettings, () => settingsSnapshot(symbol), serverSettingsSnapshot);
  const settings = useMemo(() => {
    try { const saved = JSON.parse(settingsJson || "null") as unknown; return validSettings(saved) ? saved : DEFAULT_SETTINGS; }
    catch { return DEFAULT_SETTINGS; }
  }, [settingsJson]);
  const updateSettings = (next: Settings) => {
    window.localStorage.setItem(orderFlowWorkspaceStorageKey(symbol), JSON.stringify(next));
    window.dispatchEvent(new Event(SETTINGS_EVENT));
  };
  const aggregated = useMemo(() => ({
    bids: aggregateBookLevels(bids, "bid", tickSize, settings.aggregation, settings.depth),
    asks: aggregateBookLevels(asks, "ask", tickSize, settings.aggregation, settings.depth),
  }), [asks, bids, settings.aggregation, settings.depth, tickSize]);
  const displayedTrades = pausedTrades ?? trades;
  const bursts = useMemo(() => groupTradeBursts(displayedTrades).slice(0, full ? 80 : 60), [displayedTrades, full]);
  const rows = [...aggregated.asks, ...aggregated.bids];
  const maximum = Math.max(1e-9, ...rows.map((row) => settings.sizeMode === "quote" ? row.notional : row.quantity)) * settings.volumeScale;
  const notionals = bursts.map((burst) => burst.notional).toSorted((a, b) => a - b);
  const largeThreshold = notionals.length >= 10 ? notionals[Math.floor(notionals.length * .9)] : Infinity;
  const size = (quantity: number, notional: number) => settings.sizeMode === "quote" ? compact(notional) : quantity.toFixed(quantity >= 100 ? 1 : 3);
  const cumulative = { bids: cumulativeBookLevels(aggregated.bids), asks: cumulativeBookLevels(aggregated.asks) };
  const row = (item: (typeof cumulative.bids)[number], side: "bid" | "ask") => {
    const value = settings.sizeMode === "quote" ? item.notional : item.quantity;
    return <div className={`obrow ${side}`} key={`${side}-${item.price}`} role="row">
      <i style={{ width: `${Math.min(100, value / maximum * 100)}%` }} />
      <span role="cell">{formatPrice(item.price)}</span><b role="cell">{size(item.quantity, item.notional)}</b><em role="cell">{size(item.cumulativeQuantity, item.cumulativeNotional)}</em>
    </div>;
  };
  const bestBid = aggregated.bids[0]?.price ?? 0, bestAsk = aggregated.asks[0]?.price ?? 0;
  const spread = bestBid > 0 && bestAsk > bestBid ? bestAsk - bestBid : 0;
  const spreadBps = spread > 0 ? spread / ((bestBid + bestAsk) / 2) * 10_000 : 0;
  const aggregationSteps: Settings["aggregation"][] = [1, 5, 10];
  const zoomBook = (direction: 1 | -1) => {
    const index = aggregationSteps.indexOf(settings.aggregation);
    const next = aggregationSteps[Math.max(0, Math.min(aggregationSteps.length - 1, index + direction))];
    if (next !== settings.aggregation) updateSettings({ ...settings, aggregation: next });
  };
  const cycleVolumeScale = () => {
    const values: VolumeScale[] = [.5, 1, 2, 4];
    updateSettings({ ...settings, volumeScale: values[(values.indexOf(settings.volumeScale) + 1) % values.length] });
  };

  return (
    <aside className={`orderbook order-flow-workspace density-${settings.density}${full ? " order-flow-full" : ""}`} aria-label={ru ? "Рабочее пространство потока ордеров" : "Order flow workspace"}>
      <div className="panel-title">
        {ru ? "ПОТОК ОРДЕРОВ" : "ORDER FLOW"}
        <span className={health?.state === "HEALTHY" ? "green" : "red"}>{health?.state ?? "CONNECTING"}</span>
      </div>
      {!full ? <div className="flow-panel-tabs" aria-label={ru ? "Режим панели потока ордеров" : "Order flow panel mode"}>
        <button aria-pressed={panel === "dom"} className={panel === "dom" ? "active" : ""} onClick={() => setPanel("dom")}>DOM</button>
        <button aria-pressed={panel === "tape"} className={panel === "tape" ? "active" : ""} onClick={() => setPanel("tape")}>{ru ? "СДЕЛКИ" : "TAPE"}</button>
        <button aria-pressed={panel === "events"} className={panel === "events" ? "active" : ""} onClick={() => setPanel("events")}>{ru ? "СОБЫТИЯ" : "EVENTS"}</button>
      </div> : null}
      <div className="flow-controls">
        <label>{ru ? "АГРЕГАЦИЯ" : "AGG"}<select aria-label={ru ? "Агрегация стакана" : "Book aggregation"} value={settings.aggregation} onChange={(event) => updateSettings({ ...settings, aggregation: Number(event.target.value) as Settings["aggregation"] })}><option value="1">1×</option><option value="5">5×</option><option value="10">10×</option></select></label>
        <label>{ru ? "ГЛУБИНА" : "DEPTH"}<select aria-label={ru ? "Глубина стакана" : "Book depth"} value={settings.depth} onChange={(event) => updateSettings({ ...settings, depth: Number(event.target.value) as Settings["depth"] })}><option value="10">10</option><option value="20">20</option><option value="30">30</option></select></label>
        <button type="button" onClick={() => updateSettings({ ...settings, sizeMode: settings.sizeMode === "coin" ? "quote" : "coin" })}>{settings.sizeMode === "coin" ? "COIN" : "USDT"}</button>
        <button type="button" title={ru ? "Плотность строк" : "Row density"} onClick={() => updateSettings({ ...settings, density: settings.density === "compact" ? "normal" : "compact" })}>{settings.density === "compact" ? "DENSE" : "ROOMY"}</button>
        <button type="button" title={ru ? "Масштаб полос объёма для этого символа" : "Per-symbol volume bar scale"} onClick={cycleVolumeScale}>VOL {settings.volumeScale}×</button>
      </div>
      {(full || panel === "dom") ? <div className="dom-section" onWheel={(event) => { event.preventDefault(); zoomBook(event.deltaY > 0 ? 1 : -1); }} title={ru ? "Колесо: изменить агрегацию цены для этого символа" : "Mouse wheel: change this symbol's price aggregation"}>
        <div className="obhead" role="row"><span>{ru ? "ЦЕНА" : "PRICE"}</span><span>{settings.sizeMode === "quote" ? "USDT" : ru ? "КОЛ-ВО" : "SIZE"}</span><span>{ru ? "СУММА" : "TOTAL"}</span></div>
        <div className="obrows" role="table" aria-label={ru ? "Живой стакан" : "Live order book"}>
          {[...cumulative.asks].reverse().map((item) => row(item, "ask"))}
          <div className="mid" role="row"><b>{lastPrice > 0 ? formatPrice(lastPrice) : "—"}</b><span>{spread > 0 ? `${ru ? "СПРЕД" : "SPREAD"} ${formatPrice(spread)} · ${spreadBps.toFixed(2)} bp` : ru ? "Последняя цена" : "Last price"}</span></div>
          {cumulative.bids.map((item) => row(item, "bid"))}
        </div>
        <div className="imb"><small>{ru ? "ДИСБАЛАНС СТАКАНА" : "BOOK IMBALANCE"}</small><div><i style={{ width: `${Math.max(0, Math.min(100, (imbalance + 1) * 50))}%` }} /></div><p><span>BIDS {((imbalance + 1) * 50).toFixed(0)}%</span><span>ASKS {((1 - imbalance) * 50).toFixed(0)}%</span></p></div>
      </div> : null}
      {(full || panel === "tape") ? <section className="trade-tape" aria-label={ru ? "Лента исполненных сделок" : "Executed trade tape"}>
        <header><small>{ru ? "ЛЕНТА СДЕЛОК · TAKER SIDE" : "TRADE TAPE · TAKER SIDE"}</small><button className={pausedTrades ? "paused" : ""} onClick={() => setPausedTrades((current) => current ? null : [...trades])}>{pausedTrades ? (ru ? "ПРОДОЛЖИТЬ" : "RESUME") : (ru ? "ПАУЗА" : "PAUSE")}</button><span>{displayedTrades.length}/500</span></header>
        <div className="tape-head"><span>{ru ? "ВРЕМЯ" : "TIME"}</span><span>{ru ? "ЦЕНА" : "PRICE"}</span><span>{ru ? "ОБЪЁМ" : "NOTIONAL"}</span></div>
        <div className="tape-rows">
          {bursts.length ? bursts.map((burst) => <div className={`tape-row ${burst.side === "Buy" ? "buy" : "sell"}${burst.notional >= largeThreshold || burst.blockTrade ? " large" : ""}`} key={burst.id}>
            <time dateTime={new Date(burst.endedAt).toISOString()}>{new Date(burst.endedAt).toLocaleTimeString("ru-RU", { hour12: false })}</time>
            <b>{formatPrice(burst.price)}</b><span>{compact(burst.notional)}</span><em>{burst.trades > 1 ? `×${burst.trades}` : burst.blockTrade ? "BLOCK" : ""}</em>
          </div>) : <p>{ru ? "Ожидание публичных сделок Bybit…" : "Waiting for Bybit public trades…"}</p>}
        </div>
      </section> : null}
      {(full || panel === "events") ? <section className="flow-events" aria-label={ru ? "События стакана" : "Order-book events"}>
        <header><small>{ru ? "СОБЫТИЯ СТАКАНА" : "ORDER-BOOK EVENTS"}</small><span>{ru ? "НАБЛЮДЕНИЯ · НЕ СИГНАЛЫ" : "OBSERVATIONS · NOT SIGNALS"}</span></header>
        <div className="flow-event-rows">
          {events.slice(0, full ? 30 : 8).map((event) => <article className={`flow-event ${event.side}`} key={event.id} title={event.evidence.join(" · ")}>
            <time dateTime={new Date(event.timestamp).toISOString()}>{new Date(event.timestamp).toLocaleTimeString("ru-RU", { hour12: false })}</time>
            <div><b>{event.type.replaceAll("_", " ")}</b><span>{event.state ? `${event.state} · ` : ""}{formatPrice(event.priceLow)}{event.priceHigh !== event.priceLow ? `–${formatPrice(event.priceHigh)}` : ""}</span></div>
            <strong>{event.confidence}</strong>
          </article>)}
          {!events.length ? <p>{ru ? "Сбор доказательств из синхронизированного L50…" : "Collecting evidence from synchronized public L50…"}</p> : null}
        </div>
      </section> : null}
      <footer>PUBLIC L50 · RPI/HIDDEN/QUEUE IDENTITY UNAVAILABLE · ORDER FLOW IS CONTEXT, NOT A STANDALONE SIGNAL</footer>
    </aside>
  );
}
