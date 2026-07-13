"use client";
import { useEffect, useState } from "react";
import type { Analysis, Market, PipelineStage, SetupId } from "@/lib/market";
import { formatPrice, normalizeCandles } from "@/lib/market";
import type { StreamStatus } from "@/hooks/use-bybit-stream";
import { STRATEGY } from "@/lib/strategy-config";
import type { SignalStatus } from "@/lib/signal-store";
export type { SignalStatus } from "@/lib/signal-store";

export type SignalRecord = {
  id: string;
  symbol: string;
  interval: string;
  signal: SetupId;
  score: number;
  price: number;
  stop: number;
  target: number;
  direction: "LONG" | "SHORT";
  riskReward: number;
  expiryTime: number;
  invalidationCondition: string;
  createdAt: number;
  candleTime: number;
  status: SignalStatus;
  reasons: string[];
  strategyVersion: string;
  parameterVersion: string;
  validationStatus: string;
  validationCheckedAt: number;
};

type ScannerPayload = {
  generatedAt: number;
  diagnostics: Record<string, number>;
  rows: Array<{ symbol: string; interval: string; price?: number; regime?: string; lower?: number; upper?: number; candidate: { setup: SetupId; direction: "LONG" | "SHORT"; accepted: boolean; score: number; rejectionReasons: string[] } | null; validationStatus?: string; liveAllowed: boolean; closedThrough?: number; error?: string | null }>;
};

export function ScannerView({ onOpen }: { onOpen: () => void }) {
  const [payload, setPayload] = useState<ScannerPayload | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/scanner?intervals=5,15,60", { signal: controller.signal })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Scanner unavailable");
        return body as ScannerPayload;
      })
      .then((body) => { setPayload(body); setError(""); })
      .catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Scanner unavailable"); });
    return () => controller.abort();
  }, [refresh]);
  return (
    <section className="feature-view">
      <div className="view-heading"><div><small>MULTI-MARKET SCANNER</small><h2>Liquidity opportunities</h2><p>8 Bybit USDT perpetuals × 5m / 15m / 1h. A candidate is not live-eligible until cached profitability evidence passes.</p></div><div><button onClick={() => setRefresh((value) => value + 1)}>REFRESH</button> <button onClick={onOpen}>OPEN CHART</button></div></div>
      {payload && <div className="stat-grid stat-grid-extended">{Object.entries(payload.diagnostics).map(([name, value]) => <div className="stat-card" key={name}><small>{name.replace(/([A-Z])/g, " $1").toUpperCase()}</small><b>{value}</b></div>)}</div>}
      <div className="data-table">
        <div className="table-row table-head"><span>MARKET / TF</span><span>PRICE</span><span>REGIME*</span><span>LOWER LIQ*</span><span>UPPER LIQ*</span><span>SCENARIO / VALIDATION*</span><span>STATUS*</span></div>
        {payload?.rows.length ? payload.rows.map((row) => <div className="table-row" key={`${row.symbol}:${row.interval}`} title={row.candidate?.rejectionReasons.join(" · ") || row.error || "No supported formation on the latest closed candle"}>
          <strong>{row.symbol} · {row.interval}m</strong><b>{row.price ? formatPrice(row.price) : "—"}</b><span>{row.regime ?? "DATA UNAVAILABLE"}</span><span>{row.lower ? formatPrice(row.lower) : "—"}</span><span>{row.upper ? formatPrice(row.upper) : "—"}</span><em>{row.candidate?.setup ?? "NO CANDIDATE"} · {row.validationStatus ?? "NOT VALIDATED"}</em><strong className={row.liveAllowed ? "green" : "purple"}>{row.error ? "DATA ERROR" : row.liveAllowed ? "ELIGIBLE" : "FILTERED"}</strong>
        </div>) : <EmptyState text={error || "Scanning validated Bybit closed candles…"} />}
      </div>
      <p className="method-note">* Calculated from closed candles; order book, OI, funding and trade flow are context, not fabricated inputs. Score is not a calibrated probability.</p>
    </section>
  );
}

export function SignalsView({ records }: { records: SignalRecord[] }) {
  return (
    <section className="feature-view">
      <div className="view-heading"><div><small>SIGNAL JOURNAL</small><h2>Confirmed scenario history</h2><p>Persisted in the browser for this MVP; each record includes immutable strategy metadata and source candle.</p></div><span className="count-badge">{records.length} RECORDS</span></div>
      <div className="data-table">
        <div className="table-row signal-grid table-head"><span>TIME</span><span>MARKET</span><span>SETUP</span><span>ENTRY / RISK</span><span>STATUS</span></div>
        {records.length ? records.map((record) => <div className="table-row signal-grid" key={record.id}>
          <span>{new Date(record.createdAt).toLocaleString("ru-RU")}</span><strong>{record.symbol} · {record.interval}m</strong><em title={`${record.direction} · ${record.reasons.join(" · ")} · ${record.invalidationCondition}`}>{record.signal}</em>
          <b>{formatPrice(record.price)} / {formatPrice(record.stop)} · {record.riskReward.toFixed(1)}R</b><strong className={record.status === "CONFIRMED" || record.status === "ACTIVE" || record.status === "TARGET_REACHED" ? "green" : "purple"}>{record.status}</strong>
        </div>) : <EmptyState text="No scenario has passed every quality gate on a closed candle." />}
      </div>
    </section>
  );
}

export function DiagnosticsView({ analysis }: { analysis: Analysis | null }) {
  const stages = analysis?.diagnostics ?? [];
  return (
    <section className="feature-view">
      <div className="view-heading"><div><small>CANDIDATE PIPELINE</small><h2>Why a scenario passed or failed</h2><p>Every gate is explicit. Thresholds are versioned and are not lowered to manufacture signals.</p></div><span className="count-badge">v{STRATEGY.version}</span></div>
      <div className="diagnostic-list">{stages.length ? stages.map((stage) => <DiagnosticRow key={stage.stage} item={stage} />) : <EmptyState text="Diagnostics require enough closed candles." />}</div>
      {analysis?.candidate && <div className="diagnostic-summary"><div><small>ENTRY</small><b>{formatPrice(analysis.candidate.entry)}</b></div><div><small>STOP</small><b>{formatPrice(analysis.candidate.stop)}</b></div><div><small>TARGET</small><b>{formatPrice(analysis.candidate.target)}</b></div><div><small>R/R</small><b>{analysis.candidate.riskReward.toFixed(2)}R</b></div></div>}
    </section>
  );
}

export function DataHealthView({ market, streamStatus }: { market: Market | null; streamStatus: StreamStatus }) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const initial = window.setTimeout(() => setNow(Date.now()), 0);
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, []);
  const entries = Object.entries(market?.health ?? {});
  const normalized = market ? normalizeCandles(market.klines, market.interval, market.receivedAt, false) : null;
  const closed = market ? normalizeCandles(market.klines, market.interval, market.receivedAt, true).candles : [];
  const derived = market ? [
    ["REST SNAPSHOT DELAY", now ? `${Math.max(0, now - market.receivedAt).toLocaleString()} ms` : "MEASURING", new Date(market.receivedAt).toLocaleString("ru-RU")],
    ["WEBSOCKET", streamStatus.toUpperCase(), "New signals pause when stale or disconnected"],
    ["LAST CLOSED CANDLE", closed.at(-1) ? new Date(closed.at(-1)!.t).toLocaleString("ru-RU") : "UNAVAILABLE", `${closed.length} validated closed rows`],
    ["CANDLE CONTINUITY", `${normalized?.gaps ?? 0} gaps`, `${normalized?.duplicates ?? 0} duplicates · ${normalized?.invalid ?? 0} invalid · ${normalized?.openCandles ?? 0} open`],
    ["HISTORY PAGINATION", "ON DEMAND", "Initial 900 · page 1,000 · client cap 5,000"],
    ["VALIDATION CACHE", "VERSIONED", "Symbol + timeframe + candle count + strategy + parameters · 5 min TTL"],
  ] : [];
  return (
    <section className="feature-view">
      <div className="view-heading"><div><small>DATA HEALTH</small><h2>Bybit source freshness</h2><p>Critical candle or ticker failures pause new scenarios; optional sources degrade gracefully.</p></div><span className={`verdict verdict-${market?.status === "live" ? "pass" : "reject"}`}>{market?.status?.toUpperCase() ?? "LOADING"}</span></div>
      <div className="health-grid">{entries.length ? entries.map(([name, item]) => <div className="health-card" key={name}><small>{name.replace(/([A-Z])/g, " $1").toUpperCase()}</small><b className={item.status === "live" ? "green" : "red"}>{item.status.toUpperCase()}</b><span>{item.updatedAt ? new Date(item.updatedAt).toLocaleTimeString("ru-RU") : "never"}</span><p>{item.message ?? "Validated"}</p></div>) : <EmptyState text="No validated source health report is available." />}</div>
      {derived.length ? <div className="health-grid">{derived.map(([name, value, detail]) => <div className="health-card" key={name}><small>{name}</small><b>{value}</b><p>{detail}</p></div>)}</div> : null}
      {market?.degraded.length ? <p className="method-note">Degraded sources: {market.degraded.join(", ")}</p> : null}
    </section>
  );
}

function DiagnosticRow({ item }: { item: PipelineStage }) {
  return <div className="diagnostic-row"><span className={item.passed ? "gate-pass" : "gate-fail"}>{item.passed ? "PASS" : "FAIL"}</span><strong>{item.stage}</strong><p>{item.reason}</p></div>;
}

function EmptyState({ text }: { text: string }) {
  return <div className="empty-state"><i>◇</i><p>{text}</p></div>;
}
