"use client";

import { useEffect, useMemo, useState } from "react";
import { compact, formatPrice } from "@/lib/market";
import { filterPerpetualInstruments, type PerpetualInstrument } from "@/lib/perpetual-instruments";

type MarketSelectorProps = {
  symbol: string;
  instruments: PerpetualInstrument[];
  loading: boolean;
  error: string;
  locale: "en" | "ru";
  onSelect: (symbol: string) => void;
};

const FAVORITES_KEY = "axiom-flow:favorite-markets:v1";

export function MarketSelector({ symbol, instruments, loading, error, locale, onSelect }: MarketSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [settlement, setSettlement] = useState<"ALL" | "USDT" | "USDC">("ALL");
  const [favorites, setFavorites] = useState<string[]>(() => {
    if (typeof window === "undefined") return ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
    try { const value = JSON.parse(window.localStorage.getItem(FAVORITES_KEY) || "[]"); return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; }
    catch { return []; }
  });
  const current = instruments.find((item) => item.symbol === symbol);
  const filtered = useMemo(() => filterPerpetualInstruments(instruments, query, settlement), [instruments, query, settlement]);
  const sorted = useMemo(() => [...filtered].sort((a, b) => Number(favorites.includes(b.symbol)) - Number(favorites.includes(a.symbol)) || b.turnover24h - a.turnover24h), [favorites, filtered]);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);

  const toggleFavorite = (market: string) => setFavorites((currentFavorites) => {
    const next = currentFavorites.includes(market) ? currentFavorites.filter((item) => item !== market) : [...currentFavorites, market];
    try { window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(next)); } catch { /* optional preference */ }
    return next;
  });
  const select = (next: string) => { onSelect(next); setOpen(false); setQuery(""); };

  return (
    <>
      <button type="button" className="market-selector-trigger" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <span><strong>{current?.baseCoin ?? symbol.replace(/USDT$|USDC$|PERP$/, "")}</strong><small>/ {current?.quoteCoin ?? (symbol.endsWith("USDC") || symbol.endsWith("PERP") ? "USDC" : "USDT")} · PERPETUAL</small></span>
        <i aria-hidden="true">⌄</i>
      </button>
      {open && <div className="market-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
        <section className="market-dialog" role="dialog" aria-modal="true" aria-label={locale === "ru" ? "Выбор бессрочного контракта" : "Select perpetual contract"}>
          <header><div><b>{locale === "ru" ? "РЫНКИ BYBIT PERPETUAL" : "BYBIT PERPETUAL MARKETS"}</b><span>{instruments.length} {locale === "ru" ? "активных контрактов" : "active contracts"}</span></div><button type="button" onClick={() => setOpen(false)} aria-label="Close">×</button></header>
          <div className="market-search-row">
            <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder={locale === "ru" ? "Поиск BTC, ETH, PEPE…" : "Search BTC, ETH, PEPE…"} aria-label="Search markets" />
            <div>{(["ALL", "USDT", "USDC"] as const).map((item) => <button type="button" key={item} className={settlement === item ? "active" : ""} onClick={() => setSettlement(item)}>{item}</button>)}</div>
          </div>
          <div className="market-table-head"><span>★</span><span>{locale === "ru" ? "КОНТРАКТ" : "CONTRACT"}</span><span>{locale === "ru" ? "ЦЕНА" : "PRICE"}</span><span>24H</span><span>{locale === "ru" ? "ОБОРОТ" : "TURNOVER"}</span></div>
          <div className="market-list">
            {loading && !instruments.length ? <p>{locale === "ru" ? "Загрузка рынков Bybit…" : "Loading Bybit markets…"}</p> : error && !instruments.length ? <p className="market-list-error">{error}</p> : sorted.map((item) => (
              <div className={`market-row ${item.symbol === symbol ? "selected" : ""}`} key={item.symbol}>
                <button type="button" className={favorites.includes(item.symbol) ? "favorite active" : "favorite"} onClick={() => toggleFavorite(item.symbol)} aria-label={`${favorites.includes(item.symbol) ? "Remove" : "Add"} ${item.symbol} favorite`}>★</button>
                <button type="button" className="market-name" onClick={() => select(item.symbol)}><b>{item.baseCoin}<small>/{item.quoteCoin}</small></b><span>{item.symbol} · {item.maxLeverage ? `${item.maxLeverage}x` : "PERP"}</span></button>
                <button type="button" onClick={() => select(item.symbol)}>{item.lastPrice ? formatPrice(item.lastPrice) : "—"}</button>
                <button type="button" className={item.change24h >= 0 ? "green" : "red"} onClick={() => select(item.symbol)}>{item.change24h >= 0 ? "+" : ""}{item.change24h.toFixed(2)}%</button>
                <button type="button" onClick={() => select(item.symbol)}>${compact(item.turnover24h)}</button>
              </div>
            ))}
            {!loading && !error && instruments.length > 0 && sorted.length === 0 && <p>{locale === "ru" ? "Контракты не найдены" : "No matching contracts"}</p>}
          </div>
          <footer>{locale === "ru" ? "Только активные USDT/USDC linear perpetual-контракты · источник Bybit" : "Active USDT/USDC linear perpetual contracts only · sourced from Bybit"}</footer>
        </section>
      </div>}
    </>
  );
}
