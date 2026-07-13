"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ScannerView,
  SignalsView,
  type SignalRecord,
} from "@/components/terminal-views";
import { AdvancedBacktestView } from "@/components/advanced-backtest-view";
import type { AdvancedBacktestResult } from "@/lib/backtest-engine";
import {
  analyze,
  compact,
  formatPrice,
  parseCandles,
  type Candle,
  type Market,
} from "@/lib/market";
import {
  useBybitStream,
  type StreamEvent,
  type StreamStatus,
} from "@/hooks/use-bybit-stream";

const tabs = ["Terminal", "Scanner", "Signals", "Backtest"] as const;
const timeframes = [
  ["1", "1m"],
  ["5", "5m"],
  ["15", "15m"],
  ["60", "1h"],
] as const;
const symbols = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "DOGEUSDT",
  "TONUSDT",
  "ADAUSDT",
] as const;

function CandleChart({
  candles,
  upper,
  lower,
}: {
  candles: Candle[];
  upper: number;
  lower: number;
}) {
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
    >
      <defs>
        <linearGradient id="zone-fade" x1="0" y1="0" x2="1" y2="0">
          <stop stopColor="#7c5cff" stopOpacity=".28" />
          <stop offset="1" stopColor="#7c5cff" stopOpacity=".03" />
        </linearGradient>
      </defs>
      {[0.2, 0.4, 0.6, 0.8].map((point) => (
        <line
          key={point}
          x1="0"
          x2={width}
          y1={height * point}
          y2={height * point}
          className="grid"
        />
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
  const [symbol, setSymbol] = useState("BTCUSDT"),
    [interval, setTimeframe] = useState("15"),
    [market, setMarket] = useState<Market | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [latency, setLatency] = useState(0),
    [tab, setTab] = useState<(typeof tabs)[number]>("Terminal"),
    [signals, setSignals] = useState<SignalRecord[]>([]),
    [validation, setValidation] = useState<
      Record<string, AdvancedBacktestResult["verdict"]>
    >({});
  const requestRef = useRef<AbortController | null>(null);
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
      setMarket((current) => {
        if (
          !current ||
          current.symbol !== symbol ||
          current.interval !== interval
        )
          return nextMarket;
        const liveCandle = current.klines[0];
        const klines = liveCandle
          ? [
              liveCandle,
              ...nextMarket.klines.filter((item) => item[0] !== liveCandle[0]),
            ].slice(0, 160)
          : nextMarket.klines;
        return {
          ...nextMarket,
          source: current.source.includes("WebSocket")
            ? "Bybit REST + WebSocket"
            : nextMarket.source,
          receivedAt: Math.max(current.receivedAt, nextMarket.receivedAt),
          ticker: current.source.includes("WebSocket")
            ? current.ticker
            : nextMarket.ticker,
          orderbook: current.source.includes("WebSocket")
            ? current.orderbook
            : nextMarket.orderbook,
          klines,
        };
      });
      setError("");
      setLatency(Math.round(performance.now() - started));
      const nextAnalysis = analyze(parseCandles(nextMarket), nextMarket);
      const validationKey = `${symbol}:${interval}`;
      if (
        nextAnalysis &&
        nextAnalysis.score >= 70 &&
        nextAnalysis.signal !== "WAIT FOR CONFIRMATION" &&
        validation[validationKey] === "PASS"
      ) {
        const id = `${symbol}-${interval}-${nextAnalysis.last.t}-${nextAnalysis.signal}`;
        setSignals((current) =>
          current.some((item) => item.id === id)
            ? current
            : [
                {
                  id,
                  symbol,
                  interval,
                  signal: nextAnalysis.signal,
                  score: nextAnalysis.score,
                  price: nextAnalysis.last.c,
                  createdAt: nextMarket.receivedAt,
                },
                ...current,
              ].slice(0, 50),
        );
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "Нет данных");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [symbol, interval, validation]);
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
            };
      if (event.type === "ticker")
        return {
          ...base,
          source: "Bybit public WebSocket",
          receivedAt: event.receivedAt,
          ticker: { ...base.ticker, ...event.data },
        };
      if (event.type === "orderbook")
        return {
          ...base,
          source: "Bybit public WebSocket",
          receivedAt: event.receivedAt,
          orderbook: { b: event.bids, a: event.asks, ts: event.receivedAt },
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
      };
    });
  const stream = useBybitStream(symbol, interval, handleStreamEvent);
  const activeMarket =
    market?.symbol === symbol && market.interval === interval ? market : null;
  const candles = parseCandles(activeMarket),
    analysis = analyze(candles, activeMarket);
  const price = +(activeMarket?.ticker.lastPrice || 0),
    change = +(activeMarket?.ticker.price24hPcnt || 0) * 100;
  const validationVerdict = validation[`${symbol}:${interval}`];
  const signalQualified = Boolean(
    analysis && analysis.score >= 70 && validationVerdict === "PASS",
  );
  const liveAsks =
    analysis?.asks ??
    activeMarket?.orderbook.a.map((item) => [+item[0], +item[1]]) ??
    [];
  const liveBids =
    analysis?.bids ??
    activeMarket?.orderbook.b.map((item) => [+item[0], +item[1]]) ??
    [];
  const orderRows = activeMarket
      ? [
          ...liveAsks
            .slice(0, 10)
            .reverse()
            .map((item) => ({
              side: "ask",
              price: item[0],
              quantity: item[1],
            })),
          ...liveBids.slice(0, 10).map((item) => ({
            side: "bid",
            price: item[0],
            quantity: item[1],
          })),
        ]
      : [],
    maxQuantity = Math.max(1, ...orderRows.map((item) => item.quantity));
  return (
    <main>
      <Header
        tab={tab}
        setTab={setTab}
        latency={activeMarket && !error ? latency : null}
        streamStatus={stream.status}
      />
      <TickerBar
        symbol={symbol}
        setSymbol={setSymbol}
        market={activeMarket}
        price={price}
        change={change}
      />
      {((error && stream.status !== "connected") ||
        stream.status === "stale" ||
        stream.status === "error") && (
        <div className="warning">
          Market data is unavailable or stale. New signals are paused. · {error}
          {!error && `WebSocket ${stream.status}`}
        </div>
      )}
      {tab === "Terminal" ? (
        <div className="workspace">
          <Watchlist
            symbol={symbol}
            setSymbol={setSymbol}
            market={activeMarket}
            analysis={analysis}
            change={change}
          />
          <section className="center">
            <div className="charthead">
              <div className="timeframes">
                {timeframes.map(([value, label]) => (
                  <button
                    key={value}
                    className={interval === value ? "active" : ""}
                    onClick={() => setTimeframe(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="charttools">
                <span>CALCULATED OVERLAYS</span>
              </div>
            </div>
            {loading && !activeMarket ? (
              <div className="chart-loading">Подключение к Bybit…</div>
            ) : analysis ? (
              <CandleChart
                candles={candles}
                upper={analysis.upper}
                lower={analysis.lower}
              />
            ) : (
              <div className="chart-loading">
                {activeMarket
                  ? `Collecting validated candles · ${candles.length}/30`
                  : "Waiting for the first validated market event…"}
              </div>
            )}
            <div className="chartfoot">
              <span>CALCULATED LIQUIDITY ZONES</span>
              <span>Live candles · {interval}m</span>
            </div>
            <div className="analysis">
              <div className="score">
                <div
                  className="ring"
                  style={
                    {
                      "--score": `${analysis?.score || 0}%`,
                    } as React.CSSProperties
                  }
                >
                  <b>{analysis?.score || 0}</b>
                  <small>/100</small>
                </div>
                <div>
                  <small>SIGNAL SCORE</small>
                  <b>
                    {signalQualified
                      ? "HIGH CONVICTION"
                      : analysis && analysis.score >= 70
                        ? "VALIDATION REQUIRED"
                        : "WAITING"}
                  </b>
                  <p>Rule-based confluence model</p>
                </div>
              </div>
              <div className="signal">
                <small>ACTIVE SCENARIO</small>
                <b>
                  {analysis && analysis.score >= 70 && !signalQualified
                    ? `FILTERED · ${analysis.signal}`
                    : analysis?.signal || "ANALYZING"}
                </b>
                <p>
                  {analysis && analysis.score >= 70 && !signalQualified
                    ? `Historical gate: ${validationVerdict ?? "NOT RUN"}. Open Backtest to validate out-of-sample expectancy.`
                    : analysis?.signal.includes("LONG")
                      ? "Volume, structure and order book support align."
                      : "No high-quality entry is confirmed."}
                </p>
              </div>
              <div className="risk">
                <small>RISK MAP</small>
                <p>
                  <span>ENTRY</span>
                  <b>{analysis ? formatPrice(analysis.last.c) : "—"}</b>
                </p>
                <p>
                  <span>INVALIDATION</span>
                  <b>{analysis ? formatPrice(analysis.lower * 0.998) : "—"}</b>
                </p>
                <p>
                  <span>TARGET</span>
                  <b>{analysis ? formatPrice(analysis.upper) : "—"}</b>
                </p>
              </div>
            </div>
          </section>
          <aside className="orderbook">
            <div className="panel-title">
              ORDER BOOK <span>LIVE</span>
            </div>
            <div className="obhead">
              <span>PRICE (USDT)</span>
              <span>SIZE</span>
            </div>
            <div className="obrows">
              {orderRows.map((row) => (
                <div
                  className={`obrow ${row.side}`}
                  key={`${row.side}-${row.price}`}
                >
                  <i
                    style={{ width: `${(row.quantity / maxQuantity) * 100}%` }}
                  />
                  <span>{formatPrice(row.price)}</span>
                  <b>{row.quantity.toFixed(3)}</b>
                </div>
              ))}
            </div>
            <div className="mid">
              <b>{price ? formatPrice(price) : "—"}</b>
              <span>Mark price</span>
            </div>
            <div className="imb">
              <small>BOOK IMBALANCE</small>
              <div>
                <i
                  style={{ width: `${((analysis?.imbalance || 0) + 1) * 50}%` }}
                />
              </div>
              <p>
                <span>
                  BIDS{" "}
                  {analysis ? ((analysis.imbalance + 1) * 50).toFixed(0) : 50}%
                </span>
                <span>
                  ASKS{" "}
                  {analysis ? ((1 - analysis.imbalance) * 50).toFixed(0) : 50}%
                </span>
              </p>
            </div>
          </aside>
        </div>
      ) : (
        <div className="feature-shell">
          {tab === "Scanner" && (
            <ScannerView
              market={activeMarket}
              analysis={analysis}
              onOpen={() => setTab("Terminal")}
            />
          )}{" "}
          {tab === "Signals" && <SignalsView records={signals} />}{" "}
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
}: {
  tab: (typeof tabs)[number];
  setTab: (tab: (typeof tabs)[number]) => void;
  latency: number | null;
  streamStatus: StreamStatus;
}) {
  return (
    <header>
      <div className="brand">
        <span className="brandmark">A</span>
        <div>
          <b>AXIOM FLOW</b>
          <small>LIQUIDITY INTELLIGENCE</small>
        </div>
      </div>
      <nav>
        {tabs.map((item) => (
          <button
            className={tab === item ? "active" : ""}
            onClick={() => setTab(item)}
            key={item}
          >
            {item}
          </button>
        ))}
      </nav>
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
  market,
  price,
  change,
}: {
  symbol: string;
  setSymbol: (value: string) => void;
  market: Market | null;
  price: number;
  change: number;
}) {
  return (
    <section className="tickerbar">
      <div className="selector">
        <strong>{symbol.replace("USDT", "")}</strong>
        <span>/ USDT</span>
        <select
          aria-label="Торговая пара"
          value={symbol}
          onChange={(event) => setSymbol(event.target.value)}
        >
          {symbols.map((item) => (
            <option key={item}>{item}</option>
          ))}
        </select>
      </div>
      <div className="quote">
        <b>{price ? formatPrice(price) : "—"}</b>
        <span className={change >= 0 ? "green" : "red"}>
          {price ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}%` : "—"}
        </span>
      </div>
      <Metric
        label="24H TURNOVER"
        value={market ? compact(+market.ticker.turnover24h) : "—"}
      />
      <Metric
        label="OPEN INTEREST"
        value={
          market ? `$${compact(+market.ticker.openInterest * price)}` : "—"
        }
        accent
      />
      <Metric
        label="FUNDING / 8H"
        value={
          market ? `${(+market.ticker.fundingRate * 100).toFixed(4)}%` : "—"
        }
      />
      <div className="source">
        <small>DATA SOURCE</small>
        <b>{market ? "BYBIT · REAL-TIME" : "AWAITING BYBIT"}</b>
      </div>
    </section>
  );
}
function Watchlist({
  symbol,
  setSymbol,
  market,
  analysis,
  change,
}: {
  symbol: string;
  setSymbol: (value: string) => void;
  market: Market | null;
  analysis: ReturnType<typeof analyze>;
  change: number;
}) {
  return (
    <aside className="watch">
      <div className="panel-title">WATCHLIST</div>
      {symbols.map((item, index) => (
        <button
          className={`watchrow ${symbol === item ? "chosen" : ""}`}
          onClick={() => setSymbol(item)}
          key={item}
        >
          <span className="coin">
            {index === 0 ? "₿" : index === 1 ? "Ξ" : "◆"}
          </span>
          <span>
            <b>{item.replace("USDT", "")}</b>
            <small>PERPETUAL</small>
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
      ))}
      <div className="regime">
        <small>MARKET REGIME · CALCULATED</small>
        <b>{analysis?.regime ?? "AWAITING DATA"}</b>
        <p>
          {analysis
            ? `Volume impulse ${analysis.volRatio.toFixed(2)}× · momentum ${analysis.momentum.toFixed(2)}%`
            : "Requires validated candles and volume"}
        </p>
      </div>
      <div className="levels">
        <small>KEY LIQUIDITY · CALCULATED</small>
        <p>
          <span>UPPER</span>
          <b>{analysis ? formatPrice(analysis.upper) : "—"}</b>
        </p>
        <p>
          <span>LOWER</span>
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
