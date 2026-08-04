# Data pipeline

```text
Bybit V5 REST ── validation/cache ── market snapshot ── analysis/backtest
Bybit V5 WSS  ── schema + symbol validation
                    ├── sequenced local L50 book ── DOM / book samples
                    ├── bounded public trade tape ── Trade Tape
                    ├── versioned event detector ── Order-book Events
                    ├── AOFP aggregates
                    ├── AWT hypotheses
                    └── ticker/kline/liquidation merge
```

REST supplies the initial candle, ticker, depth, OI, funding, ratio and recent-trade snapshot. WebSocket updates are merged by source timestamp and never replace a newer source with an older observation. Critical candle/ticker failures block candidate publication; optional unavailable sources remain explicit degraded evidence.

The order book is mutable in memory and never copied into React for every 20 ms exchange message. Reconstruction occurs immediately; presentation and analytical snapshots are batched every 250 ms. Raw tape is bounded to 500 entries, AOFP bars to 500 live bars and durable aggregate stores to their documented limits.

The chart heatmap receives a separate one-second projection: 25 visible levels per side and no more than 300 frames. It is session-only and intentionally excluded from the durable candle store.

The order-flow event engine consumes only applied, synchronized book samples and validated public trades. Its 200-entry observation journal is published in the existing 250 ms UI batch. Detector thresholds and evidence contracts are documented in `ORDER_FLOW_EVENTS.md`; events never enter Signal Engine as standalone gates.

Every signal path remains fail-closed on stale critical data. Historical OHLCV cannot be used to fabricate historical order flow, hidden liquidity, queue position or participant identity.
