# Order Flow Engine

## Live inputs

The browser opens one Bybit V5 linear WebSocket per selected symbol/timeframe. `publicTrade`, `orderbook.50`, ticker/open-interest, liquidation and kline messages are schema-validated and symbol-isolated before dispatch. The local order book, AOFP, AWT and the visual workspace consume the same normalized stream; no component opens a duplicate connection.

## DOM workspace

The DOM is built only from an applied synchronized level-50 book. Users may select 1x, 5x or 10x tick aggregation, 10 or 20 visible levels and coin or quote-notional size. Bid buckets round down and ask buckets round up, so aggregation never invents a tighter spread. Preferences use versioned browser storage.

The view exposes last traded price, depth bars, book imbalance and reconstruction health. A sequence gap invalidates the local book and the workspace remains disconnected until a new snapshot is applied.

## Trade Tape

The tape consumes the actual taker side from `publicTrade`; it does not infer direction from candle color or tick direction. The in-memory buffer:

- deduplicates by Bybit execution ID;
- sorts by exchange execution time;
- is capped at 500 entries;
- is replaced when symbol/timeframe subscription changes;
- reaches React only through the existing 250 ms batched flush.

For display, adjacent executions are grouped only when side matches, the time gap is at most 250 ms and VWAP distance is at most 1 bp. A burst reports VWAP, total quantity/notional, trade count and block-trade evidence. This grouping is a visualization and does not alter raw AOFP/AWT ingestion.

## Live liquidity heatmap

The chart heatmap is an explicitly labelled live-session inset, not historical exchange depth. The synchronized L50 book is sampled into one-second buckets. Each bucket replaces updates within its second, retains at most 25 levels per side and the complete buffer is capped at 300 frames (five minutes).

Cell intensity uses bounded logarithmic scaling against the rolling 95th-percentile visible quantity. Bid and ask cells remain directionally distinct and are projected through the candlestick series price scale. The inset occupies only the recent right side of the chart, does not intercept pointer events and can be disabled through the analytical-layer toolbar.

No OHLCV, REST snapshot or later order-book state is used to backfill earlier heatmap cells. Reloading or switching symbol/timeframe starts a new session buffer.

## Safety boundary

DOM imbalance, a large trade or a burst cannot create a validated opportunity by itself. The Signal Engine, Profitability Filter, Data Integrity gates and independent Risk Engine remain separate downstream vetoes.
