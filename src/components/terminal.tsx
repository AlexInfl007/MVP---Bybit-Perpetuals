"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  DataHealthView,
  DiagnosticsView,
  ScannerView,
  SignalsView,
  RiskView,
  PaperTradingView,
  type RiskAccountDraft,
  type SignalRecord,
} from "@/components/terminal-views";
import { AdvancedBacktestView } from "@/components/advanced-backtest-view";
import { MarketChart } from "@/components/market-chart";
import { MarketSelector } from "@/components/market-selector";
import { WhaleTrackerPanel } from "@/components/whale-tracker-panel";
import { OrderFlowWorkspace } from "@/components/order-flow-workspace";
import { MultiTimeframePanel } from "@/components/multi-timeframe-panel";
import { WhyPriceMoving } from "@/components/why-price-moving";
import { MarketReadStrip } from "@/components/market-read-strip";
import type { AdvancedBacktestResult, BacktestMetrics } from "@/lib/backtest-engine";
import { detectLiquidityLevels, type LiquidityLevel } from "@/lib/liquidity-analysis";
import type { ProfitabilityDecision, SetupEligibility } from "@/lib/strategy-validation";
import { explainMarket } from "@/lib/market-explanation";
import type { MultiTimeframeAnalysis } from "@/lib/multi-timeframe";
import {
  analyze,
  compact,
  evaluateCriticalMarketHealth,
  formatPrice,
  materializeExecutionPlan,
  normalizeCandles,
  parseCandles,
  type Candle,
  type Market,
  type MarketRegime,
} from "@/lib/market";
import {
  useBybitStream,
  type StreamEvent,
  type StreamStatus,
} from "@/hooks/use-bybit-stream";
import { INTERVAL_MS, PAPER_TRADING_CONFIG, STRATEGY, SUPPORTED_SYMBOLS, isSupportedSymbol, type SupportedInterval } from "@/lib/strategy-config";
import { createBrowserSignalRepository, reconcileSignals } from "@/lib/signal-store";
import { mergeMarketSnapshots } from "@/lib/market-state";
import { conservativeCryptoCorrelationGroup, evaluateRisk, type AccountRiskState } from "@/lib/risk-engine";
import { calculatePaperMetrics, createPaperTrade, evaluateDegradation, qualifyPaperTrading, reconcilePaperTrade, type PaperBacktestReference, type PaperTrade } from "@/lib/paper-trading";
import { deriveStrategyLifecycle } from "@/lib/strategy-lifecycle";
import { journalSyncState, loadServerJournal, mergeJournalClientRecords, saveServerJournal, type JournalSyncState } from "@/lib/journal-client";
import { evaluateLiveProfitabilityFilter } from "@/lib/profitability-filter";
import { collectHistoricalSignalOpportunities } from "@/lib/historical-signals";
import { DEFAULT_WHALE_SETTINGS, type WhaleTrackerSettings } from "@/lib/whale-tracker-engine";
import type { PerpetualInstrument } from "@/lib/perpetual-instruments";

const tabs = ["Terminal", "Order Flow", "Scanner", "Signals", "Paper", "Diagnostics", "Data Health", "Risk", "Backtest"] as const;
const timeframes = [
  ["1", "1m"],
  ["5", "5m"],
  ["15", "15m"],
  ["60", "1h"],
  ["240", "4h"],
  ["D", "1D"],
] as const;
type Locale = "en" | "ru";
const localeKey = "axiom-flow:locale";
const localeEvent = "axiom-flow:locale-change";
const focusKey = "axiom-flow:terminal-focus:v2";
const focusEvent = "axiom-flow:terminal-focus-change";
const selectedMarketKey = "axiom-flow:selected-market:v1";
const selectedMarketEvent = "axiom-flow:selected-market-change";
function localeSnapshot(): Locale {
  const stored = window.localStorage.getItem(localeKey);
  return stored === "ru" ? "ru" : "en";
}
function subscribeLocale(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(localeEvent, onChange);
  return () => { window.removeEventListener("storage", onChange); window.removeEventListener(localeEvent, onChange); };
}
function updateLocale(locale: Locale) {
  window.localStorage.setItem(localeKey, locale);
  window.dispatchEvent(new Event(localeEvent));
}
function focusSnapshot() { return window.localStorage.getItem(focusKey) !== "false"; }
function subscribeFocus(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(focusEvent, onChange);
  return () => { window.removeEventListener("storage", onChange); window.removeEventListener(focusEvent, onChange); };
}
function updateFocus(value: boolean) {
  window.localStorage.setItem(focusKey, String(value));
  window.dispatchEvent(new Event(focusEvent));
}
function selectedMarketSnapshot() {
  const saved = window.localStorage.getItem(selectedMarketKey)?.toUpperCase() ?? "";
  return isSupportedSymbol(saved) ? saved : "BTCUSDT";
}
function subscribeSelectedMarket(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(selectedMarketEvent, onChange);
  return () => { window.removeEventListener("storage", onChange); window.removeEventListener(selectedMarketEvent, onChange); };
}
function updateSelectedMarket(symbol: string) {
  if (!isSupportedSymbol(symbol)) return;
  window.localStorage.setItem(selectedMarketKey, symbol.toUpperCase());
  window.dispatchEvent(new Event(selectedMarketEvent));
}

type ValidationPayload = {
  decision: ProfitabilityDecision;
  calculatedAt: number;
  evidence: {
    candles: number;
    from: number;
    to: number;
    train: AdvancedBacktestResult["train"];
    validation: AdvancedBacktestResult["validation"];
    outOfSample: AdvancedBacktestResult["outOfSample"];
    walkForward: AdvancedBacktestResult["walkForward"];
    robustness: AdvancedBacktestResult["robustness"];
    bySetup: AdvancedBacktestResult["bySetup"];
    byRegime: AdvancedBacktestResult["byRegime"];
    byDirection: AdvancedBacktestResult["byDirection"];
    assumptions: AdvancedBacktestResult["assumptions"];
  };
};

const signalRepository = createBrowserSignalRepository<SignalRecord>("axiom-flow:signals:v7");
const paperRepository = createBrowserSignalRepository<PaperTrade>("axiom-flow:paper:v1");
const emptyRiskAccount: RiskAccountDraft = {
  equity: "", peakEquity: "", availableMargin: "", leverage: "", maintenanceMarginPercent: "",
  dailyPnl: "", weeklyPnl: "", consecutiveLosses: "", lastLossAt: "", observedSlippageBps: "",
};

function accountRiskState(draft: RiskAccountDraft, records: SignalRecord[]): AccountRiskState | null {
  const required = [draft.equity, draft.peakEquity, draft.availableMargin, draft.leverage, draft.maintenanceMarginPercent, draft.dailyPnl, draft.weeklyPnl, draft.consecutiveLosses, draft.observedSlippageBps];
  if (required.some((value) => value.trim() === "")) return null;
  const consecutiveLosses = Number(draft.consecutiveLosses);
  const lastLossAt = draft.lastLossAt ? new Date(draft.lastLossAt).getTime() : null;
  if (consecutiveLosses >= 3 && !lastLossAt) return null;
  const state: AccountRiskState = {
    equity: Number(draft.equity), peakEquity: Number(draft.peakEquity), availableMargin: Number(draft.availableMargin),
    leverage: Number(draft.leverage), maintenanceMarginRate: Number(draft.maintenanceMarginPercent) / 100,
    dailyPnl: Number(draft.dailyPnl), weeklyPnl: Number(draft.weeklyPnl), consecutiveLosses, lastLossAt,
    openPositions: records.filter((record): record is SignalRecord & { riskDecision: NonNullable<SignalRecord["riskDecision"]> } => (record.status === "CONFIRMED" || record.status === "ACTIVE") && Boolean(record.riskDecision)).map((record) => ({
      symbol: record.symbol, direction: record.direction, quantity: record.riskDecision.calculations.positionSize,
      entry: record.price, currentPrice: record.price, stop: record.stop, correlationGroup: conservativeCryptoCorrelationGroup(),
    })),
  };
  return Object.values(state).slice(0, 8).every((value) => value === null || typeof value === "number" && Number.isFinite(value)) ? state : null;
}

function paperBacktestReference(decision: SetupEligibility, from: number, to: number): PaperBacktestReference {
  const metrics = decision.metrics.outOfSample;
  const days = Math.max(1 / 24, (to - from) / 86_400_000);
  return {
    trades: metrics.trades, expectancyR: metrics.expectancyR, expectancyCiLow: metrics.expectancyCiLow,
    expectancyCiHigh: metrics.expectancyCiHigh, profitFactor: metrics.profitFactor, maxDrawdownR: metrics.maxDrawdownR,
    signalFrequencyPerDay: metrics.trades / days,
  };
}

export function LegacyCandleChart({
  candles,
  analysis,
}: {
  candles: Candle[];
  analysis: NonNullable<ReturnType<typeof analyze>>;
}) {
  const { upper, lower } = analysis;
  const data = candles.slice(-72);
  if (!data.length)
    return <div className="chart-loading">Ожидание рыночных данных…</div>;
  const min = Math.min(...data.map((item) => item.l), lower),
    max = Math.max(...data.map((item) => item.h), upper),
    width = 900,
    height = 380,
    padding = 18;
  const x = (index: number) =>
    padding + (index * (width - padding * 2)) / data.length;
  const y = (value: number) =>
    padding + ((max - value) / (max - min || 1)) * (height - padding * 2);
  const bodyWidth = Math.max(2, ((width - padding * 2) / data.length) * 0.58);
  return (
    <svg
      className="chart"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-label="Candlestick chart"
      role="img"
    >
      <defs>
        <linearGradient id="zone-fade" x1="0" y1="0" x2="1" y2="0">
          <stop stopColor="#7c5cff" stopOpacity=".28" />
          <stop offset="1" stopColor="#7c5cff" stopOpacity=".03" />
        </linearGradient>
      </defs>
      {[0.2, 0.4, 0.6, 0.8].map((point) => (
        <g key={point}>
          <line x1="0" x2={width} y1={height * point} y2={height * point} className="grid" />
          <text x="6" y={height * point - 4} className="axis-label">{formatPrice(max - (max - min) * point)}</text>
        </g>
      ))}
      <rect
        x="0"
        y={y(upper) - 7}
        width={width}
        height="14"
        fill="url(#zone-fade)"
      />
      <line x1="0" x2={width} y1={y(upper)} y2={y(upper)} className="liq" />
      <rect
        x="0"
        y={y(lower) - 7}
        width={width}
        height="14"
        fill="url(#zone-fade)"
      />
      <line x1="0" x2={width} y1={y(lower)} y2={y(lower)} className="liq" />
      {data.map((item, index) => {
        const color = item.c >= item.o ? "#13d99b" : "#f45b77";
        return (
          <g key={item.t}>
            <title>{`${new Date(item.t).toLocaleString("ru-RU")} · O ${formatPrice(item.o)} H ${formatPrice(item.h)} L ${formatPrice(item.l)} C ${formatPrice(item.c)} · V ${compact(item.v)}`}</title>
            <line
              x1={x(index)}
              x2={x(index)}
              y1={y(item.h)}
              y2={y(item.l)}
              stroke={color}
            />
            <rect
              x={x(index) - bodyWidth / 2}
              y={y(Math.max(item.o, item.c))}
              width={bodyWidth}
              height={Math.max(1, Math.abs(y(item.o) - y(item.c)))}
              fill={color}
            />
          </g>
        );
      })}
      {[0, Math.floor((data.length - 1) / 2), data.length - 1].map((index) => (
        <text key={`time-${data[index].t}`} x={x(index)} y={height - 5} textAnchor={index === 0 ? "start" : index === data.length - 1 ? "end" : "middle"} className="axis-label">
          {new Date(data[index].t).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}
        </text>
      ))}
      {analysis.candidate && ([
        ["ENTRY", analysis.candidate.entry, "entry-line"],
        ["STOP", analysis.candidate.stop, "stop-line"],
        ["TARGET", analysis.candidate.target, "target-line"],
      ] as const).map(([label, value, className]) => (
        <g key={label}><line x1="0" x2={width} y1={y(value)} y2={y(value)} className={className} /><text x={width - 8} y={y(value) - 4} textAnchor="end" className="axis-label">{label} · {formatPrice(value)}</text></g>
      ))}
      <text
        x={width - 8}
        y={y(upper) - 10}
        textAnchor="end"
        className="chart-label"
      >
        UPPER LIQ · {formatPrice(upper)}
      </text>
      <text
        x={width - 8}
        y={y(lower) + 20}
        textAnchor="end"
        className="chart-label"
      >
        LOWER LIQ · {formatPrice(lower)}
      </text>
    </svg>
  );
}

export default function Terminal() {
  const symbol = useSyncExternalStore(subscribeSelectedMarket, selectedMarketSnapshot, () => "BTCUSDT");
  const setSymbol = useCallback((value: string) => updateSelectedMarket(value), []);
  const [interval, setTimeframe] = useState("15"),
    [market, setMarket] = useState<Market | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [latency, setLatency] = useState(0),
    [tab, setTab] = useState<(typeof tabs)[number]>("Terminal"),
    [signals, setSignals] = useState<SignalRecord[]>(() => signalRepository.load()),
    [paperTrades, setPaperTrades] = useState<PaperTrade[]>(() => paperRepository.load()),
    [journalSync, setJournalSync] = useState<JournalSyncState>({ status: "loading", backend: "unknown", shared: false, lastSyncedAt: null, message: "Loading persisted journal" }),
    [journalHydrated, setJournalHydrated] = useState(false),
    [riskAccount, setRiskAccount] = useState<RiskAccountDraft>(emptyRiskAccount),
    [mtfLevels, setMtfLevels] = useState<LiquidityLevel[]>([]),
    [mtfAnalysis, setMtfAnalysis] = useState<MultiTimeframeAnalysis | null>(null),
    [validation, setValidation] = useState<
      Record<string, AdvancedBacktestResult["verdict"]>
    >({}),
    [profitability, setProfitability] = useState<Record<string, ValidationPayload>>({});
  const [instruments, setInstruments] = useState<PerpetualInstrument[]>([]);
  const [instrumentsLoading, setInstrumentsLoading] = useState(true);
  const [instrumentsError, setInstrumentsError] = useState("");
  const tradingFocus = useSyncExternalStore(subscribeFocus, focusSnapshot, () => true);
  const toggleTradingFocus = () => updateFocus(!tradingFocus);
  const [whaleSettings, setWhaleSettings] = useState<WhaleTrackerSettings>(() => {
    if (typeof window === "undefined") return { ...DEFAULT_WHALE_SETTINGS };
    try { return { ...DEFAULT_WHALE_SETTINGS, ...JSON.parse(window.localStorage.getItem("axiom-flow:whale-tracker:v1") || "{}") }; }
    catch { return { ...DEFAULT_WHALE_SETTINGS }; }
  });
  const updateWhaleSettings = useCallback((next: WhaleTrackerSettings) => {
    setWhaleSettings(next);
    try { window.localStorage.setItem("axiom-flow:whale-tracker:v1", JSON.stringify(next)); } catch { /* optional preference */ }
    window.dispatchEvent(new Event("axiom-flow:whale-settings"));
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/instruments", { signal: controller.signal }).then(async (response) => {
      const payload = await response.json() as { instruments?: PerpetualInstrument[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "Bybit instruments unavailable");
      const next = Array.isArray(payload.instruments) ? payload.instruments : [];
      setInstruments(next);
      const current = selectedMarketSnapshot();
      if (next.length && !next.some((item) => item.symbol === current)) updateSelectedMarket(next.find((item) => item.symbol === "BTCUSDT")?.symbol ?? next[0].symbol);
      setInstrumentsError("");
    }).catch((error) => { if (!controller.signal.aborted) setInstrumentsError(error instanceof Error ? error.message : "Bybit instruments unavailable"); })
      .finally(() => { if (!controller.signal.aborted) setInstrumentsLoading(false); });
    return () => controller.abort();
  }, []);
  const requestRef = useRef<AbortController | null>(null);
  const streamStatusRef = useRef<StreamStatus>("connecting");
  const signalsRef = useRef<SignalRecord[]>(signals);
  const paperTradesRef = useRef<PaperTrade[]>(paperTrades);
  const locale = useSyncExternalStore<Locale>(subscribeLocale, localeSnapshot, () => "en");
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  useEffect(() => {
    const controller = new AbortController();
    loadServerJournal(controller.signal).then(({ snapshot, persistence }) => {
      setSignals((current) => mergeJournalClientRecords(current, snapshot.signals).slice(0, 200));
      setPaperTrades((current) => mergeJournalClientRecords(current, snapshot.paperTrades).slice(0, 500));
      setJournalSync(journalSyncState(persistence, snapshot.updatedAt));
    }).catch((reason) => {
      if (!controller.signal.aborted) setJournalSync({ status: "local-only", backend: "unknown", shared: false, lastSyncedAt: null, message: reason instanceof Error ? reason.message : "Server persistence unavailable" });
    }).finally(() => { if (!controller.signal.aborted) setJournalHydrated(true); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    signalRepository.save(signals.slice(0, 200));
    signalsRef.current = signals;
  }, [signals]);
  useEffect(() => {
    paperRepository.save(paperTrades.slice(0, 500));
    paperTradesRef.current = paperTrades;
  }, [paperTrades]);
  useEffect(() => {
    if (!journalHydrated) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      saveServerJournal(signals, paperTrades, controller.signal).then(({ snapshot, persistence }) => {
        setJournalSync(journalSyncState(persistence, snapshot.updatedAt));
      }).catch((reason) => {
        if (!controller.signal.aborted) setJournalSync((current) => ({ ...current, status: "error", message: reason instanceof Error ? reason.message : "Journal sync failed" }));
      });
    }, 750);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [journalHydrated, paperTrades, signals]);
  const load = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    const started = performance.now();
    try {
      const response = await fetch(
        `/api/market?symbol=${symbol}&interval=${interval}`,
        { signal: controller.signal },
      );
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      const nextMarket = payload as Market;
      if (controller.signal.aborted) return;
      setMarket((current) => mergeMarketSnapshots(current, nextMarket));
      setError("");
      setLatency(Math.round(performance.now() - started));
      const nextCandles = parseCandles(nextMarket);
      const nextAnalysis = analyze(nextCandles, nextMarket);
      const nextCriticalHealth = evaluateCriticalMarketHealth(nextMarket, nextCandles.at(-1) ?? null);
      const candidate = nextAnalysis?.candidate;
      const livePlan = candidate
        ? materializeExecutionPlan(candidate, Number(nextMarket.ticker.lastPrice))
        : null;
      const validationEvidence = profitability[`${symbol}:${interval}`];
      const validationDecision = validationEvidence?.decision;
      const setupDecision = candidate ? validationDecision?.setupEligibility[candidate.setup] : null;
      const currentMtf = mtfAnalysis?.symbol === symbol && mtfAnalysis.setupTimeframe === interval ? mtfAnalysis : null;
      const timeframeAllowed = currentMtf?.allowed === true;
      const regimeStage = candidate?.stages.find((stage) => stage.stage === "regime");
      const riskRewardStage = candidate?.stages.find((stage) => stage.stage === "risk-reward");
      const profitabilityFilter = candidate && nextAnalysis ? evaluateLiveProfitabilityFilter({
        checkedAt: nextMarket.receivedAt,
        data: {
          current: nextCriticalHealth.passed && streamStatusRef.current !== "stale" && streamStatusRef.current !== "error",
          reason: nextCriticalHealth.passed ? `Critical data is current; WebSocket ${streamStatusRef.current}` : nextCriticalHealth.reason,
        },
        closedCandle: {
          used: nextAnalysis.last.t + INTERVAL_MS[interval as SupportedInterval] <= nextMarket.receivedAt,
          reason: `Decision candle closed at ${new Date(nextAnalysis.last.t + INTERVAL_MS[interval as SupportedInterval]).toISOString()}`,
        },
        regime: { matched: regimeStage?.passed === true, reason: regimeStage?.reason ?? "Strategy regime evidence is unavailable" },
        higherTimeframe: { conflictFree: timeframeAllowed, reason: currentMtf ? `${currentMtf.verdict}: ${currentMtf.reasons.join(" · ")}` : "Current multi-timeframe evidence is unavailable" },
        executionPlan: livePlan,
        riskReward: { acceptable: riskRewardStage?.passed === true, reason: riskRewardStage?.reason ?? "Risk/reward evidence is unavailable" },
        setupEligibility: setupDecision,
      }) : null;
      const account = accountRiskState(riskAccount, signalsRef.current);
      const liveRiskDecision = account && livePlan ? evaluateRisk({
        symbol, correlationGroup: conservativeCryptoCorrelationGroup(), plan: livePlan, account,
        profitabilityApproved: profitabilityFilter?.liveAllowed === true,
        criticalDataHealthy: nextCriticalHealth.passed,
        executionHealthy: streamStatusRef.current !== "stale" && streamStatusRef.current !== "error",
        observedSlippageBps: Number(riskAccount.observedSlippageBps),
      }) : null;
      const bestBid = Number(nextMarket.orderbook.b[0]?.[0]);
      const bestAsk = Number(nextMarket.orderbook.a[0]?.[0]);
      const observedCandle = normalizeCandles(nextMarket.klines, interval, nextMarket.receivedAt, false).candles.at(-1);
      if (observedCandle && Number.isFinite(bestBid) && Number.isFinite(bestAsk) && bestBid > 0 && bestAsk >= bestBid) {
        const markPrice = Number(nextMarket.ticker.markPrice || nextMarket.ticker.lastPrice);
        const observation = {
          timestamp: nextMarket.receivedAt,
          candle: observedCandle,
          bestBid,
          bestAsk,
          dataHealthy: nextCriticalHealth.passed,
          funding: nextMarket.funding.map((point) => ({ timestamp: Number(point.fundingRateTimestamp), rate: Number(point.fundingRate), markPrice }))
            .filter((point) => Number.isFinite(point.timestamp) && Number.isFinite(point.rate) && Number.isFinite(point.markPrice) && point.markPrice > 0 &&
              Math.abs(nextMarket.receivedAt - point.timestamp) <= PAPER_TRADING_CONFIG.maximumObservationGapMs),
        };
        const reconciled = paperTradesRef.current.map((trade) => trade.symbol === symbol && trade.interval === interval ? reconcilePaperTrade(trade, observation) : trade);
        paperTradesRef.current = reconciled;
        setPaperTrades(reconciled);
      }
      const dataQuality = Math.max(0, 100 - nextMarket.degraded.length * 12 - (nextMarket.status === "live" ? 0 : 20));
      const baseline = setupDecision && validationEvidence
        ? paperBacktestReference(setupDecision, validationEvidence.evidence.outOfSample.from, validationEvidence.evidence.outOfSample.to)
        : null;
      const setupPaperTrades = candidate ? paperTradesRef.current.filter((trade) => trade.symbol === symbol && trade.interval === interval && trade.setup === candidate.setup && trade.strategyVersion === STRATEGY.version && trade.parameterVersion === STRATEGY.parameterVersion) : [];
      const researchedRegimes = validationEvidence ? Object.entries(validationEvidence.evidence.byRegime)
        .filter(([, metrics]) => metrics.trades > 0).map(([regime]) => regime as MarketRegime) : [];
      const paperDegradation = candidate && baseline ? evaluateDegradation({
        trades: setupPaperTrades, baseline, now: nextMarket.receivedAt,
        dataHealthy: nextCriticalHealth.passed && streamStatusRef.current !== "stale" && streamStatusRef.current !== "error",
        dataQuality, currentRegime: candidate.regime, researchedRegimes,
      }) : null;
      const paperQualification = baseline ? qualifyPaperTrading(calculatePaperMetrics(setupPaperTrades, nextMarket.receivedAt), baseline) : null;
      const strategyLifecycle = setupDecision && paperDegradation && paperQualification ? deriveStrategyLifecycle({
        validationStatus: setupDecision.status, profitabilityApproved: profitabilityFilter?.liveAllowed === true,
        qualification: paperQualification, degradation: paperDegradation,
      }) : null;
      const paperId = candidate && nextAnalysis ? `paper-${symbol}-${interval}-${nextAnalysis.last.t}-${candidate.setup}` : "";
      const paperCreation = candidate && nextAnalysis && livePlan && liveRiskDecision && baseline ? createPaperTrade({
        id: paperId, symbol, interval, setup: candidate.setup, direction: candidate.direction,
        strategyVersion: STRATEGY.version, parameterVersion: STRATEGY.parameterVersion,
        signalTime: nextAnalysis.last.t + INTERVAL_MS[interval as SupportedInterval], observedAt: nextMarket.receivedAt,
        expiresAt: nextAnalysis.last.t + INTERVAL_MS[interval as SupportedInterval] * (STRATEGY.maxHoldingCandles + 1),
        plan: livePlan, quotePrice: Number(nextMarket.ticker.lastPrice), bestBid, bestAsk,
        profitabilityApproved: profitabilityFilter?.liveAllowed === true, riskDecision: liveRiskDecision,
        dataHealthy: nextCriticalHealth.passed && streamStatusRef.current !== "stale" && streamStatusRef.current !== "error",
        featureSnapshot: { regime: candidate.regime, atrPercent: nextAnalysis.atr / nextAnalysis.last.c * 100, relativeVolume: nextAnalysis.volRatio, score: candidate.score, dataQuality },
        backtestReference: baseline,
      }) : null;
      const observedId = candidate && nextAnalysis ? `observed-${symbol}-${interval}-${nextAnalysis.last.t}-${candidate.setup}` : null;
      const rejectionReasons = candidate ? [
        ...candidate.rejectionReasons,
        ...(!validationEvidence ? ["Historical validation is not available"] : []),
        ...(profitabilityFilter?.liveAllowed !== true ? profitabilityFilter?.failedReasons ?? ["Profitability filter has not approved the setup"] : []),
        ...(!timeframeAllowed ? [currentMtf ? `MTF: ${currentMtf.verdict}. ${currentMtf.reasons.join(" · ")}` : "Higher-timeframe confirmation is not available"] : []),
        ...(!nextCriticalHealth.passed ? [nextCriticalHealth.reason] : []),
        ...(liveRiskDecision?.allowed !== true ? [liveRiskDecision ? `Risk engine: ${liveRiskDecision.status}` : "Risk account inputs are incomplete"] : []),
        ...(!paperCreation?.trade ? [paperCreation?.reasons.join(" · ") || "Paper observation is not eligible"] : []),
        ...(!(strategyLifecycle?.status === "PAPER_TRADING" || strategyLifecycle?.status === "LIMITED_LIVE") ? [`Lifecycle: ${strategyLifecycle?.status ?? "not ready"}`] : []),
      ] : [];
      setSignals((current) => reconcileSignals(
        current,
        symbol,
        interval,
        Number(nextMarket.ticker.lastPrice),
        nextMarket.receivedAt,
        INTERVAL_MS[interval as SupportedInterval],
        STRATEGY.maxHoldingCandles,
      ));
      if (candidate && nextAnalysis && livePlan && observedId) {
        const observation: SignalRecord = {
          id: observedId, symbol, interval, signal: candidate.setup, score: candidate.score,
          price: livePlan.entry, stop: livePlan.stop, target: livePlan.target, direction: livePlan.direction,
          riskReward: livePlan.riskReward,
          expiryTime: nextAnalysis.last.t + INTERVAL_MS[interval as SupportedInterval] * STRATEGY.maxHoldingCandles,
          invalidationCondition: `${livePlan.direction === "LONG" ? "Close or trade at/below" : "Close or trade at/above"} ${formatPrice(livePlan.stop)}`,
          createdAt: nextAnalysis.last.t + INTERVAL_MS[interval as SupportedInterval], candleTime: nextAnalysis.last.t, status: "FORMING", confirmationStatus: "UNCONFIRMED",
          rejectionReasons: [...new Set(rejectionReasons)], reasons: candidate.reasons,
          strategyVersion: STRATEGY.version, parameterVersion: STRATEGY.parameterVersion,
          validationStatus: setupDecision?.status ?? "NOT_VALIDATED", marketRegime: candidate.regime,
          confirmationCandle: { ...nextAnalysis.last }, dataQuality,
          confirmingFactors: candidate.reasons, counterFactors: candidate.rejectionReasons,
          nearestLiquidity: null, targetLiquidity: null, scoreComponents: [],
        };
        setSignals((current) => current.some((record) => record.id === observedId)
          ? current.map((record) => record.id === observedId ? { ...record, rejectionReasons: observation.rejectionReasons } : record)
          : [observation, ...current].slice(0, 200));
      }
      if (
        nextAnalysis &&
        candidate?.accepted &&
        livePlan &&
        validationEvidence &&
        setupDecision &&
        profitabilityFilter?.liveAllowed === true &&
        timeframeAllowed === true &&
        nextCriticalHealth.passed &&
        streamStatusRef.current !== "stale" &&
        streamStatusRef.current !== "error" &&
        liveRiskDecision?.allowed === true &&
        paperCreation?.trade &&
        (strategyLifecycle?.status === "PAPER_TRADING" || strategyLifecycle?.status === "LIMITED_LIVE")
      ) {
        const createdPaperTrade = paperCreation.trade;
        const id = observedId!;
        const currentMtfLevels = mtfAnalysis?.symbol === symbol ? mtfLevels : [];
        const signalLevels = [...detectLiquidityLevels(nextCandles, interval, nextMarket, 16), ...currentMtfLevels];
        const nearest = [...signalLevels].sort((a, b) => a.distancePercent - b.distancePercent)[0] ?? null;
        const target = signalLevels.filter((level) => livePlan.direction === "LONG" ? level.price > livePlan.entry : level.price < livePlan.entry)
          .sort((a, b) => Math.abs(a.price - livePlan.entry) - Math.abs(b.price - livePlan.entry))[0] ?? null;
        const signalExplanation = explainMarket({ candles: nextCandles, market: nextMarket, levels: signalLevels, mtf: mtfAnalysis, validation: {
          status: setupDecision.status, liveAllowed: setupDecision.liveAllowed,
          expectancyR: validationEvidence.evidence.outOfSample.expectancyR,
          expectancyCiLow: validationEvidence.evidence.outOfSample.expectancyCiLow,
          profitFactor: validationEvidence.evidence.outOfSample.profitFactor,
        } });
        const metricEvidence = (metrics: BacktestMetrics) => ({
          trades: metrics.trades, winRate: metrics.winRate, expectancyR: metrics.expectancyR,
          profitFactor: metrics.profitFactor, netR: metrics.netR, maxDrawdownR: metrics.maxDrawdownR,
          averageWinR: metrics.averageWinR, averageLossR: metrics.averageLossR,
          expectancyCiLow: metrics.expectancyCiLow, expectancyCiHigh: metrics.expectancyCiHigh,
        });
        const liquidityReference = (level: LiquidityLevel | null) => level ? ({
          type: level.label, price: level.price, timeframe: level.sourceTimeframe, status: level.status,
          timestamp: level.timestamp, reason: level.reasons.join(" · "),
        }) : null;
        const opposingFactors = livePlan.direction === "LONG" ? signalExplanation?.bearishFactors : signalExplanation?.bullishFactors;
        const signalScore = Math.round(signalExplanation?.scoreComponents.reduce((sum, component) => sum + component.contribution, 0) ?? candidate.score);
        const outOfSampleTrades = validationEvidence.evidence.outOfSample.tradeLog;
        const averageRiskReward = outOfSampleTrades.length ? outOfSampleTrades.reduce((sum, trade) => sum + Math.abs(trade.target - trade.entry) / Math.abs(trade.entry - trade.stop), 0) / outOfSampleTrades.length : 0;
        setPaperTrades((current) => {
          if (paperTradesRef.current.some((trade) => trade.id === createdPaperTrade.id)) return current;
          const next = [createdPaperTrade, ...paperTradesRef.current].slice(0, 500);
          paperTradesRef.current = next;
          return next;
        });
        setSignals((current) =>
          current.some((item) => item.id === id && item.confirmationStatus === "CONFIRMED")
            ? current
            : [
                {
                  id,
                  symbol,
                  interval,
                  signal: candidate.setup,
                  score: signalScore,
                  price: livePlan.entry,
                  stop: livePlan.stop,
                  target: livePlan.target,
                  direction: livePlan.direction,
                  riskReward: livePlan.riskReward,
                  expiryTime: nextAnalysis.last.t + INTERVAL_MS[interval as SupportedInterval] * STRATEGY.maxHoldingCandles,
                  invalidationCondition: `${livePlan.direction === "LONG" ? "Close or trade at/below" : "Close or trade at/above"} ${formatPrice(livePlan.stop)}`,
                  createdAt: nextAnalysis.last.t + INTERVAL_MS[interval as SupportedInterval],
                  candleTime: nextAnalysis.last.t,
                  status: "CONFIRMED" as const,
                  confirmationStatus: "CONFIRMED" as const,
                  rejectionReasons: [],
                  reasons: candidate.reasons,
                  strategyVersion: STRATEGY.version,
                  parameterVersion: STRATEGY.parameterVersion,
                  validationStatus: setupDecision.status,
                  validationCheckedAt: validationDecision.checkedAt,
                  marketRegime: candidate.regime,
                  confirmationCandle: { ...nextAnalysis.last },
                  dataQuality: Math.max(0, 100 - nextMarket.degraded.length * 12 - (nextMarket.status === "live" ? 0 : 20)),
                  confirmingFactors: [...candidate.reasons, ...(mtfAnalysis?.reasons ?? [])],
                  counterFactors: [...(opposingFactors?.map((factor) => factor.explanation) ?? []), ...(signalExplanation?.contradictions ?? [])],
                  nearestLiquidity: liquidityReference(nearest),
                  targetLiquidity: liquidityReference(target),
                  scoreComponents: signalExplanation?.scoreComponents ?? [],
                  historicalEvidence: {
                    candles: validationEvidence.evidence.candles,
                    periodFrom: validationEvidence.evidence.from,
                    periodTo: validationEvidence.evidence.to,
                    calculatedAt: validationEvidence.calculatedAt,
                    train: metricEvidence(validationEvidence.evidence.train),
                    validation: metricEvidence(validationEvidence.evidence.validation),
                    untouchedTest: metricEvidence(validationEvidence.evidence.outOfSample),
                    walkForward: validationEvidence.evidence.walkForward.map((fold) => ({ from: fold.testFrom, to: fold.testTo, trades: fold.test.trades, expectancyR: fold.test.expectancyR, profitFactor: fold.test.profitFactor })),
                    averageRiskReward,
                    assumptions: {
                      feeBpsPerSide: validationEvidence.evidence.assumptions.feeBpsPerSide,
                      slippageBpsPerSide: validationEvidence.evidence.assumptions.slippageBpsPerSide,
                      spreadBpsPerSide: validationEvidence.evidence.assumptions.spreadBpsPerSide,
                      fundingIncluded: validationEvidence.evidence.assumptions.fundingIncluded,
                      fundingDataComplete: validationEvidence.evidence.assumptions.fundingDataComplete,
                      fundingRates: validationEvidence.evidence.assumptions.fundingRates,
                      fundingRatePages: validationEvidence.evidence.assumptions.fundingPages,
                      fundingMarkPricePages: validationEvidence.evidence.assumptions.fundingMarkPricePages,
                      fundingPriceModel: validationEvidence.evidence.assumptions.fundingPriceModel,
                      terminalPositionPolicy: validationEvidence.evidence.assumptions.terminalPositionPolicy,
                    },
                    bySetup: Object.fromEntries(Object.entries(validationEvidence.evidence.bySetup).map(([name, metrics]) => [name, metricEvidence(metrics)])),
                    byRegime: Object.fromEntries(Object.entries(validationEvidence.evidence.byRegime).map(([name, metrics]) => [name, metricEvidence(metrics)])),
                    byDirection: Object.fromEntries(Object.entries(validationEvidence.evidence.byDirection).map(([name, metrics]) => [name, metricEvidence(metrics)])),
                  },
                  riskDecision: liveRiskDecision,
                  paperTradeId: createdPaperTrade.id,
                  strategyLifecycleStatus: strategyLifecycle.status,
                },
                ...current.filter((item) => item.id !== observedId),
              ].slice(0, 200),
        );
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "Нет данных");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [symbol, interval, profitability, mtfAnalysis, mtfLevels, riskAccount]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(`/api/validation?symbol=${symbol}&interval=${interval}`, { signal: controller.signal })
        .then(async (response) => {
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.error || "Strategy validation unavailable");
          return payload as ValidationPayload;
        })
        .then((payload) => setProfitability((current) => ({ ...current, [`${symbol}:${interval}`]: payload })))
        .catch(() => { /* closed gate is the safe degraded state */ });
    }, 1_000);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [symbol, interval]);
  useEffect(() => {
    const initialTimer = window.setTimeout(load, 600);
    const timer = window.setInterval(load, 30000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
      requestRef.current?.abort();
    };
  }, [load]);
  const handleStreamEvent = (event: StreamEvent) =>
    setMarket((current) => {
      if (event.symbol !== symbol || event.interval !== interval)
        return current;
      const base: Market =
        current && current.symbol === symbol && current.interval === interval
          ? current
          : {
              source: "Bybit public WebSocket",
              receivedAt: event.receivedAt,
              symbol,
              interval,
              status: "loading",
              degraded: ["REST snapshot pending"],
              klines: [],
              orderbook: { b: [], a: [], ts: event.receivedAt },
              ticker: {
                lastPrice: "0",
                price24hPcnt: "0",
                turnover24h: "0",
                fundingRate: "0",
                nextFundingTime: "0",
                openInterest: "0",
              },
              oi: [],
              ratio: [],
              funding: [],
              trades: [],
              liquidations: [],
              health: {},
            };
      if (event.type === "ticker")
        return {
          ...base,
          source: "Bybit public WebSocket",
          receivedAt: event.receivedAt,
          ticker: { ...base.ticker, ...event.data },
          health: { ...base.health, ticker: { status: "live", updatedAt: event.receivedAt } },
        };
      if (event.type === "orderbook")
        return {
          ...base,
          source: "Bybit public WebSocket",
          receivedAt: event.receivedAt,
          orderbook: { b: event.bids, a: event.asks, ts: event.receivedAt },
          health: { ...base.health, orderbook: { status: "live", updatedAt: event.receivedAt } },
        };
      if (event.type === "liquidation")
        return {
          ...base,
          source: "Bybit public WebSocket",
          receivedAt: event.receivedAt,
          liquidations: [...event.items, ...base.liquidations].slice(0, 200),
          health: { ...base.health, liquidations: { status: "live", updatedAt: event.receivedAt } },
        };
      if (event.type === "public-trade")
        return {
          ...base,
          receivedAt: event.receivedAt,
          trades: [...event.items.map((item) => ({ execId: item.id, price: item.price, size: item.size, side: item.side, time: item.time })), ...base.trades].slice(0, 200),
          health: { ...base.health, trades: { status: "live", updatedAt: event.receivedAt } },
        };
      const index = base.klines.findIndex(
        (item) => item[0] === event.candle[0],
      );
      const klines =
        index >= 0
          ? base.klines.map((item, itemIndex) =>
              itemIndex === index ? event.candle : item,
            )
          : [event.candle, ...base.klines].slice(0, 160);
      return {
        ...base,
        source: "Bybit public WebSocket",
        receivedAt: event.receivedAt,
        klines,
        ticker: {
          ...base.ticker,
          lastPrice:
            base.ticker.lastPrice === "0"
              ? event.candle[4]
              : base.ticker.lastPrice,
        },
        health: { ...base.health, klines: { status: "live", updatedAt: event.receivedAt } },
      };
    });
  const stream = useBybitStream(symbol, interval, handleStreamEvent);
  useEffect(() => {
    streamStatusRef.current = stream.status;
  }, [stream.status]);
  const activeMarket =
    market?.symbol === symbol && market.interval === interval ? market : null;
  const candles = parseCandles(activeMarket),
    analysis = analyze(candles, activeMarket);
  const criticalHealth = evaluateCriticalMarketHealth(activeMarket, candles.at(-1) ?? null);
  const liveCandle = activeMarket
    ? normalizeCandles(activeMarket.klines, activeMarket.interval, activeMarket.receivedAt, false).candles.at(-1) ?? null
    : null;
  const activeMtf = mtfAnalysis?.symbol === symbol && mtfAnalysis.setupTimeframe === interval ? mtfAnalysis : null;
  const validationVerdict = validation[`${symbol}:${interval}`];
  const profitabilityEvidence = profitability[`${symbol}:${interval}`];
  const historicalSignals = useMemo(() => profitabilityEvidence ? collectHistoricalSignalOpportunities(symbol, interval, {
    train: profitabilityEvidence.evidence.train,
    validation: profitabilityEvidence.evidence.validation,
    outOfSample: profitabilityEvidence.evidence.outOfSample,
  }) : [], [interval, profitabilityEvidence, symbol]);
  const activeSetupDecision = analysis?.candidate ? profitabilityEvidence?.decision.setupEligibility[analysis.candidate.setup] : null;
  const chartLevels = [
    ...detectLiquidityLevels(candles, interval, activeMarket, 16),
    ...(activeMtf ? mtfLevels.filter((level) => level.sourceTimeframe !== interval) : []),
  ];
  const explanation = explainMarket({ candles, market: activeMarket, levels: chartLevels, mtf: activeMtf, validation: profitabilityEvidence ? {
    status: activeSetupDecision?.status ?? profitabilityEvidence.decision.status,
    liveAllowed: activeSetupDecision?.liveAllowed ?? false,
    expectancyR: activeSetupDecision?.metrics.outOfSample.expectancyR ?? profitabilityEvidence.evidence.outOfSample.expectancyR,
    expectancyCiLow: activeSetupDecision?.metrics.outOfSample.expectancyCiLow ?? profitabilityEvidence.evidence.outOfSample.expectancyCiLow,
    profitFactor: activeSetupDecision?.metrics.outOfSample.profitFactor ?? profitabilityEvidence.evidence.outOfSample.profitFactor,
  } : null });
  const price = +(activeMarket?.ticker.lastPrice || 0),
    change = +(activeMarket?.ticker.price24hPcnt || 0) * 100;
  const explainableScore = Math.round(explanation?.scoreComponents.reduce((sum, component) => sum + component.contribution, 0) ?? 0);
  const displayPlan = analysis?.candidate && price
    ? materializeExecutionPlan(analysis.candidate, price)
    : null;
  const activeRegimeStage = analysis?.candidate?.stages.find((stage) => stage.stage === "regime");
  const activeRiskRewardStage = analysis?.candidate?.stages.find((stage) => stage.stage === "risk-reward");
  const activeProfitabilityFilter = analysis?.candidate && analysis && activeMarket ? evaluateLiveProfitabilityFilter({
    checkedAt: activeMarket.receivedAt,
    data: {
      current: criticalHealth.passed && stream.status !== "stale" && stream.status !== "error",
      reason: criticalHealth.passed ? `Critical data is current; WebSocket ${stream.status}` : criticalHealth.reason,
    },
    closedCandle: {
      used: analysis.last.t + INTERVAL_MS[interval as SupportedInterval] <= activeMarket.receivedAt,
      reason: `Decision candle closed at ${new Date(analysis.last.t + INTERVAL_MS[interval as SupportedInterval]).toISOString()}`,
    },
    regime: { matched: activeRegimeStage?.passed === true, reason: activeRegimeStage?.reason ?? "Strategy regime evidence is unavailable" },
    higherTimeframe: { conflictFree: activeMtf?.allowed === true, reason: activeMtf ? `${activeMtf.verdict}: ${activeMtf.reasons.join(" · ")}` : "Current multi-timeframe evidence is unavailable" },
    executionPlan: displayPlan,
    riskReward: { acceptable: activeRiskRewardStage?.passed === true, reason: activeRiskRewardStage?.reason ?? "Risk/reward evidence is unavailable" },
    setupEligibility: activeSetupDecision,
  }) : null;
  const activeAccountRisk = accountRiskState(riskAccount, signals);
  const activeRiskDecision = displayPlan && activeAccountRisk ? evaluateRisk({
    symbol, correlationGroup: conservativeCryptoCorrelationGroup(), plan: displayPlan, account: activeAccountRisk,
    profitabilityApproved: activeProfitabilityFilter?.liveAllowed === true,
    criticalDataHealthy: criticalHealth.passed,
    executionHealthy: stream.status !== "stale" && stream.status !== "error",
    observedSlippageBps: Number(riskAccount.observedSlippageBps),
  }) : null;
  const activeDataQuality = Math.max(0, 100 - (activeMarket?.degraded.length ?? 0) * 12 - (activeMarket?.status === "live" ? 0 : 20));
  const activePaperBaseline = activeSetupDecision && profitabilityEvidence
    ? paperBacktestReference(activeSetupDecision, profitabilityEvidence.evidence.outOfSample.from, profitabilityEvidence.evidence.outOfSample.to)
    : null;
  const activePaperTrades = analysis?.candidate ? paperTrades.filter((trade) => trade.symbol === symbol && trade.interval === interval && trade.setup === analysis.candidate!.setup && trade.strategyVersion === STRATEGY.version && trade.parameterVersion === STRATEGY.parameterVersion) : [];
  const activeResearchedRegimes = profitabilityEvidence ? Object.entries(profitabilityEvidence.evidence.byRegime)
    .filter(([, metrics]) => metrics.trades > 0).map(([regime]) => regime as MarketRegime) : [];
  const activeDegradation = analysis?.candidate && activePaperBaseline ? evaluateDegradation({
    trades: activePaperTrades, baseline: activePaperBaseline, dataHealthy: criticalHealth.passed && stream.status !== "stale" && stream.status !== "error",
    dataQuality: activeDataQuality, currentRegime: analysis.candidate.regime, researchedRegimes: activeResearchedRegimes,
  }) : null;
  const activePaperQualification = activePaperBaseline ? qualifyPaperTrading(calculatePaperMetrics(activePaperTrades), activePaperBaseline) : null;
  const activeStrategyLifecycle = activeSetupDecision && activeDegradation && activePaperQualification ? deriveStrategyLifecycle({
    validationStatus: activeSetupDecision.status, profitabilityApproved: activeProfitabilityFilter?.liveAllowed === true,
    qualification: activePaperQualification, degradation: activeDegradation,
  }) : null;
  const signalQualified = Boolean(
    analysis?.candidate?.accepted &&
      activeProfitabilityFilter?.liveAllowed &&
      activeRiskDecision?.allowed &&
      (activeStrategyLifecycle?.status === "PAPER_TRADING" || activeStrategyLifecycle?.status === "LIMITED_LIVE"),
  );
  const signalBlockReason = !analysis?.candidate
    ? ""
    : !activeProfitabilityFilter?.liveAllowed
      ? `Profitability Filter: ${activeProfitabilityFilter?.failedReasons.join(" · ") ?? "evaluation unavailable"}`
                : !activeRiskDecision
                  ? "Risk Engine: complete the real account snapshot; live publication is disabled."
                : !activeRiskDecision.allowed
                  ? `Risk Engine: ${activeRiskDecision.reasons.slice(0, 3).join(" · ")}`
                  : !activeStrategyLifecycle
                    ? "Paper lifecycle evidence is unavailable; live publication remains disabled."
                    : activeStrategyLifecycle.status !== "PAPER_TRADING" && activeStrategyLifecycle.status !== "LIMITED_LIVE"
                      ? `${activeStrategyLifecycle.status}: ${activeStrategyLifecycle.reasons.slice(0, 3).join(" · ")}`
                      : "Eligible for paper observation only; live publication remains disabled.";
  const liveAsks: [number, number][] =
    analysis?.asks.map(([price, quantity]) => [price, quantity] as [number, number]) ??
    activeMarket?.orderbook.a.map((item) => [+item[0], +item[1]] as [number, number]) ??
    [];
  const liveBids: [number, number][] =
    analysis?.bids.map(([price, quantity]) => [price, quantity] as [number, number]) ??
    activeMarket?.orderbook.b.map((item) => [+item[0], +item[1]] as [number, number]) ??
    [];
  const selectedTickSize = instruments.find((item) => item.symbol === symbol)?.tickSize ?? 0;
  return (
    <main>
      <Header
        tab={tab}
        setTab={setTab}
        latency={activeMarket && !error ? latency : null}
        streamStatus={stream.status}
        locale={locale}
        setLocale={updateLocale}
      />
      <TickerBar
        symbol={symbol}
        setSymbol={setSymbol}
        instruments={instruments}
        instrumentsLoading={instrumentsLoading}
        instrumentsError={instrumentsError}
        market={activeMarket}
        price={price}
        change={change}
        locale={locale}
      />
      {((error && stream.status !== "connected") ||
        stream.status === "stale" ||
        stream.status === "error") && (
        <div className="warning">
          {locale === "ru" ? "Рыночные данные недоступны или устарели. Новые сигналы приостановлены." : "Market data is unavailable or stale. New signals are paused."} · {error}
          {!error && `WebSocket ${stream.status}`}
        </div>
      )}
      {tab === "Terminal" ? (
        <div className={`workspace${tradingFocus ? " trading-focus" : ""}`}>
          <Watchlist
            symbol={symbol}
            setSymbol={setSymbol}
            instruments={instruments}
            market={activeMarket}
            analysis={analysis}
            change={change}
            locale={locale}
          />
          <section className="center">
            <div className="charthead">
              <div className="timeframes">
                {timeframes.map(([value, label]) => (
                  <button
                    key={value}
                    className={interval === value ? "active" : ""}
                    onClick={() => setTimeframe(value)}
                    aria-pressed={interval === value}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="charttools">
                <span>{tradingFocus ? (locale === "ru" ? "ГРАФИК + СТАКАН" : "CHART + DOM") : (locale === "ru" ? "ПОЛНАЯ АНАЛИТИКА" : "FULL ANALYTICS")}</span>
                <button className={tradingFocus ? "active" : ""} onClick={toggleTradingFocus}>{tradingFocus ? (locale === "ru" ? "ПОКАЗАТЬ АНАЛИТИКУ" : "SHOW ANALYTICS") : (locale === "ru" ? "ФОКУС НА ТОРГОВЛЕ" : "TRADING FOCUS")}</button>
              </div>
            </div>
            <MarketReadStrip explanation={explanation} locale={locale} />
            {loading && !activeMarket ? (
              <div className="chart-loading">Подключение к Bybit…</div>
            ) : activeMarket ? (
              <MarketChart
                symbol={symbol}
                interval={interval as SupportedInterval}
                livePrice={price}
              fundingRate={Number(activeMarket?.ticker.fundingRate || 0)}
              analysis={analysis}
              liveCandle={liveCandle}
              levels={chartLevels}
              market={activeMarket}
              signals={signals}
              historicalSignals={historicalSignals}
              orderFlowBars={stream.orderFlowBars}
              liquidityHeatmap={stream.liquidityHeatmap}
              whaleTracker={stream.whaleTracker}
              whaleSettings={whaleSettings}
            />
            ) : (
              <div className="chart-loading">
                {activeMarket
                  ? `Collecting validated candles · ${candles.length}/30`
                  : "Waiting for the first validated market event…"}
              </div>
            )}
            <div className="chartfoot">
              <span>{locale === "ru" ? "ОЦЕНОЧНЫЕ ГИПОТЕЗЫ ЛИКВИДНОСТИ · НЕ ГАРАНТИРОВАННЫЕ ОРДЕРА" : "ESTIMATED LIQUIDITY HYPOTHESES · NOT GUARANTEED ORDERS"}</span>
              <span>{locale === "ru" ? "Анализ закрытой свечи" : "Closed-candle analysis"} · {interval === "D" ? "1D" : `${interval}m`}</span>
            </div>
            <div className="terminal-research-panels">
              <WhaleTrackerPanel symbol={symbol} interval={interval} snapshot={stream.whaleTracker} settings={whaleSettings} onSettings={updateWhaleSettings} />
              <MultiTimeframePanel symbol={symbol} interval={interval} onLevels={setMtfLevels} onAnalysis={setMtfAnalysis} />
              <WhyPriceMoving explanation={explanation} />
              <div className="analysis">
              <div className="score">
                <div
                  className="ring"
                  style={
                    {
                      "--score": `${explainableScore}%`,
                    } as React.CSSProperties
                  }
                >
                  <b>{explainableScore}</b>
                  <small>/100</small>
                </div>
                <div>
                  <small>{locale === "ru" ? "ОЦЕНКА СИГНАЛА" : "SIGNAL SCORE"}</small>
                  <b>
                    {signalQualified ? (locale === "ru" ? "ПРОВЕРКИ ПРОЙДЕНЫ" : "PAPER GATES PASSED") : (locale === "ru" ? "ОЖИДАНИЕ" : "WAITING")}
                  </b>
                  <p>{locale === "ru" ? "Правиловая модель совпадения факторов" : "Rule-based confluence model"}</p>
                </div>
              </div>
              <div className="signal" title={analysis?.candidate && !signalQualified ? signalBlockReason : undefined}>
                <small>{locale === "ru" ? "НАБЛЮДАЕМЫЙ СЦЕНАРИЙ" : "PAPER SCENARIO"}</small>
                <b>
                  {analysis?.candidate && !signalQualified
                    ? `FILTERED · ${analysis.candidate.setup}`
                    : analysis?.signal || "ANALYZING"}
                </b>
                <p>
                  {analysis?.candidate && !signalQualified
                    ? analysis.candidate.rejectionReasons.length
                      ? analysis.candidate.rejectionReasons.join(" · ")
                      : activeMtf && !activeMtf.allowed
                        ? `MTF: ${activeMtf.verdict}. ${activeMtf.reasons.slice(0, 2).join(" · ")}`
                      : signalBlockReason
                    : signalQualified
                      ? `Paper observation eligible. ${activeStrategyLifecycle?.status}; no live order is authorized.`
                      : `No supported setup on the latest closed candle. Manual report: ${validationVerdict ?? "NOT RUN"}.`}
                </p>
              </div>
              <div className="risk">
                <small>{locale === "ru" ? "КАРТА РИСКА" : "RISK MAP"}</small>
                <p>
                  <span>{locale === "ru" ? "ВХОД" : "ENTRY"}</span>
                  <b>{displayPlan ? formatPrice(displayPlan.entry) : "—"}</b>
                </p>
                <p>
                  <span>{locale === "ru" ? "ИНВАЛИДАЦИЯ" : "INVALIDATION"}</span>
                  <b>{displayPlan ? formatPrice(displayPlan.stop) : "—"}</b>
                </p>
                <p>
                  <span>{locale === "ru" ? "ЦЕЛЬ" : "TARGET"}</span>
                  <b>{displayPlan ? formatPrice(displayPlan.target) : "—"}</b>
                </p>
                <p>
                  <span>{locale === "ru" ? "СТАТУС РИСКА" : "RISK STATUS"}</span>
                  <b className={activeRiskDecision?.allowed ? "green" : "purple"}>{activeRiskDecision?.status ?? "INPUT REQUIRED"}</b>
                </p>
                <p>
                  <span>{locale === "ru" ? "РАЗМЕР ПОЗИЦИИ" : "POSITION SIZE"}</span>
                  <b>{activeRiskDecision ? activeRiskDecision.calculations.positionSize.toFixed(6) : "—"}</b>
                </p>
                <p>
                  <span>{locale === "ru" ? "ЖИЗНЕННЫЙ ЦИКЛ" : "LIFECYCLE"}</span>
                  <b>{activeStrategyLifecycle?.status ?? "NOT READY"}</b>
                </p>
              </div>
              </div>
            </div>
          </section>
          <OrderFlowWorkspace symbol={symbol} bids={liveBids} asks={liveAsks} lastPrice={price} imbalance={analysis?.imbalance ?? 0} tickSize={selectedTickSize} trades={stream.tradeTape} events={stream.orderFlowEvents} health={stream.orderBookHealth} locale={locale} />
        </div>
      ) : (
        <div className="feature-shell">
          {tab === "Order Flow" && <OrderFlowWorkspace symbol={symbol} bids={liveBids} asks={liveAsks} lastPrice={price} imbalance={analysis?.imbalance ?? 0} tickSize={selectedTickSize} trades={stream.tradeTape} events={stream.orderFlowEvents} health={stream.orderBookHealth} locale={locale} full />}{" "}
          {tab === "Scanner" && (
            <ScannerView
              onOpen={() => setTab("Terminal")}
              locale={locale}
            />
          )}{" "}
          {tab === "Signals" && <SignalsView records={signals} historicalRecords={historicalSignals} locale={locale} />}{" "}
          {tab === "Paper" && <PaperTradingView trades={paperTrades} lifecycle={activeStrategyLifecycle} degradation={activeDegradation} qualification={activePaperQualification} persistence={journalSync} locale={locale} />}{" "}
          {tab === "Diagnostics" && <DiagnosticsView analysis={analysis} locale={locale} />}{" "}
          {tab === "Data Health" && <DataHealthView market={activeMarket} streamStatus={stream.status} orderBookHealth={stream.orderBookHealth} locale={locale} />}{" "}
          {tab === "Risk" && <RiskView draft={riskAccount} decision={activeRiskDecision} onChange={(field, value) => setRiskAccount((current) => ({ ...current, [field]: value }))} locale={locale} />}{" "}
          {tab === "Backtest" && (
            <AdvancedBacktestView
              symbol={symbol}
              interval={interval}
              onValidated={(result) =>
                setValidation((current) => ({
                  ...current,
                  [`${result.symbol}:${result.interval}`]: result.verdict,
                }))
              }
            />
          )}
        </div>
      )}
      <Footer error={error} analysis={analysis} streamStatus={stream.status} />
    </main>
  );
}

function Header({
  tab,
  setTab,
  latency,
  streamStatus,
  locale,
  setLocale,
}: {
  tab: (typeof tabs)[number];
  setTab: (tab: (typeof tabs)[number]) => void;
  latency: number | null;
  streamStatus: StreamStatus;
  locale: "en" | "ru";
  setLocale: (locale: "en" | "ru") => void;
}) {
  return (
    <header>
      <div className="brand">
        <span className="brandmark">A</span>
        <div>
          <b>AXIOM FLOW</b>
          <small>{locale === "ru" ? "АНАЛИТИКА ЛИКВИДНОСТИ" : "LIQUIDITY INTELLIGENCE"}</small>
        </div>
      </div>
      <nav aria-label={locale === "ru" ? "Разделы терминала" : "Terminal sections"}>
        {tabs.map((item) => (
          <button
            type="button"
            className={tab === item ? "active" : ""}
            onClick={() => setTab(item)}
            aria-pressed={tab === item}
            key={item}
          >
            {locale === "ru" ? ({ Terminal: "Терминал", Scanner: "Сканер", Signals: "Сигналы", Paper: "Симуляция", Diagnostics: "Диагностика", "Data Health": "Данные", Risk: "Риск", Backtest: "Бэктест" } as Record<string, string>)[item] : item}
          </button>
        ))}
      </nav>
      <label className="language-select"><span>{locale === "ru" ? "Язык" : "Language"}</span><select aria-label={locale === "ru" ? "Язык приложения" : "Application language"} value={locale} onChange={(event) => setLocale(event.target.value as "en" | "ru")}><option value="en">EN</option><option value="ru">RU</option></select></label>
      <div className="status">
        <i className={streamStatus !== "connected" ? "bad" : ""} />
        {streamStatus.toUpperCase()}
        <span>{latency === null ? "—" : `${latency}ms`}</span>
      </div>
    </header>
  );
}
function TickerBar({
  symbol,
  setSymbol,
  instruments,
  instrumentsLoading,
  instrumentsError,
  market,
  price,
  change,
  locale,
}: {
  symbol: string;
  setSymbol: (value: string) => void;
  instruments: PerpetualInstrument[];
  instrumentsLoading: boolean;
  instrumentsError: string;
  market: Market | null;
  price: number;
  change: number;
  locale: "en" | "ru";
}) {
  return (
    <section className="tickerbar">
      <div className="selector">
        <MarketSelector symbol={symbol} instruments={instruments} loading={instrumentsLoading} error={instrumentsError} locale={locale} onSelect={setSymbol} />
      </div>
      <div className="quote">
        <b>{price ? formatPrice(price) : "—"}</b>
        <span className={change >= 0 ? "green" : "red"}>
          {price ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}%` : "—"}
        </span>
      </div>
      <Metric
        label={locale === "ru" ? "ОБОРОТ ЗА 24Ч" : "24H TURNOVER"}
        value={market ? compact(+market.ticker.turnover24h) : "—"}
      />
      <Metric
        label={locale === "ru" ? "ОТКРЫТЫЙ ИНТЕРЕС" : "OPEN INTEREST"}
        value={
          market ? `$${compact(Number(market.ticker.openInterestValue) || +market.ticker.openInterest * price)}` : "—"
        }
        accent
      />
      <Metric
        label={locale === "ru" ? "ФАНДИНГ / 8Ч" : "FUNDING / 8H"}
        value={
          market ? `${(+market.ticker.fundingRate * 100).toFixed(4)}%` : "—"
        }
      />
      <div className="source">
        <small>{locale === "ru" ? "ИСТОЧНИК ДАННЫХ" : "DATA SOURCE"}</small>
        <b>{market ? (locale === "ru" ? "BYBIT · РЕАЛЬНОЕ ВРЕМЯ" : "BYBIT · REAL-TIME") : (locale === "ru" ? "ОЖИДАНИЕ BYBIT" : "AWAITING BYBIT")}</b>
      </div>
    </section>
  );
}
function Watchlist({
  symbol,
  setSymbol,
  instruments,
  market,
  analysis,
  change,
  locale,
}: {
  symbol: string;
  setSymbol: (value: string) => void;
  instruments: PerpetualInstrument[];
  market: Market | null;
  analysis: ReturnType<typeof analyze>;
  change: number;
  locale: "en" | "ru";
}) {
  const marketSymbols = instruments.length
    ? [...new Set([symbol, ...instruments.slice(0, 14).map((item) => item.symbol)])].slice(0, 14)
    : [...SUPPORTED_SYMBOLS];
  return (
    <aside className="watch">
      <div className="panel-title">{locale === "ru" ? "СПИСОК РЫНКОВ" : "WATCHLIST"}</div>
      {marketSymbols.map((item, index) => {
        const instrument = instruments.find((candidate) => candidate.symbol === item);
        return (
        <button
          className={`watchrow ${symbol === item ? "chosen" : ""}`}
          onClick={() => setSymbol(item)}
          key={item}
        >
          <span className="coin">
            {index === 0 ? "₿" : index === 1 ? "Ξ" : "◆"}
          </span>
          <span>
            <b>{instrument?.baseCoin ?? item.replace(/USDT$|USDC$|PERP$/, "")}</b>
            <small>{locale === "ru" ? "БЕССРОЧНЫЙ" : "PERPETUAL"}</small>
          </span>
          <span
            className={
              symbol === item && market ? (change >= 0 ? "green" : "red") : ""
            }
          >
            {symbol === item && market
              ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`
              : "—"}
          </span>
        </button>
        );
      })}
      <div className="regime">
        <small>{locale === "ru" ? "РЕЖИМ РЫНКА · РАСЧЁТНЫЙ" : "MARKET REGIME · CALCULATED"}</small>
        <b>{analysis?.regime ?? "AWAITING DATA"}</b>
        <p>
          {analysis
            ? `Volume impulse ${analysis.volRatio.toFixed(2)}× · momentum ${analysis.momentum.toFixed(2)}%`
            : locale === "ru" ? "Нужны проверенные свечи и объём" : "Requires validated candles and volume"}
        </p>
      </div>
      <div className="levels">
        <small>{locale === "ru" ? "КЛЮЧЕВАЯ ЛИКВИДНОСТЬ · РАСЧЁТНАЯ" : "KEY LIQUIDITY · CALCULATED"}</small>
        <p>
          <span>{locale === "ru" ? "ВЕРХ" : "UPPER"}</span>
          <b>{analysis ? formatPrice(analysis.upper) : "—"}</b>
        </p>
        <p>
          <span>{locale === "ru" ? "НИЗ" : "LOWER"}</span>
          <b>{analysis ? formatPrice(analysis.lower) : "—"}</b>
        </p>
      </div>
    </aside>
  );
}
function Footer({
  error,
  analysis,
  streamStatus,
}: {
  error: string;
  analysis: ReturnType<typeof analyze>;
  streamStatus: StreamStatus;
}) {
  return (
    <footer>
      <span>
        <i className={error ? "bad" : ""} /> REST {error ? "DEGRADED" : "READY"}
      </span>
      <span>
        WS{" "}
        <b
          className={
            streamStatus === "connected"
              ? "green"
              : streamStatus === "stale" || streamStatus === "error"
                ? "red"
                : "purple"
          }
        >
          {streamStatus.toUpperCase()}
        </b>
      </span>
      <span>
        OI Δ{" "}
        <b className={(analysis?.oiChange || 0) >= 0 ? "green" : "red"}>
          {analysis
            ? `${analysis.oiChange >= 0 ? "+" : ""}${analysis.oiChange.toFixed(2)}%`
            : "—"}
        </b>
      </span>
      <span>
        VOLUME IMPULSE{" "}
        <b>{analysis ? `${analysis.volRatio.toFixed(2)}×` : "—"}</b>
      </span>
      <span>Calculated analytics · not financial advice</span>
      <time suppressHydrationWarning>
        {new Date().toLocaleTimeString("ru-RU", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })}{" "}
        MSK
      </time>
    </footer>
  );
}
function Metric({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="metric">
      <small>{label}</small>
      <b className={accent ? "purple" : ""}>{value}</b>
    </div>
  );
}
