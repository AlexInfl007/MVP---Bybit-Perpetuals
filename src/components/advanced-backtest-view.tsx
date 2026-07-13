"use client";
import { useEffect, useEffectEvent, useState } from "react";
import type {
  AdvancedBacktestResult,
  BacktestMetrics,
} from "@/lib/backtest-engine";

export function AdvancedBacktestView({
  symbol,
  interval,
  onValidated,
}: {
  symbol: string;
  interval: string;
  onValidated: (result: AdvancedBacktestResult) => void;
}) {
  const [candleTarget, setCandleTarget] = useState(30_000);
  const key = `${symbol}:${interval}:${candleTarget}`;
  const [state, setState] = useState<{
    key: string;
    result?: AdvancedBacktestResult;
    error?: string;
  }>({ key: "" });
  const [refresh, setRefresh] = useState(0);
  const reportValidation = useEffectEvent(onValidated);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch(
          `/api/backtest?symbol=${symbol}&interval=${interval}&candles=${candleTarget}`,
          { signal: controller.signal },
        );
        const payload = await response.json();
        if (!response.ok)
          throw new Error(payload.error || "Backtest unavailable");
        const result = payload as AdvancedBacktestResult;
        setState({ key, result });
        reportValidation(result);
      } catch (error) {
        if (!controller.signal.aborted)
          setState({
            key,
            error:
              error instanceof Error ? error.message : "Backtest unavailable",
          });
      }
    };
    void load();
    return () => controller.abort();
  }, [symbol, interval, candleTarget, key, refresh]);
  const result = state.key === key ? state.result : undefined,
    error = state.key === key ? state.error : undefined;
  if (!result)
    return (
      <section className="feature-view">
        <div className="view-heading">
          <div>
            <small>WALK-FORWARD VALIDATION</small>
            <h2>Historical expectancy engine</h2>
            <p>
              {symbol} · {interval}m · server-side pagination for {candleTarget.toLocaleString()} closed Bybit candles
            </p>
          </div>
          <div className="backtest-controls">
            <select value={candleTarget} onChange={(event) => setCandleTarget(Number(event.target.value))} aria-label="Backtest candle count">
              <option value={15000}>15,000 candles</option>
              <option value={30000}>30,000 candles</option>
              <option value={50000}>50,000 candles</option>
            </select>
            <button onClick={() => setRefresh((value) => value + 1)}>
              {error ? "RETRY" : "LOADING…"}
            </button>
          </div>
        </div>
        <div className="empty-state">
          <i>{error ? "!" : "◇"}</i>
          <p>
            {error ||
              "Loading paginated history and calculating out-of-sample metrics…"}
          </p>
        </div>
      </section>
    );
  const metrics = result.outOfSample;
  const cards = [
    ["OOS TRADES", metrics.trades],
    ["OOS WIN RATE", `${metrics.winRate.toFixed(1)}%`],
    [
      "OOS EXPECTANCY",
      `${metrics.expectancyR >= 0 ? "+" : ""}${metrics.expectancyR.toFixed(2)}R`,
    ],
    ["PROFIT FACTOR", metrics.profitFactor.toFixed(2)],
    [
      "NET RESULT",
      `${metrics.netR >= 0 ? "+" : ""}${metrics.netR.toFixed(1)}R`,
    ],
    ["MAX DRAWDOWN", `${metrics.maxDrawdownR.toFixed(1)}R`],
    ["SAMPLE CONFIDENCE", `${result.confidence.toFixed(0)}%`],
    ["CANDLES", result.candles.toLocaleString()],
  ];
  return (
    <section className="feature-view">
      <div className="view-heading">
        <div>
          <small>OUT-OF-SAMPLE VALIDATION</small>
          <h2>Historical expectancy engine</h2>
          <p>
            {result.symbol} · {result.interval}m ·{" "}
            {new Date(result.from).toLocaleDateString("ru-RU")} —{" "}
            {new Date(result.to).toLocaleDateString("ru-RU")}
          </p>
        </div>
        <div className="backtest-controls">
          <select value={candleTarget} onChange={(event) => setCandleTarget(Number(event.target.value))} aria-label="Backtest candle count">
            <option value={15000}>15,000 candles</option>
            <option value={30000}>30,000 candles</option>
            <option value={50000}>50,000 candles</option>
          </select>
          <span className={`verdict verdict-${result.verdict.toLowerCase()}`}>
            {result.verdict.replaceAll("_", " ")}
          </span>
        </div>
      </div>
      <div className="stat-grid stat-grid-extended">
        {cards.map(([label, value]) => (
          <div className="stat-card" key={label}>
            <small>{label}</small>
            <b>{value}</b>
          </div>
        ))}
      </div>
      <div className="validation-grid">
        <MetricBlock title="TRAIN · 60%" metrics={result.train} />
        <MetricBlock title="VALIDATION · 20%" metrics={result.validation} />
        <MetricBlock title="UNTOUCHED TEST · 20%" metrics={result.outOfSample} />
        <div className="validation-card">
          <small>QUALITY GATE</small>
          <p>
            PASS requires positive validation and untouched-test expectancy,
            profit factor ≥1.10 and at least two positive walk-forward folds.
          </p>
          <b className={result.verdict === "PASS" ? "green" : "red"}>
            {result.verdict === "PASS"
              ? "HISTORICAL EDGE DETECTED"
              : "NEW SIGNALS SHOULD REMAIN FILTERED"}
          </b>
          {result.overfitWarning && (
            <em>Train-positive / OOS-negative: possible overfit.</em>
          )}
        </div>
      </div>
      <div className="backtest-detail">
        <div>
          <small>ENTRY MODEL</small>
          <p>
            Trend-aligned liquidity reclaim or volume breakout. Entry is the
            next candle open to avoid look-ahead bias.
          </p>
        </div>
        <div>
          <small>COST MODEL</small>
          <p>
            {result.assumptions.feeBpsPerSide} bps fee + {result.assumptions.slippageBpsPerSide} bps slippage + {result.assumptions.spreadBpsPerSide} bps half-spread per side. Funding is not included because matching historical funding to every holding interval is not yet implemented.
          </p>
        </div>
        <div>
          <small>RISK MODEL</small>
          <p>
            ATR-aware stop, 2R target, maximum{" "}
            {result.assumptions.maxHoldingCandles} candles. Same-candle
            stop/target resolves as stop.
          </p>
        </div>
      </div>
      <div className="walk-forward">
        <small>WALK-FORWARD · EXPANDING WINDOW</small>
        {result.walkForward.map((fold, index) => (
          <div className="walk-row" key={fold.testFrom}>
            <span>FOLD {index + 1}</span>
            <span>{new Date(fold.testFrom).toLocaleDateString("ru-RU")} — {new Date(fold.testTo).toLocaleDateString("ru-RU")}</span>
            <b>{fold.test.trades} trades</b>
            <b className={fold.test.expectancyR > 0 ? "green" : "red"}>{fold.test.expectancyR.toFixed(2)}R</b>
          </div>
        ))}
      </div>
      <div className="outcome">
        <span>
          Average win <b className="green">{metrics.averageWinR.toFixed(2)}R</b>
        </span>
        <span>
          Average loss{" "}
          <b className="red">−{metrics.averageLossR.toFixed(2)}R</b>
        </span>
        <span>
          This is historical evidence, not a guarantee of future returns.
        </span>
      </div>
    </section>
  );
}

function MetricBlock({
  title,
  metrics,
}: {
  title: string;
  metrics: BacktestMetrics;
}) {
  return (
    <div className="validation-card">
      <small>{title}</small>
      <p>
        <span>Trades</span>
        <b>{metrics.trades}</b>
      </p>
      <p>
        <span>Expectancy</span>
        <b className={metrics.expectancyR > 0 ? "green" : "red"}>
          {metrics.expectancyR.toFixed(2)}R
        </b>
      </p>
      <p>
        <span>Profit factor</span>
        <b>{metrics.profitFactor.toFixed(2)}</b>
      </p>
      <p>
        <span>Drawdown</span>
        <b>{metrics.maxDrawdownR.toFixed(1)}R</b>
      </p>
    </div>
  );
}
