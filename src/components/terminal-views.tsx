import type { Analysis, BacktestResult, Market } from "@/lib/market";
import { formatPrice } from "@/lib/market";

export type SignalRecord = {
  id: string;
  symbol: string;
  interval: string;
  signal: string;
  score: number;
  price: number;
  createdAt: number;
};

export function ScannerView({
  market,
  analysis,
  onOpen,
}: {
  market: Market | null;
  analysis: Analysis | null;
  onOpen: () => void;
}) {
  return (
    <section className="feature-view">
      <div className="view-heading">
        <div>
          <small>MARKET SCANNER</small>
          <h2>Liquidity opportunities</h2>
          <p>
            Only markets loaded from Bybit are displayed. Calculated columns are
            explicitly marked.
          </p>
        </div>
        <button onClick={onOpen}>OPEN CHART</button>
      </div>
      <div className="data-table">
        <div className="table-row table-head">
          <span>SYMBOL</span>
          <span>PRICE</span>
          <span>REGIME*</span>
          <span>LOWER LIQ*</span>
          <span>UPPER LIQ*</span>
          <span>SIGNAL*</span>
          <span>SCORE*</span>
        </div>
        {market && analysis ? (
          <div className="table-row">
            <strong>{market.symbol}</strong>
            <b>{formatPrice(+market.ticker.lastPrice)}</b>
            <span>{analysis.regime}</span>
            <span>{formatPrice(analysis.lower)}</span>
            <span>{formatPrice(analysis.upper)}</span>
            <em>{analysis.signal}</em>
            <strong className={analysis.score >= 70 ? "green" : "purple"}>
              {analysis.score}/100
            </strong>
          </div>
        ) : (
          <EmptyState text="Scanner is waiting for validated Bybit market data." />
        )}
      </div>
      <p className="method-note">
        * Calculated from candles, order book, volume, OI and funding. This is a
        probabilistic filter, not a trade instruction.
      </p>
    </section>
  );
}

export function SignalsView({ records }: { records: SignalRecord[] }) {
  return (
    <section className="feature-view">
      <div className="view-heading">
        <div>
          <small>SIGNAL JOURNAL</small>
          <h2>Validated signal history</h2>
          <p>
            Stored locally in this browser. Duplicate signals from the same
            candle are ignored.
          </p>
        </div>
        <span className="count-badge">{records.length} RECORDS</span>
      </div>
      <div className="data-table">
        <div className="table-row signal-grid table-head">
          <span>TIME</span>
          <span>MARKET</span>
          <span>SETUP</span>
          <span>PRICE</span>
          <span>SCORE</span>
        </div>
        {records.length ? (
          records.map((record) => (
            <div className="table-row signal-grid" key={record.id}>
              <span>{new Date(record.createdAt).toLocaleString("ru-RU")}</span>
              <strong>
                {record.symbol} · {record.interval}m
              </strong>
              <em>{record.signal}</em>
              <b>{formatPrice(record.price)}</b>
              <strong className="green">{record.score}/100</strong>
            </div>
          ))
        ) : (
          <EmptyState text="No high-conviction signals have been recorded yet." />
        )}
      </div>
    </section>
  );
}

export function BacktestView({
  result,
  symbol,
  interval,
}: {
  result: BacktestResult;
  symbol: string;
  interval: string;
}) {
  const cards = [
    ["TRADES", result.trades],
    ["WIN RATE", `${result.winRate.toFixed(1)}%`],
    [
      "EXPECTANCY",
      `${result.expectancy >= 0 ? "+" : ""}${result.expectancy.toFixed(2)}R`,
    ],
    ["PROFIT FACTOR", result.profitFactor.toFixed(2)],
  ];
  return (
    <section className="feature-view">
      <div className="view-heading">
        <div>
          <small>HISTORICAL TEST</small>
          <h2>Liquidity Sweep baseline</h2>
          <p>
            {symbol} · {interval}m · current Bybit candle window
          </p>
        </div>
        <span className="count-badge">RULE-BASED</span>
      </div>
      <div className="stat-grid">
        {cards.map(([label, value]) => (
          <div className="stat-card" key={label}>
            <small>{label}</small>
            <b>{value}</b>
          </div>
        ))}
      </div>
      <div className="backtest-detail">
        <div>
          <small>TEST LOGIC</small>
          <p>
            Sweep below the prior 30-candle low, close back above the level, and
            volume ≥ 1.15× average.
          </p>
        </div>
        <div>
          <small>EXIT MODEL</small>
          <p>
            2R target / 1R stop, maximum holding period of eight candles. Target
            and stop order is resolved conservatively.
          </p>
        </div>
        <div>
          <small>LIMITATIONS</small>
          <p>
            No fees, slippage or funding included. The available API window is
            too small for statistical confidence.
          </p>
        </div>
      </div>
      <div className="outcome">
        <span className="green">{result.wins} wins</span>
        <span className="red">{result.losses} losses</span>
        <span>
          {result.trades
            ? "Exploratory result — expand the dataset before decisions."
            : "No qualifying setups in the loaded window."}
        </span>
      </div>
    </section>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="empty-state">
      <i>◇</i>
      <p>{text}</p>
    </div>
  );
}
