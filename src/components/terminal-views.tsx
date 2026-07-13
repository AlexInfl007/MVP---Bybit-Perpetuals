import type { Analysis, Market, PipelineStage, SetupId } from "@/lib/market";
import { formatPrice } from "@/lib/market";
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
  createdAt: number;
  candleTime: number;
  status: SignalStatus;
  reasons: string[];
  strategyVersion: string;
  parameterVersion: string;
};

export function ScannerView({ market, analysis, onOpen }: { market: Market | null; analysis: Analysis | null; onOpen: () => void }) {
  return (
    <section className="feature-view">
      <div className="view-heading"><div><small>MARKET SCANNER</small><h2>Liquidity opportunities</h2><p>Only validated Bybit values are shown; analytics are explicitly marked.</p></div><button onClick={onOpen}>OPEN CHART</button></div>
      <div className="data-table">
        <div className="table-row table-head"><span>SYMBOL</span><span>PRICE</span><span>REGIME*</span><span>LOWER LIQ*</span><span>UPPER LIQ*</span><span>SCENARIO*</span><span>SCORE*</span></div>
        {market && analysis ? <div className="table-row"><strong>{market.symbol}</strong><b>{formatPrice(Number(market.ticker.lastPrice))}</b><span>{analysis.regime}</span><span>{formatPrice(analysis.lower)}</span><span>{formatPrice(analysis.upper)}</span><em>{analysis.candidate?.setup ?? "NO CANDIDATE"}</em><strong className={analysis.candidate?.accepted ? "green" : "purple"}>{analysis.score}/100</strong></div> : <EmptyState text="Scanner is waiting for validated Bybit market data." />}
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
          <span>{new Date(record.createdAt).toLocaleString("ru-RU")}</span><strong>{record.symbol} · {record.interval}m</strong><em title={record.reasons.join(" · ")}>{record.signal}</em>
          <b>{formatPrice(record.price)} / {formatPrice(record.stop)}</b><strong className={record.status === "CONFIRMED" || record.status === "ACTIVE" ? "green" : "purple"}>{record.status}</strong>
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

export function DataHealthView({ market }: { market: Market | null }) {
  const entries = Object.entries(market?.health ?? {});
  return (
    <section className="feature-view">
      <div className="view-heading"><div><small>DATA HEALTH</small><h2>Bybit source freshness</h2><p>Critical candle or ticker failures pause new scenarios; optional sources degrade gracefully.</p></div><span className={`verdict verdict-${market?.status === "live" ? "pass" : "reject"}`}>{market?.status?.toUpperCase() ?? "LOADING"}</span></div>
      <div className="health-grid">{entries.length ? entries.map(([name, item]) => <div className="health-card" key={name}><small>{name.replace(/([A-Z])/g, " $1").toUpperCase()}</small><b className={item.status === "live" ? "green" : "red"}>{item.status.toUpperCase()}</b><span>{item.updatedAt ? new Date(item.updatedAt).toLocaleTimeString("ru-RU") : "never"}</span><p>{item.message ?? "Validated"}</p></div>) : <EmptyState text="No validated source health report is available." />}</div>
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
