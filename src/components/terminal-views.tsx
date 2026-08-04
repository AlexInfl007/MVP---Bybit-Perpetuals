"use client";
import { useEffect, useState } from "react";
import type { Analysis, Candle, Market, MarketRegime, PipelineStage, SetupId } from "@/lib/market";
import type { ExplanationScoreComponent } from "@/lib/market-explanation";
import { formatPrice } from "@/lib/market";
import type { StreamStatus } from "@/hooks/use-bybit-stream";
import type { OrderBookDiagnostics } from "@/lib/bybit-stream";
import { STRATEGY } from "@/lib/strategy-config";
import type { SignalStatus } from "@/lib/signal-store";
import type { RiskDecision } from "@/lib/risk-engine";
import type { DegradationReport, PaperQualification, PaperTrade } from "@/lib/paper-trading";
import type { StrategyLifecycleDecision, StrategyLifecycleStatus } from "@/lib/strategy-lifecycle";
import type { JournalSyncState } from "@/lib/journal-client";
import { deriveDataHealthRows, formatAge, getMarketSourceTimestamp, type CacheHealthSnapshot } from "@/lib/data-health";
import type { ScannerCandidateRow, ScannerDiagnostics } from "@/lib/scanner-route";
import { calculateHistoricalSignalStats, type HistoricalSignalOpportunity } from "@/lib/historical-signals";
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
  confirmationStatus?: "CONFIRMED" | "UNCONFIRMED";
  rejectionReasons?: string[];
  resolvedAt?: number;
  resolvedPrice?: number;
  reasons: string[];
  strategyVersion: string;
  parameterVersion: string;
  validationStatus: string;
  validationCheckedAt?: number;
  marketRegime: MarketRegime;
  confirmationCandle: Candle;
  dataQuality: number;
  confirmingFactors: string[];
  counterFactors: string[];
  nearestLiquidity: SignalLiquidityReference | null;
  targetLiquidity: SignalLiquidityReference | null;
  scoreComponents: ExplanationScoreComponent[];
  historicalEvidence?: HistoricalSignalEvidence;
  riskDecision?: RiskDecision;
  paperTradeId?: string;
  strategyLifecycleStatus?: StrategyLifecycleStatus;
};

export type RiskAccountDraft = {
  equity: string;
  peakEquity: string;
  availableMargin: string;
  leverage: string;
  maintenanceMarginPercent: string;
  dailyPnl: string;
  weeklyPnl: string;
  consecutiveLosses: string;
  lastLossAt: string;
  observedSlippageBps: string;
};

type SignalLiquidityReference = { type: string; price: number; timeframe: string; status: string; timestamp: number; reason: string };
type MetricEvidence = { trades: number; winRate: number; expectancyR: number; profitFactor: number; netR: number; maxDrawdownR: number; averageWinR: number; averageLossR: number; expectancyCiLow: number; expectancyCiHigh: number };
type HistoricalSignalEvidence = {
  candles: number;
  periodFrom: number;
  periodTo: number;
  calculatedAt: number;
  train: MetricEvidence;
  validation: MetricEvidence;
  untouchedTest: MetricEvidence;
  walkForward: Array<{ from: number; to: number; trades: number; expectancyR: number; profitFactor: number }>;
  averageRiskReward: number;
  assumptions: { feeBpsPerSide: number; slippageBpsPerSide: number; spreadBpsPerSide: number; fundingIncluded: boolean; fundingDataComplete: boolean; fundingRates: number; fundingRatePages: number; fundingMarkPricePages: number; fundingPriceModel: string; terminalPositionPolicy: string };
  bySetup: Record<string, MetricEvidence>;
  byRegime: Record<string, MetricEvidence>;
  byDirection: Record<string, MetricEvidence>;
};

type ScannerPayload = {
  generatedAt: number;
  scannerVersion: string;
  diagnostics: ScannerDiagnostics;
  rows: ScannerCandidateRow[];
};

export function ScannerView({ onOpen, locale = "en" }: { onOpen: () => void; locale?: "en" | "ru" }) {
  const ru = locale === "ru";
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
      <div className="view-heading"><div><small>{ru ? "СКАНЕР РЫНКОВ" : "MULTI-MARKET SCANNER"} · {payload?.scannerVersion ?? "LOADING"}</small><h2>{ru ? "Объяснимые возможности" : "Explainable opportunities"}</h2><p>{ru ? "8 бессрочных контрактов Bybit USDT × 5м / 15м / 1ч. Данные, закрытая свеча, MTF и статистика стратегии проверяются отдельно." : "8 Bybit USDT perpetuals × 5m / 15m / 1h. Data, closed-candle formation, MTF confirmation and setup-specific evidence are separate fail-closed states."}</p></div><div><button type="button" onClick={() => setRefresh((value) => value + 1)}>{ru ? "ОБНОВИТЬ" : "REFRESH"}</button> <button type="button" onClick={onOpen}>{ru ? "ОТКРЫТЬ ГРАФИК" : "OPEN CHART"}</button></div></div>
      {error && <p className="scanner-error" role="alert">{error}</p>}
      {payload && <div className="stat-grid stat-grid-extended">{Object.entries(payload.diagnostics).map(([name, value]) => <div className="stat-card" key={name}><small>{name.replace(/([A-Z])/g, " $1").toUpperCase()}</small><b>{value}</b></div>)}</div>}
      <div className="data-table">
        <div className="table-row table-head scanner-table-row"><span>{ru ? "РЫНОК / ТФ" : "MARKET / TF"}</span><span>{ru ? "ЦЕНА" : "PRICE"}</span><span>{ru ? "ДАННЫЕ*" : "DATA*"}</span><span>{ru ? "РЕЖИМ*" : "REGIME*"}</span><span>{ru ? "ДИАПАЗОН*" : "RANGE*"}</span><span>{ru ? "СЕТАП / ДАННЫЕ*" : "SETUP / EVIDENCE*"}</span><span>{ru ? "РЕЗУЛЬТАТ*" : "OUTCOME*"}</span></div>
        {payload?.rows.length ? payload.rows.map((row) => <div className="table-row scanner-table-row" key={`${row.symbol}:${row.interval}`} aria-label={`${row.symbol} ${row.interval} minute scanner result`}>
          <strong>{row.symbol} · {row.interval}m</strong>
          <b>{row.price !== undefined ? formatPrice(row.price) : "—"}</b>
          <span className={`scanner-data scanner-data-${(row.dataStatus ?? "UNAVAILABLE").toLowerCase()}`}>{row.dataStatus ?? "UNAVAILABLE"}<small>{row.closedThrough ? `closed ${formatAge(Math.max(0, payload.generatedAt - row.closedThrough))} ago` : "no closed timestamp"}</small></span>
          <span>{row.regime ?? "UNAVAILABLE"}</span>
          <span>{row.lower !== undefined && row.upper !== undefined ? `${formatPrice(row.lower)} — ${formatPrice(row.upper)}` : "—"}</span>
          <em className="scanner-evidence">
            <b>{row.candidate?.family ?? row.candidate?.setup ?? "NO VALID SETUP"} · {row.formationStatus ?? "DATA_UNAVAILABLE"}</b>
            <span>MTF {row.mtfStatus ?? "n/a"} · {row.validationStatus ?? "NOT_VALIDATED"} · RISK {row.riskStatus ?? "NOT_EVALUATED"}{row.candidate ? ` · ${row.candidate.riskReward.toFixed(1)}R` : ""}</span>
            <span>{row.historical ? `OOS ${row.historical.trades} · ${row.historical.expectancyR.toFixed(2)}R · PF ${row.historical.profitFactor.toFixed(2)} · DD ${row.historical.maxDrawdownR.toFixed(1)}R · CI ${row.historical.expectancyCiLow.toFixed(2)}…${row.historical.expectancyCiHigh.toFixed(2)}R · ${new Date(row.historical.checkedAt).toLocaleDateString("ru-RU")}` : "No setup-specific historical sample"}</span>
            <small className="scanner-rejections">{row.rejections?.length ? row.rejections.map((item) => `${item.code}: ${item.reason}`).join(" · ") : "All scanner rejection gates passed"}</small>
          </em>
          <strong className={row.liveAllowed ? "green" : row.status === "REJECTED" || row.status === "DATA_UNAVAILABLE" ? "red" : "purple"}>{row.formationStatus ?? "DATA_UNAVAILABLE"}<small>{row.status ?? "DATA_UNAVAILABLE"}</small></strong>
        </div>) : <EmptyState text={error || "Scanning validated Bybit closed candles…"} />}
      </div>
      <p className="method-note">* Calculated from closed candles. Every rejection category is shown in the row; filters are never relaxed to increase signal count. OI remains context unless a versioned strategy explicitly declares it, so weak OI is emitted only for such a strategy. Score is not a calibrated probability. Generated {payload ? new Date(payload.generatedAt).toLocaleString("ru-RU") : "—"}.</p>
    </section>
  );
}

type SignalFilter = "ALL" | "CONFIRMED" | "UNCONFIRMED" | "HISTORICAL";
type ConfirmedSignalRecord = SignalRecord & Required<Pick<SignalRecord, "historicalEvidence" | "riskDecision" | "paperTradeId" | "strategyLifecycleStatus">>;

function confirmedSignal(record: SignalRecord): record is ConfirmedSignalRecord {
  return record.confirmationStatus === "CONFIRMED" || (!record.confirmationStatus && Boolean(record.historicalEvidence && record.riskDecision));
}

export function SignalsView({ records, historicalRecords, locale = "en" }: { records: SignalRecord[]; historicalRecords: HistoricalSignalOpportunity[]; locale?: "en" | "ru" }) {
  const [filter, setFilter] = useState<SignalFilter>("ALL");
  const ru = locale === "ru";
  const dateLocale = ru ? "ru-RU" : "en-US";
  const confirmed = records.filter(confirmedSignal);
  const unconfirmed = records.filter((record) => !confirmedSignal(record));
  const visibleConfirmed = filter === "UNCONFIRMED" || filter === "HISTORICAL" ? [] : confirmed;
  const visibleUnconfirmed = filter === "CONFIRMED" || filter === "HISTORICAL" ? [] : unconfirmed;
  const visibleHistorical = filter === "ALL" || filter === "HISTORICAL" ? historicalRecords : [];
  const outOfSampleRecords = historicalRecords.filter((record) => record.partition === "OUT_OF_SAMPLE");
  const historicalStats = calculateHistoricalSignalStats(outOfSampleRecords);
  return (
    <section className="feature-view">
      <div className="view-heading"><div><small>{ru ? "ЖУРНАЛ СИГНАЛОВ" : "SIGNAL JOURNAL"}</small><h2>{ru ? "История обнаруженных сценариев" : "Detected scenario history"}</h2><p>{ru ? "Live-кандидаты сохраняются сразу, а исторические сигналы оцениваются по неизменяемым входу, стопу, цели и фактическому исходу." : "Live candidates are saved immediately, while historical signals are evaluated against immutable entry, stop, target and realized outcome."}</p></div><span className="count-badge">{records.length + historicalRecords.length} {ru ? "ЗАПИСЕЙ" : "RECORDS"}</span></div>
      <div className="signal-filters" role="group" aria-label={ru ? "Фильтр сигналов" : "Signal filter"}>
        {(["ALL", "CONFIRMED", "UNCONFIRMED", "HISTORICAL"] as const).map((value) => <button type="button" className={filter === value ? "active" : ""} aria-pressed={filter === value} onClick={() => setFilter(value)} key={value}>{value === "ALL" ? (ru ? "ВСЕ" : "ALL") : value === "CONFIRMED" ? (ru ? "ПОДТВЕРЖДЁННЫЕ" : "CONFIRMED") : value === "UNCONFIRMED" ? (ru ? "НЕПОДТВЕРЖДЁННЫЕ" : "UNCONFIRMED") : (ru ? "НА ИСТОРИИ" : "HISTORICAL")} <b>{value === "ALL" ? records.length + historicalRecords.length : value === "CONFIRMED" ? confirmed.length : value === "UNCONFIRMED" ? unconfirmed.length : historicalRecords.length}</b></button>)}
      </div>
      {historicalRecords.length ? <div className="stat-grid historical-signal-stats">
        <div className="stat-card"><small>{ru ? "OOS-СИГНАЛОВ" : "OOS SIGNALS"}</small><b>{historicalStats.total}</b></div>
        <div className="stat-card"><small>{ru ? "ПРИБЫЛЬНЫЕ" : "PROFITABLE"}</small><b className="green">{historicalStats.profitable}</b></div>
        <div className="stat-card"><small>{ru ? "УБЫТОЧНЫЕ" : "UNPROFITABLE"}</small><b className="red">{historicalStats.unprofitable}</b></div>
        <div className="stat-card"><small>{ru ? "ДОЛЯ ПРИБЫЛЬНЫХ" : "WIN RATE"}</small><b>{historicalStats.winRate.toFixed(1)}%</b></div>
        <div className="stat-card"><small>{ru ? "ОЖИДАНИЕ" : "EXPECTANCY"}</small><b className={historicalStats.expectancyR > 0 ? "green" : "red"}>{historicalStats.expectancyR.toFixed(3)}R</b></div>
        <div className="stat-card"><small>{ru ? "ЧИСТЫЙ РЕЗУЛЬТАТ" : "NET RESULT"}</small><b className={historicalStats.netR > 0 ? "green" : "red"}>{historicalStats.netR.toFixed(2)}R</b></div>
        <div className="stat-card"><small>{ru ? "ПРОФИТ-ФАКТОР" : "PROFIT FACTOR"}</small><b>{Number.isFinite(historicalStats.profitFactor) ? historicalStats.profitFactor.toFixed(2) : "∞"}</b></div>
        <div className="stat-card"><small>{ru ? "ВЫХОДЫ ПО ВРЕМЕНИ" : "TIME EXITS"}</small><b>{historicalStats.timeExits}</b></div>
      </div> : null}
      {historicalRecords.length ? <p className="method-note">{ru ? "Статистика рассчитана только по независимой OUT_OF_SAMPLE выборке. TRAIN и VALIDATION видны в журнале, но не улучшают итоговую оценку стратегии." : "Statistics use only the independent OUT_OF_SAMPLE partition. TRAIN and VALIDATION remain visible in the journal but do not improve the strategy score."}</p> : null}
      <div className="signal-cards unconfirmed-signals">{visibleUnconfirmed.map((record) => <article className="signal-card signal-unconfirmed" key={record.id}>
        <header><div><small>{ru ? "НАБЛЮДЕНИЕ" : "OBSERVED"} · {record.direction} · {record.signal}</small><b>{record.symbol} · {record.interval}m</b><span>{record.marketRegime} · {ru ? "обнаружен" : "detected"} {new Date(record.candleTime).toLocaleString(dateLocale)}</span></div><strong className="purple">{ru ? "НЕ ПОДТВЕРЖДЁН" : "UNCONFIRMED"} · {record.status}</strong></header>
        <div className="signal-plan"><Metric label={ru ? "ВХОД" : "ENTRY"} value={formatPrice(record.price)} /><Metric label={ru ? "СТОП" : "STOP"} value={formatPrice(record.stop)} /><Metric label={ru ? "ЦЕЛЬ" : "TARGET"} value={formatPrice(record.target)} /><Metric label={ru ? "РИСК / ДОХОД" : "RISK / REWARD"} value={`${record.riskReward.toFixed(2)}R`} /><Metric label={ru ? "ИСТЕКАЕТ" : "EXPIRES"} value={new Date(record.expiryTime).toLocaleString(dateLocale)} /><Metric label={ru ? "КАЧЕСТВО ДАННЫХ" : "DATA QUALITY"} value={`${record.dataQuality}/100`} /></div>
        <div className="signal-evidence"><div><small>{ru ? "ПОЧЕМУ НЕ ПОДТВЕРЖДЁН" : "WHY UNCONFIRMED"}</small><p className="red">{record.rejectionReasons?.join(" · ") || (ru ? "Ожидаются обязательные проверки." : "Required confirmation gates are pending.")}</p></div><div><small>{ru ? "ИСХОДНЫЙ СИГНАЛ" : "SOURCE SIGNAL"}</small><p>{record.reasons.join(" · ")}</p></div></div>
      </article>)}</div>
      <div className="signal-cards historical-signal-cards">{visibleHistorical.slice(0, 60).map((record) => <article className={`signal-card historical-signal ${record.profitable ? "signal-profit" : "signal-loss"}`} key={record.id}>
        <header><div><small>{ru ? "ИСТОРИЧЕСКИЙ ТЕСТ" : "HISTORICAL TEST"} · {record.partition} · {record.direction}</small><b>{record.symbol} · {record.interval}m · {record.setup}</b><span>{record.regime} · {ru ? "вход" : "entry"} {new Date(record.entryTime).toLocaleString(dateLocale)} · {ru ? "выход" : "exit"} {new Date(record.exitTime).toLocaleString(dateLocale)}</span></div><strong className={record.profitable ? "green" : "red"}>{record.outcome} · {record.resultR >= 0 ? "+" : ""}{record.resultR.toFixed(3)}R</strong></header>
        <div className="signal-plan"><Metric label={ru ? "ВХОД" : "ENTRY"} value={formatPrice(record.entry)} /><Metric label={ru ? "СТОП" : "STOP"} value={formatPrice(record.stop)} /><Metric label={ru ? "ЦЕЛЬ" : "TARGET"} value={formatPrice(record.target)} /><Metric label={ru ? "РЕЗУЛЬТАТ" : "RESULT"} value={`${record.resultR >= 0 ? "+" : ""}${record.resultR.toFixed(3)}R`} /><Metric label={ru ? "ИЗДЕРЖКИ" : "COSTS"} value={`${(record.executionCostR + record.fundingCostR).toFixed(3)}R`} /><Metric label={ru ? "СВЕЧЕЙ В СДЕЛКЕ" : "HOLDING CANDLES"} value={String(record.holdingCandles)} /></div>
      </article>)}</div>
      <div className="signal-cards">{visibleConfirmed.length ? visibleConfirmed.map((record) => <article className="signal-card signal-confirmed" key={record.id}>
        <header><div><small>{ru ? "ПОДТВЕРЖДЁН" : "CONFIRMED"} · {record.direction} · {record.signal}</small><b>{record.symbol} · {record.interval}m</b><span>{record.marketRegime} · {ru ? "подтверждён" : "confirmed"} {new Date(record.candleTime).toLocaleString(dateLocale)}{record.resolvedAt ? ` · ${ru ? "завершён" : "resolved"} ${new Date(record.resolvedAt).toLocaleString(dateLocale)}` : ""}</span></div><strong className={record.status === "CONFIRMED" || record.status === "ACTIVE" || record.status === "TARGET_REACHED" ? "green" : "purple"}>{record.strategyLifecycleStatus} · {record.status}</strong></header>
        <div className="signal-plan"><Metric label={ru ? "ВХОД" : "ENTRY"} value={formatPrice(record.price)} /><Metric label={ru ? "СТОП" : "STOP"} value={formatPrice(record.stop)} /><Metric label={ru ? "ЦЕЛЬ" : "TARGET"} value={formatPrice(record.target)} /><Metric label={ru ? "РИСК / ДОХОД" : "RISK / REWARD"} value={`${record.riskReward.toFixed(2)}R`} /><Metric label={ru ? "ИСТЕКАЕТ" : "EXPIRES"} value={new Date(record.expiryTime).toLocaleString(dateLocale)} /><Metric label={ru ? "КАЧЕСТВО ДАННЫХ" : "DATA QUALITY"} value={`${record.dataQuality}/100`} /></div>
        <div className="signal-evidence"><div><small>CONFIRMATION / INVALIDATION</small><p>{record.confirmingFactors.join(" · ")}</p><p className="red">{record.counterFactors.join(" · ") || "No material counter-factor at confirmation"}</p><p>{record.invalidationCondition}</p></div><div><small>LIQUIDITY REFERENCES</small><p>Nearest: {formatLiquidity(record.nearestLiquidity)}</p><p>Target: {formatLiquidity(record.targetLiquidity)}</p></div></div>
        <div className="signal-plan historical"><Metric label="MONETARY RISK" value={record.riskDecision.calculations.monetaryRisk.toFixed(2)} /><Metric label="POSITION SIZE" value={record.riskDecision.calculations.positionSize.toFixed(6)} /><Metric label="MARGIN" value={record.riskDecision.calculations.marginRequired.toFixed(2)} /><Metric label="NET R/R" value={`${record.riskDecision.calculations.netRiskReward.toFixed(2)}R`} /><Metric label="LIQUIDATION" value={formatPrice(record.riskDecision.calculations.liquidationPrice)} /><Metric label="TOTAL OPEN RISK" value={`${record.riskDecision.calculations.totalOpenRiskPercent.toFixed(2)}%`} /></div>
        <div className="signal-plan historical"><Metric label="OOS SAMPLE" value={String(record.historicalEvidence.untouchedTest.trades)} /><Metric label="OOS EXPECTANCY" value={`${record.historicalEvidence.untouchedTest.expectancyR.toFixed(3)}R`} /><Metric label="PROFIT FACTOR" value={record.historicalEvidence.untouchedTest.profitFactor.toFixed(2)} /><Metric label="MAX DRAWDOWN" value={`${record.historicalEvidence.untouchedTest.maxDrawdownR.toFixed(2)}R`} /><Metric label="95% CI" value={`${record.historicalEvidence.untouchedTest.expectancyCiLow.toFixed(2)}…${record.historicalEvidence.untouchedTest.expectancyCiHigh.toFixed(2)}R`} /><Metric label="LAST BACKTEST" value={new Date(record.historicalEvidence.calculatedAt).toLocaleString("ru-RU")} /></div>
        <details><summary>Immutable evidence snapshot</summary><p>Paper trade {record.paperTradeId}. Confirmation OHLCV: O {formatPrice(record.confirmationCandle.o)} H {formatPrice(record.confirmationCandle.h)} L {formatPrice(record.confirmationCandle.l)} C {formatPrice(record.confirmationCandle.c)} V {record.confirmationCandle.v.toLocaleString()}</p><p>Train {record.historicalEvidence.train.trades} / {record.historicalEvidence.train.expectancyR.toFixed(2)}R · Validation {record.historicalEvidence.validation.trades} / {record.historicalEvidence.validation.expectancyR.toFixed(2)}R · Test {record.historicalEvidence.untouchedTest.trades} / {record.historicalEvidence.untouchedTest.expectancyR.toFixed(2)}R · Average planned R/R {record.historicalEvidence.averageRiskReward.toFixed(2)}R</p><p>Directions: {formatBreakdown(record.historicalEvidence.byDirection)} · Regimes: {formatBreakdown(record.historicalEvidence.byRegime)} · Setups: {formatBreakdown(record.historicalEvidence.bySetup)}</p><p>Score: {record.score}/100 · {record.scoreComponents.map((component) => `${component.component} ${component.score.toFixed(0)}`).join(" · ")}</p><p>Costs per side: {record.historicalEvidence.assumptions.feeBpsPerSide} bps fee + {record.historicalEvidence.assumptions.slippageBpsPerSide} bps slippage + {record.historicalEvidence.assumptions.spreadBpsPerSide} bps spread. Funding included: {String(record.historicalEvidence.assumptions.fundingIncluded)}.</p><p>Strategy v{record.strategyVersion} · parameters {record.parameterVersion} · validation {record.validationStatus}</p></details>
      </article>) : !visibleUnconfirmed.length ? <EmptyState text={ru ? "В выбранной категории сигналов пока нет." : "There are no signals in the selected category yet."} /> : null}</div>
    </section>
  );
}

export function PaperTradingView({ trades, lifecycle, degradation, qualification, persistence, locale = "en" }: { trades: PaperTrade[]; lifecycle: StrategyLifecycleDecision | null; degradation: DegradationReport | null; qualification: PaperQualification | null; persistence: JournalSyncState; locale?: "en" | "ru" }) {
  const metrics = degradation?.metrics;
  const ru = locale === "ru";
  return <section className="feature-view">
    <div className="view-heading"><div><small>{ru ? "СИМУЛЯЦИЯ / ДЕГРАДАЦИЯ" : "PAPER TRADING / DEGRADATION"}</small><h2>{ru ? "Наблюдаемый жизненный цикл исполнения" : "Observed execution lifecycle"}</h2><p>{ru ? "Реальные публичные bid/ask, неизменяемые планы, комиссии и фандинг. Ордера не отправляются." : "Real public bid/ask observations, immutable plans, fees, funding and paper-vs-OOS differences. No orders are sent."}</p></div><span className={`verdict verdict-${lifecycle?.status === "LIMITED_LIVE" ? "pass" : lifecycle?.status === "PAUSED" || lifecycle?.status === "PAPER_FAILED" ? "reject" : "fail"}`}>{lifecycle?.status ?? (ru ? "НЕТ АКТИВНОГО СЕТАПА" : "NO ACTIVE SETUP")}</span></div>
    <div className="stat-grid stat-grid-extended"><div className="stat-card"><small>PAPER SIGNALS</small><b>{metrics?.signals ?? trades.length}</b></div><div className="stat-card"><small>COMPLETED</small><b>{metrics?.completedTrades ?? trades.filter((trade) => trade.status !== "OPEN").length}</b></div><div className="stat-card"><small>ROLLING EXPECTANCY</small><b>{degradation ? `${degradation.rolling.expectancyR.toFixed(3)}R` : "—"}</b></div><div className="stat-card"><small>ROLLING PF</small><b>{degradation ? formatFinite(degradation.rolling.profitFactor) : "—"}</b></div><div className="stat-card"><small>ROLLING WIN RATE</small><b>{degradation ? `${(degradation.rolling.winRate * 100).toFixed(1)}%` : "—"}</b></div><div className="stat-card"><small>ROLLING DRAWDOWN</small><b>{degradation ? `${degradation.rolling.maxDrawdownR.toFixed(2)}R` : "—"}</b></div><div className="stat-card"><small>ROLLING SLIPPAGE</small><b>{degradation ? `${degradation.rolling.averageSlippageBps.toFixed(2)} bps` : "—"}</b></div><div className="stat-card"><small>SIGNAL FREQUENCY</small><b>{metrics ? `${metrics.signalFrequencyPerDay.toFixed(2)}/day` : "—"}</b></div><div className="stat-card"><small>PAPER VS OOS</small><b>{metrics ? `${metrics.paperVsBacktestR.toFixed(3)}R` : "—"}</b></div><div className="stat-card"><small>FEATURE DRIFT</small><b>{degradation?.featureDriftScore === null || !degradation ? "INSUFFICIENT SAMPLE" : degradation.featureDriftScore.toFixed(3)}</b></div><div className="stat-card"><small>REGIME COVERAGE</small><b>{degradation ? degradation.regimeCovered ? "COVERED" : "UNCOVERED" : "—"}</b></div><div className="stat-card"><small>MONITOR STATUS</small><b>{degradation?.status ?? "NO EVIDENCE"}</b></div></div>
    <p aria-live="polite" className={`method-note ${persistence.status === "error" || persistence.status === "local-only" ? "red" : ""}`}>Persistence: {persistence.status.toUpperCase()} · {persistence.backend} · {persistence.message}{persistence.lastSyncedAt ? ` · ${new Date(persistence.lastSyncedAt).toLocaleString("ru-RU")}` : ""}</p>
    {lifecycle?.reasons.length ? <p className="method-note">Lifecycle: {lifecycle.reasons.join(" · ")}</p> : null}
    {degradation?.reasons.length ? <p className="method-note red">Degradation: {degradation.reasons.join(" · ")}</p> : null}
    {qualification ? <div className="diagnostic-list">{qualification.gates.map((gate) => <DiagnosticRow key={gate.gate} item={{ stage: gate.gate, passed: gate.passed, reason: gate.reason }} />)}</div> : null}
    <div className="signal-cards">{trades.length ? trades.map((trade) => <article className="signal-card" key={trade.id}><header><div><small>{trade.direction} · {trade.setup}</small><b>{trade.symbol} · {trade.interval}m</b><span>signal {new Date(trade.signalTime).toLocaleString("ru-RU")} · observed {new Date(trade.observedAt).toLocaleString("ru-RU")}</span></div><strong className={trade.resultR !== null && trade.resultR > 0 ? "green" : trade.status === "OPEN" ? "purple" : "red"}>{trade.status}</strong></header><div className="signal-plan"><Metric label="AVAILABLE PRICE" value={formatPrice(trade.availablePriceAfterSignal)} /><Metric label="PAPER FILL" value={formatPrice(trade.fillPrice)} /><Metric label="SPREAD" value={`${trade.spreadBps.toFixed(2)} bps`} /><Metric label="LATENCY" value={`${trade.entryLatencyMs} ms`} /><Metric label="SLIPPAGE" value={`${trade.entrySlippageBps.toFixed(2)} bps`} /><Metric label="FUNDING" value={trade.fundingCost.toFixed(4)} /></div><div className="signal-plan historical"><Metric label="PLAN E/S/T" value={`${formatPrice(trade.immutablePlan.entry)} / ${formatPrice(trade.immutablePlan.stop)} / ${formatPrice(trade.immutablePlan.target)}`} /><Metric label="FEES" value={(trade.entryFee + trade.exitFee).toFixed(4)} /><Metric label="NET PNL" value={trade.netPnl === null ? "OPEN" : trade.netPnl.toFixed(4)} /><Metric label="RESULT" value={trade.resultR === null ? "OPEN" : `${trade.resultR.toFixed(3)}R`} /><Metric label="VS BACKTEST" value={trade.paperVsBacktestR === null ? "OPEN" : `${trade.paperVsBacktestR.toFixed(3)}R`} /><Metric label="FUNDING COVERAGE" value={trade.fundingCoverageComplete ? "COMPLETE" : "INCOMPLETE"} /><Metric label="PAPER VERSION" value={trade.paperVersion} /></div></article>) : <EmptyState text="No setup has passed Profitability Filter and Risk Engine to start paper observation." />}</div>
    <p className="method-note">localStorage is retained as an immediate offline fallback. Shared server persistence is used when configured; no synthetic fills are created for unobserved intervals.</p>
  </section>;
}

function formatFinite(value: number) { return Number.isFinite(value) ? value.toFixed(2) : "∞"; }

function localizedRiskGate(gate: RiskDecision["gates"][number], ru: boolean) {
  if (!ru) return { stage: gate.gate, reason: gate.reason };
  const labels: Record<string, string> = {
    "account-input": "Данные счёта",
    leverage: "Кредитное плечо",
    "execution-plan": "Вход, стоп и цель",
    "profitability-filter": "Статистика стратегии",
    "data-quality": "Качество рыночных данных",
    "execution-quality": "Качество исполнения",
    "risk-per-trade": "Риск на одну сделку",
    "total-open-risk": "Общий открытый риск",
    "simultaneous-positions": "Количество позиций",
    "symbol-exposure": "Нагрузка по этой монете",
    "directional-exposure": "Нагрузка в одном направлении",
    "correlated-exposure": "Нагрузка связанных активов",
    "daily-loss": "Дневной лимит убытка",
    "weekly-loss": "Недельный лимит убытка",
    "maximum-drawdown": "Максимальная просадка",
    "loss-cooldown": "Пауза после серии убытков",
    margin: "Доступная маржа",
    "liquidation-distance": "Стоп до ликвидации",
    "net-risk-reward": "Доходность к риску после издержек",
  };
  const numericReason = gate.reason
    .replace("maximum; leverage never increases allowed risk", "максимум; плечо не увеличивает допустимый риск")
    .replace("bps observed slippage /", "б.п. проскальзывание /")
    .replace("bps maximum", "б.п. максимум")
    .replace("positions including candidate", "позиций вместе с новой")
    .replace("required /", "требуется /")
    .replace("available", "доступно")
    .replace("maximum", "максимум")
    .replace("limit", "лимит")
    .replace("minimum after costs", "минимум после издержек");
  const staticReasons: Record<string, [string, string]> = {
    "account-input": ["Данные счёта и открытых позиций заполнены корректно", "Заполните корректно капитал, маржу, результаты и серию убытков"],
    "execution-plan": ["Вход, стоп и цель образуют корректный план сделки", "На графике пока нет корректного входа, стопа или цели"],
    "profitability-filter": ["Сценарий прошёл независимую проверку статистики", "Сценарий не прошёл проверку статистики прибыльности"],
    "data-quality": ["Критические рыночные данные актуальны", "Критические рыночные данные устарели, неполны или недоступны"],
  };
  const staticReason = staticReasons[gate.gate];
  return { stage: labels[gate.gate] ?? gate.gate, reason: staticReason ? staticReason[gate.passed ? 0 : 1] : numericReason };
}

export function RiskView({ draft, onChange, decision, locale = "en" }: { draft: RiskAccountDraft; onChange: (field: keyof RiskAccountDraft, value: string) => void; decision: RiskDecision | null; locale?: "en" | "ru" }) {
  const ru = locale === "ru";
  type RiskField = {
    key: keyof RiskAccountDraft;
    label: string;
    source: string;
    hint: string;
    placeholder: string;
    unit: string;
    step?: string;
    min?: string;
    max?: string;
  };
  const groups: Array<{ title: string; description: string; fields: RiskField[] }> = [
    {
      title: ru ? "1. Состояние счёта" : "1. Account state",
      description: ru ? "Перепишите текущие значения из раздела Активы → Единый торговый аккаунт Bybit." : "Copy the current values from Bybit Assets → Unified Trading Account.",
      fields: [
        { key: "equity", label: ru ? "Текущий капитал" : "Current equity", source: ru ? "Bybit: Total Equity" : "Bybit: Total Equity", hint: ru ? "Полная текущая стоимость счёта с учётом открытых позиций." : "Current total account value including open positions.", placeholder: "10 000", unit: "USDT", step: "0.01", min: "0.01" },
        { key: "peakEquity", label: ru ? "Максимум капитала" : "Peak equity", source: ru ? "Ваш максимум за всё время" : "Your all-time account high", hint: ru ? "Наибольшее значение капитала, которого достигал этот счёт. Не может быть ниже текущего капитала." : "Highest equity this account has reached. It cannot be below current equity.", placeholder: "10 500", unit: "USDT", step: "0.01", min: "0.01" },
        { key: "availableMargin", label: ru ? "Доступно для новых позиций" : "Available margin", source: ru ? "Bybit: Available Balance" : "Bybit: Available Balance", hint: ru ? "Свободные средства, которые биржа разрешает использовать для новой позиции." : "Free funds the exchange permits for a new position.", placeholder: "8 200", unit: "USDT", step: "0.01", min: "0" },
      ],
    },
    {
      title: ru ? "2. Параметры позиции" : "2. Position settings",
      description: ru ? "Укажите настройки выбранного инструмента и фактическое качество исполнения ордеров." : "Enter the selected instrument settings and actual execution quality.",
      fields: [
        { key: "leverage", label: ru ? "Кредитное плечо" : "Leverage", source: ru ? "Bybit: плечо выбранной монеты" : "Bybit: selected symbol leverage", hint: ru ? "Например, при плече 3× введите 3. Модуль допускает не более 5×." : "For 3× leverage enter 3. The risk module permits no more than 5×.", placeholder: "3", unit: "×", step: "0.1", min: "1", max: "5" },
        { key: "maintenanceMarginPercent", label: ru ? "Поддерживающая маржа" : "Maintenance margin", source: ru ? "Bybit: позиция → MMR" : "Bybit position details: MMR", hint: ru ? "Введите именно процент. Если биржа показывает 0,5%, введите 0,5, а не 0,005." : "Enter the displayed percentage. If Bybit shows 0.5%, enter 0.5, not 0.005.", placeholder: "0,5", unit: "%", step: "0.01", min: "0", max: "99.99" },
        { key: "observedSlippageBps", label: ru ? "Среднее проскальзывание" : "Observed slippage", source: ru ? "По последним исполненным ордерам" : "From recent filled orders", hint: ru ? "Разница между ожидаемой и фактической ценой. 1 б.п. = 0,01%. Для 0,03% введите 3." : "Difference between expected and fill price. 1 bp = 0.01%. For 0.03% enter 3.", placeholder: "2", unit: ru ? "б.п." : "bp", step: "0.01", min: "0" },
      ],
    },
    {
      title: ru ? "3. Результаты и серия убытков" : "3. P&L and loss streak",
      description: ru ? "Прибыль вводите со знаком плюс, убыток — со знаком минус. Если сделок не было, введите 0." : "Enter profit as positive and loss as negative. Enter 0 if there were no trades.",
      fields: [
        { key: "dailyPnl", label: ru ? "Результат за сегодня" : "Today's P&L", source: ru ? "Bybit: P&L за текущий день" : "Bybit: current-day P&L", hint: ru ? "Чистый результат всего счёта за сегодня. Пример убытка: −120." : "Net account result today. Loss example: −120.", placeholder: "-120", unit: "USDT", step: "0.01" },
        { key: "weeklyPnl", label: ru ? "Результат за 7 дней" : "7-day P&L", source: ru ? "Bybit: P&L за последние 7 дней" : "Bybit: P&L for the last 7 days", hint: ru ? "Чистый результат всего счёта за последние семь дней." : "Net account result over the last seven days.", placeholder: "350", unit: "USDT", step: "0.01" },
        { key: "consecutiveLosses", label: ru ? "Убытков подряд" : "Consecutive losses", source: ru ? "По журналу закрытых сделок" : "From your closed-trade journal", hint: ru ? "Количество последних убыточных сделок без прибыльной сделки между ними. Если последняя сделка прибыльная — 0." : "Number of latest losing trades without a winning trade between them. Enter 0 after a win.", placeholder: "0", unit: ru ? "сделок" : "trades", step: "1", min: "0" },
      ],
    },
  ];
  const requiredKeys = groups.flatMap((group) => group.fields.map((field) => field.key));
  const completed = requiredKeys.filter((key) => draft[key].trim() !== "").length;
  const needsLossTime = Number(draft.consecutiveLosses) >= 3;
  const accountComplete = completed === requiredKeys.length && (!needsLossTime || Boolean(draft.lastLossAt));
  return <section className="feature-view">
    <div className="view-heading risk-heading"><div><small>{ru ? "КАЛЬКУЛЯТОР БЕЗОПАСНОГО РАЗМЕРА ПОЗИЦИИ" : "SAFE POSITION SIZE CALCULATOR"}</small><h2>{ru ? "Риск перед входом в сделку" : "Pre-trade risk check"}</h2><p>{ru ? "Заполните три блока данными реального счёта. Программа сама возьмёт вход, стоп и цель с графика и рассчитает допустимый размер позиции." : "Complete the three blocks with real account data. The program takes entry, stop and target from the chart and calculates an allowed position size."}</p></div><span className={`verdict verdict-${decision?.allowed ? "pass" : "reject"}`}>{decision ? (ru ? (decision.allowed ? "СДЕЛКА ДОПУСТИМА" : "ВХОД ЗАБЛОКИРОВАН") : decision.status) : accountComplete ? (ru ? "ОЖИДАНИЕ СИГНАЛА" : "WAITING FOR SETUP") : `${completed}/${requiredKeys.length} ${ru ? "ПОЛЕЙ" : "FIELDS"}`}</span></div>
    <div className="risk-guide" role="note"><strong>{ru ? "Что произойдёт после заполнения" : "What happens after completion"}</strong><span>{ru ? "Когда на графике появится исполнимый торговый сценарий, ниже автоматически отобразятся риск в USDT, объём позиции и причины разрешения или блокировки входа." : "When an executable chart setup appears, monetary risk, position size and approval or blocking reasons appear below automatically."}</span></div>
    <div className="risk-sections">{groups.map((group) => <fieldset className="risk-section" key={group.title}><legend>{group.title}</legend><p>{group.description}</p><div className="risk-form">{group.fields.map((field) => {
      const helpId = `risk-help-${field.key}`;
      return <label className={draft[field.key].trim() ? "risk-field risk-field-complete" : "risk-field"} key={field.key}><span className="risk-field-title"><b>{field.label}</b><em>{field.unit}</em></span><small>{field.source}</small><span className="risk-input-wrap"><input aria-describedby={helpId} aria-label={`${field.label}, ${field.unit}`} type="number" inputMode="decimal" required step={field.step ?? "any"} min={field.min} max={field.max} value={draft[field.key]} placeholder={field.placeholder} onChange={(event) => onChange(field.key, event.target.value)} /><i>{field.unit}</i></span><span className="risk-field-help" id={helpId}>{field.hint}</span></label>;
    })}</div></fieldset>)}</div>
    <fieldset className={`risk-section risk-loss-time ${needsLossTime ? "risk-loss-time-required" : ""}`}><legend>{ru ? "Время последнего убытка" : "Last loss time"}</legend><p>{ru ? "Обязательно только при трёх и более убытках подряд — это включает защитную паузу после серии потерь." : "Required only after three or more consecutive losses to enforce the loss-streak cooldown."}</p><label className="risk-field"><span className="risk-field-title"><b>{ru ? "Когда закрылась последняя убыточная сделка" : "When the latest losing trade closed"}</b><em>{needsLossTime ? (ru ? "обязательно" : "required") : (ru ? "необязательно" : "optional")}</em></span><input aria-label={ru ? "Время последнего убытка" : "Last loss time"} type="datetime-local" required={needsLossTime} value={draft.lastLossAt} onChange={(event) => onChange("lastLossAt", event.target.value)} /><span className="risk-field-help">{needsLossTime ? (ru ? "Укажите дату и время из истории закрытых ордеров Bybit." : "Use the date and time from Bybit closed order history.") : (ru ? "Можно оставить пустым, пока убытков подряд меньше трёх." : "May be left empty while the loss streak is below three.")}</span></label></fieldset>
    {decision ? <><h3 className="risk-results-title">{ru ? "Расчёт для текущего сигнала" : "Current setup calculation"}</h3><div className="signal-plan historical risk-results"><Metric label={ru ? "РИСК В СДЕЛКЕ" : "MONETARY RISK"} value={`${decision.calculations.monetaryRisk.toFixed(2)} USDT`} /><Metric label={ru ? "ОБЪЁМ ПОЗИЦИИ" : "POSITION SIZE"} value={decision.calculations.positionSize.toFixed(6)} /><Metric label={ru ? "СТОИМОСТЬ ПОЗИЦИИ" : "NOTIONAL"} value={`${decision.calculations.positionNotional.toFixed(2)} USDT`} /><Metric label={ru ? "ПРИБЫЛЬ / УБЫТОК" : "NET PROFIT / LOSS"} value={`${decision.calculations.expectedNetProfit.toFixed(2)} / -${decision.calculations.expectedNetLoss.toFixed(2)} USDT`} /><Metric label={ru ? "ОБЩАЯ НАГРУЗКА" : "TOTAL EXPOSURE"} value={`${decision.calculations.totalOpenExposurePercent.toFixed(2)}%`} /><Metric label={ru ? "ПРОСАДКА СЧЁТА" : "ACCOUNT DD"} value={`${decision.calculations.accountDrawdownPercent.toFixed(2)}%`} /></div><div className="diagnostic-list">{decision.gates.map((gate) => <DiagnosticRow key={gate.gate} locale={locale} item={{ ...localizedRiskGate(gate, ru), passed: gate.passed }} />)}</div></> : <div className="risk-waiting"><strong>{accountComplete ? (ru ? "Данные счёта заполнены" : "Account data complete") : (ru ? "Сначала заполните все обязательные поля" : "Complete all required fields first")}</strong><span>{accountComplete ? (ru ? "Расчёт появится автоматически, когда программа найдёт подходящий вход со стопом и целью." : "The calculation appears automatically when the program finds a valid entry, stop and target.") : (ru ? `Заполнено ${completed} из ${requiredKeys.length}. Пустые поля отмечены без зелёной точки.` : `${completed} of ${requiredKeys.length} fields completed.`)}</span></div>}
    <p className="method-note">{ru ? "Калькулятор не размещает ордера и не гарантирует прибыль. Плечо влияет на требуемую маржу и цену ликвидации, но не увеличивает допустимый денежный риск." : "This calculator does not place orders or guarantee profit. Leverage changes margin and liquidation distance, never the allowed monetary risk."}</p>
  </section>;
}

function Metric({ label, value }: { label: string; value: string }) { return <div><small>{label}</small><b>{value}</b></div>; }
function formatLiquidity(level: SignalLiquidityReference | null) { return level ? `${level.type} ${formatPrice(level.price)} · ${level.timeframe}m · ${level.status}` : "unavailable"; }
function formatBreakdown(groups: Record<string, MetricEvidence>) { const entries = Object.entries(groups); return entries.length ? entries.map(([name, metric]) => `${name} ${metric.trades}/${metric.expectancyR.toFixed(2)}R`).join(", ") : "none"; }

export function DiagnosticsView({ analysis, locale = "en" }: { analysis: Analysis | null; locale?: "en" | "ru" }) {
  const ru = locale === "ru";
  const stages = analysis?.diagnostics ?? [];
  return (
    <section className="feature-view">
      <div className="view-heading"><div><small>{ru ? "КОНВЕЙЕР КАНДИДАТА" : "CANDIDATE PIPELINE"}</small><h2>{ru ? "Почему сценарий прошёл или не прошёл" : "Why a scenario passed or failed"}</h2><p>{ru ? "Каждая проверка явная. Версионируемые пороги не снижаются ради увеличения числа сигналов." : "Every gate is explicit. Thresholds are versioned and are not lowered to manufacture signals."}</p></div><span className="count-badge">v{STRATEGY.version}</span></div>
      <div className="diagnostic-list">{stages.length ? stages.map((stage) => <DiagnosticRow key={stage.stage} item={stage} />) : <EmptyState text="Diagnostics require enough closed candles." />}</div>
      {analysis?.candidate && <div className="diagnostic-summary"><div><small>ENTRY</small><b>{formatPrice(analysis.candidate.entry)}</b></div><div><small>STOP</small><b>{formatPrice(analysis.candidate.stop)}</b></div><div><small>TARGET</small><b>{formatPrice(analysis.candidate.target)}</b></div><div><small>R/R</small><b>{analysis.candidate.riskReward.toFixed(2)}R</b></div></div>}
    </section>
  );
}

export function DataHealthView({ market, streamStatus, orderBookHealth, locale = "en" }: { market: Market | null; streamStatus: StreamStatus; orderBookHealth: OrderBookDiagnostics | null; locale?: "en" | "ru" }) {
  const ru = locale === "ru";
  const [now, setNow] = useState(0);
  const [cacheHealth, setCacheHealth] = useState<CacheHealthSnapshot | null>(null);
  const marketSymbol = market?.symbol;
  const marketInterval = market?.interval;
  useEffect(() => {
    const initial = window.setTimeout(() => setNow(Date.now()), 0);
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (!marketSymbol || !marketInterval) return;
    const controller = new AbortController();
    fetch(`/api/cache-status?symbol=${marketSymbol}&interval=${marketInterval}`, { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => { if (payload) setCacheHealth(payload); })
      .catch(() => { /* cache state remains explicitly unavailable */ });
    return () => controller.abort();
  }, [marketSymbol, marketInterval]);
  const activeCacheHealth = cacheHealth && cacheHealth.symbol === marketSymbol && cacheHealth.interval === marketInterval ? cacheHealth : null;
  const entries = Object.entries(market?.health ?? {});
  const derived = deriveDataHealthRows(market, streamStatus, now, activeCacheHealth, orderBookHealth);
  return (
    <section className="feature-view">
      <div className="view-heading"><div><small>{ru ? "СОСТОЯНИЕ ДАННЫХ" : "DATA HEALTH"}</small><h2>{ru ? "Актуальность источников Bybit" : "Bybit source freshness"}</h2><p>{ru ? "Сбой свечей или тикера приостанавливает новые сценарии; необязательные источники корректно деградируют." : "Critical candle or ticker failures pause new scenarios; optional sources degrade gracefully."}</p></div><span className={`verdict verdict-${market?.status === "live" ? "pass" : "reject"}`}>{market?.status?.toUpperCase() ?? (ru ? "ЗАГРУЗКА" : "LOADING")}</span></div>
      <div className="health-grid">{entries.length ? entries.map(([name, item]) => {
        const sourceTimestamp = market ? getMarketSourceTimestamp(market, name) : null;
        const freshness = sourceTimestamp ? formatAge(now - sourceTimestamp) : item.updatedAt ? formatAge(now - item.updatedAt) : "unknown";
        return <div className="health-card" key={name}><small>{name.replace(/([A-Z])/g, " $1").toUpperCase()}</small><b className={item.status === "live" ? "green" : "red"}>{item.status.toUpperCase()}</b><span>{item.updatedAt ? new Date(item.updatedAt).toLocaleTimeString("ru-RU") : "never"} · age {freshness}</span><p>{item.message ?? "Validated"}</p></div>;
      }) : <EmptyState text="No validated source health report is available." />}</div>
      {derived.length ? <div className="health-grid">{derived.map((row) => <div className="health-card" key={row.name}><small>{row.name}</small><b>{row.value}</b><p>{row.detail}</p></div>)}</div> : null}
      {market?.degraded.length ? <p className="method-note">Degraded sources: {market.degraded.join(", ")}</p> : null}
    </section>
  );
}

function DiagnosticRow({ item, locale = "en" }: { item: PipelineStage; locale?: "en" | "ru" }) {
  return <div className="diagnostic-row"><span className={item.passed ? "gate-pass" : "gate-fail"}>{item.passed ? (locale === "ru" ? "OK" : "PASS") : (locale === "ru" ? "СТОП" : "FAIL")}</span><strong>{item.stage}</strong><p>{item.reason}</p></div>;
}

function EmptyState({ text }: { text: string }) {
  return <div className="empty-state"><i>◇</i><p>{text}</p></div>;
}
