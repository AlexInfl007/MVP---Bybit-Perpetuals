# Full specification completion matrix

Evidence date: 2026-07-14. This matrix treats a requirement as complete only when source, automated checks and (where relevant) runtime output prove it.

| Stage | Current evidence | Status | Remaining proof/work |
|---|---|---|---|
| 1. Audit | `AUDIT.md`, real Bybit REST, local API/browser checks, lint/typecheck/tests/build | Complete | Keep report current after later phases |
| 2. Market explanation | Typed structure/liquidity/volume/OI/funding/order-flow/volatility/MTF factors | Partial | Trend start/end and richer volume/OI/order-book temporal events need stronger history |
| 3. Why Price Is Moving | Live factor lists, pressure, contradictions, targets and component bars | Partial | Explicit liquidity/OI/funding/order-flow state fields and scenario invalidation target |
| 4. Opportunity Scanner | 8 active symbols x 3 timeframes, bounded concurrency, symmetric reclaim/breakout/retest/pullback setups and per-row validation | Partial | Add a distinct range strategy and historical scanner-result persistence |
| 5. Profitability Filter | Closed-data, MTF, executable plan, strict OOS/robustness gates and mandatory 3-symbol/2-timeframe stability coverage | Partial | Add an explicit train-to-test degradation ceiling |
| 6. No-signal diagnostics | Formation, data, MTF, volume, OI, R/R, regime, volatility, validation and profitability counters plus candidate stages | Complete | Keep counters aligned when new gates are introduced |
| 7. Immediate backtest evidence | Versioned 24h memory+disk cache, compact endpoint and protected daily 8-symbol rotating recomputation | Partial | Setup/regime-specific cache keys and a durable distributed production adapter |
| 8. Correct backtest | Closed candles, next open, shared plan, costs, stop-first, immutable log, 60/20/20 and walk-forward | Partial | Historical funding and explicit open-position terminal accounting |
| 9. Historical data | Purpose windows, configurable 1k pagination, verified 15k response/zero-page cache hit, 50k ceiling, disk+memory incremental merge and lazy 5k client buffer | Complete | Production multi-instance deployments should replace local disk with shared object/KV storage |
| 10. Robustness | Periods, regimes, directions, sensitivity, costs, delay, bootstrap/Monte Carlo, CI, baseline and aggregated symbol/timeframe gates | Partial | Add an explicit adverse execution-price scenario beyond the existing cost/delay stress |
| 11. Explainable score | Eleven visible weighted components including candidate R/R, cached historical stability and data quality; explicitly not a probability | Complete | Calibration is intentionally not claimed |
| 12. Signal card | Immutable plan, regime, confirmation candle, expiry, invalidation, quality, factors, liquidity, versions and full train/validation/OOS evidence | Complete | Server-side multi-user signal persistence remains outside the local MVP |
| 13. Professional chart | Zoom/pan/pinch/crosshair/OHLCV/live/countdown/fullscreen/lazy history/layers | Partial | Render timestamped BOS/CHoCH/retest/OI/volume/signal outcome markers |
| 14. Candle explanation | Point-in-time click snapshot with OHLCV, relative volume, ATR, regime, timestamped structure/liquidity, gates and availability-safe OI/funding/order-flow | Complete | Historical derivative values are shown only when the bounded source snapshot actually covers the candle |
| 15. Data Health | REST/WS/source timestamps/delay/gaps/duplicates/open-invalid plus real history/validation cache state and provenance | Complete | Shared production-cache telemetry depends on the future distributed adapter |
| 16. Architecture | Separated acquisition/normalization/history/liquidity/explanation/strategy/backtest/validation/lifecycle/API/UI modules | Partial | Extract feature/regime/scoring/scanner services from remaining mixed modules |
| 17. Tests | 21 deterministic tests covering normalization, all eight directional setup IDs, lifecycle, fills, metrics, cross-market OOS gates, score scale and point-in-time snapshots | Partial | Add route-level degradation, persistent cache recovery and chart-marker interaction tests |
| 18. Phased delivery | Phases 1-5 substantially implemented and each checked | Partial | Complete remaining partial rows, deployment verification and final 22-point report |

## Current strategy truth

The real 15,000-candle BTCUSDT 15m run is `OOS_FAILED`; live publication is disabled. No strategy is described as profitable until independent evidence passes every configured gate.
