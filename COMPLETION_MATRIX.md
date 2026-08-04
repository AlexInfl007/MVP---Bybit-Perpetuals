# Full specification completion matrix

Evidence date: 2026-07-14. This matrix treats a requirement as complete only when source, automated checks and (where relevant) runtime output prove it.

2026-08-04 addendum: local level-50 order-book reconstruction now distinguishes duplicate, out-of-order and missing updates, exposes exchange/engine/receive timestamps, age, latency and integrity/reconnect counters, and reports `HEALTHY / DEGRADED / STALE / DISCONNECTED` in Data Health. Raw historical depth, queue identity and hidden/RPI liquidity remain unavailable and are not inferred.

Stage 2 addendum: the live DOM supports tick-size-aware aggregation, depth and size-unit controls; the executed Trade Tape uses a bounded deduplicated `publicTrade` buffer and conservative burst grouping. Desktop and mobile layouts were browser-verified. Full historical raw-depth recording and Replay remain later stages.

Stage 3 addendum: a five-minute session-only liquidity heatmap now samples synchronized L50 depth once per second with bounded levels and adaptive intensity. It is visually verified and explicitly does not claim pre-session history or hidden/RPI liquidity.

Stage 4 addendum: detector `ofe-1.0.0` formalizes ten bounded order-flow observation types with adaptive thresholds, evidence, invalidation and source snapshot references. Candidate terminology is mandatory for iceberg/spoof-like behavior, confidence is a quality index rather than probability, and no event is a standalone signal.

Stage 5 addendum: terminal UX is now chart-first with CLEAN/FLOW/RESEARCH presets, labels off by default and a viewport-height chart. Embedded Order Flow dedicates its panel to one of DOM/Tape/Events and adds cumulative depth, spread bps, density/depth controls and Tape pause/resume.

Stage 6 addendum: chart readability now includes a left gutter, reliable CLEAN first-load state and a compact fail-closed market-context strip. DOM settings and visual volume scaling are isolated per symbol; BTC and ETH profile switching was browser-verified. These controls improve observation ergonomics and do not constitute a price forecast or profitability claim.

Stage 7 addendum: terminal typography now uses a bounded fluid 9–12.5 px scale rather than 6–8 px microtext. Width and height breakpoints cover wide, laptop, compact and stacked layouts; narrow Terminal mode retains the DOM below the chart. Selected-market persistence is hydration-safe.

Phase 2 status: complete for data reliability and fail-closed live/backtest safety. Historical reproduction of the live MTF veto is explicitly not claimed; the `live-backtest-parity` gate blocks publication until that later work exists.

Phase 4 status: complete for the bounded explanation/liquidity/regime implementation. Snapshot-only order-book persistence and full historical derivatives context remain explicit source limitations, not inferred evidence.

Phase 5 status: complete for the bounded strategy/scanner implementation. Strategy `2.2.0` has five independent symmetric families and the scanner exposes fail-closed statuses, reasons and available setup evidence. New-version OOS/walk-forward/stress proof belongs to phase 6 and is explicitly not claimed here.

Phase 6 status: complete for the bounded backtest/statistical-validation implementation. Historical MTF parity, expanded normalized metrics, fixed chronological walk-forward and the full required stress suite are implemented and runtime-verified. The real strategy result is negative and remains disabled.

Phase 7 status: complete for the Profitability Filter and independent Risk Engine. Publication now requires both setup-specific profitability proof and a passing real account risk snapshot; no default capital is fabricated. The current strategy evidence is negative, so real live publication remains disabled.

Phase 8 status: complete for browser-local paper trading and degradation monitoring. Paper execution is downstream of validation and risk, records observable execution/cost evidence, and fails closed on offline funding gaps. The lifecycle cannot automatically grant `LIVE_APPROVED`; the current OOS-failed strategy never enters paper trading.

Phase 9 status: complete for the bounded UI, persistence, automated tests, deployment configuration and documentation scope. Journals and caches have shared Redis or explicit mounted-filesystem persistence, server reconciliation and fail-closed readiness. External Vercel/Upstash provisioning was not performed without credentials, and no live trading capability was added.

Requested phase 10 / MASTER SPEC §10 status: complete for Opportunity Scanner hardening. Scanner data and formation states are independent, every mandatory rejection family has a stable code, historical evidence is snapshot-consistent and the UI exposes reasons without hover. MASTER SPEC §§11–20 were not changed in this iteration.

Requested phase 11 / MASTER SPEC §11 status: complete for the unified Profitability Filter. One versioned decision now evaluates all 14 runtime and historical gates, fails closed on missing evidence and propagates exact `FILTERED` reasons through scanner and terminal. MASTER SPEC §§12–20 were not changed in this iteration.

| Stage | Current evidence | Status | Remaining proof/work |
|---|---|---|---|
| 1. Audit | `AUDIT.md`, real Bybit REST, local API/browser checks, lint/typecheck/tests/build | Complete | Keep report current after later phases |
| 2. Market explanation | Causal HH/HL/LH/LL pivots with confirmation time, historical BOS/CHoCH/failed breaks, impulse/correction/consolidation, versioned regime transitions, typed liquidity/volume/OI/funding/order-flow/volatility/MTF factors and scenario invalidation | Partial | Complete historical order-book/liquidation/OI/trade context needs deeper source storage; snapshot persistence and spoofing are not inferred |
| 3. Why Price Is Moving | Live factor lists, pressure, contradictions, targets, component bars, regime age/strength/evidence, flow observations, typed liquidity/OI/funding/order-flow states and invalidation output | Complete | Confidence and pressure remain explainability indices, never probabilities |
| 4. Opportunity Scanner | 8 active symbols x 3 timeframes, versioned bounded concurrency, explicit data/formation/publication states, stable mandatory rejection codes and snapshot-consistent setup-specific OOS evidence | Complete | Transient market rows are intentionally recalculated; OI rejection is emitted only for a strategy that actually declares an OI gate |
| 5. Profitability Filter | `2026-07-14-phase11-v1` unified 14-gate decision for current data, closed candle, regime, HTF, known plan, R/R and every setup-specific sample/OOS/PF/drawdown/stability/independence/cost/stress requirement; exact `FILTERED` reasons in scanner and terminal | Complete | Current evidence fails honestly; no setup is enabled |
| 5b. Risk Engine | Independent cost/funding-aware position sizing, monetary/risk %, margin/liquidation, open/symbol/directional/correlated exposure, daily/weekly/account drawdown, loss cooldown, execution/data/profitability vetoes and no leverage-based risk increase | Complete | Real private-account/order integration is intentionally absent; account inputs must be supplied, never fabricated |
| 5c. Paper trading and degradation | Real observed quote/top-book fill, spread, latency, slippage, fees, timestamped funding, immutable plan, net result and paper-vs-OOS comparison; rolling monitoring; durable immutable journal and scheduled server reconciliation | Complete | Genuine observation gaps remain visible and block qualification; they are never backfilled synthetically |
| 6. No-signal diagnostics | Formation, data, MTF, volume, OI, R/R, regime, volatility, validation and profitability counters plus candidate stages | Complete | Keep counters aligned when new gates are introduced |
| 7. Immediate backtest evidence | Versioned 24h memory+Redis/disk cache, compact endpoint and protected daily 8-symbol rotating recomputation | Complete | Upstash must be provisioned in multi-instance production; Docker uses the mounted named volume |
| 8. Correct backtest | Closed candles, causal historical MTF veto, next available open, shared immutable plan, immutable gross/fee/slippage/spread/funding/net journal, stop-first, expiration/terminal accounting, 60/20/20, three fixed expanding walk-forward folds and versioned methodology | Complete | No parameter optimization on untouched test; larger production recomputations still require background infrastructure |
| 9. Historical data | Purpose windows, configurable 1k pagination, explicit quality contract, aligned/continuous-window enforcement, validated Redis/disk incremental cache, lazy 5k client buffer and a 50k synthetic full-engine benchmark | Complete | The 50k engine run completed in 1.758s; cold real history remains network-bound, so scheduled/background population is still preferred |
| 10. Robustness | Setup/regime/direction/period breakdowns, bootstrap CI/drawdown, concentration, target sensitivity, fees 1.5×/2×, slippage 1.5×/2×, latency, worst allowed entry, adverse funding and combined adverse stress | Complete | Expand scenarios only from documented execution evidence, not post-test parameter tuning |
| 11. Explainable score | Eleven visible weighted components including candidate R/R, cached historical stability and data quality; explicitly not a probability | Complete | Calibration is intentionally not claimed |
| 12. Signal card | Immutable plan, regime, confirmation candle, expiry, invalidation, quality, factors, liquidity, versions, train/validation/OOS evidence, risk snapshot and immutable server journal sync | Complete | Owner UUID is pseudonymous isolation, not authenticated user identity |
| 13. Professional chart | Zoom/pan/pinch/crosshair/OHLCV/live/countdown/fullscreen/lazy history/layers plus timestamped structure/sweep/retest/pullback/volume/OI/funding/liquidation/signal outcome markers | Partial | Historical derivative overlays are still bounded snapshots, not a full per-candle archive across the whole loaded history |
| 14. Candle explanation | Point-in-time click snapshot with OHLCV, relative volume, ATR, regime, timestamped structure/liquidity, gates and availability-safe OI/funding/order-flow/liquidation evidence | Complete | Historical derivative values are shown only when the bounded source snapshot actually covers the candle |
| 15. Data Health | Strict per-source REST/WS schema and symbol checks, per-source merge timestamps, cancellation, delay/gaps/duplicates/open-invalid, freshness, fallback visibility, critical-health gate, shared cache state and active persistence readiness probe | Complete | Direct WSS runtime proof and visual browser automation remain environment limitations |
| 16. Architecture | Separated acquisition/normalization/history/liquidity/explanation/strategy/backtest/validation/lifecycle/API/UI modules plus a precomputed linear-time EMA/ATR/regime feature engine reused across partitions/folds/sensitivity runs | Partial | Extract scoring and scanner orchestration services from remaining mixed modules |
| 17. Tests | 67 deterministic tests covering analytics, all 14 Profitability Filter gates, scanner data/rejection/version-selection contracts, durable storage, production fail-closed configuration and immutable journal recovery/merge | Partial | Browser interaction runner remains environment-blocked; production Redis requires provisioned integration testing |
| 18. Phased delivery | MASTER SPEC phases 1, 2, 4, 5, 6, 7, 8 and 9 plus the separately requested §§10–11 iterations completed and rechecked on 2026-07-14 | Partial | Phase 3 was not performed as a separate requested iteration; MASTER SPEC §§12–20 were not part of the requested phase 11 scope |

## Current strategy truth

The phase-6 BTCUSDT 15m / 15,000-candle result for strategy `2.2.0` is `OOS_FAILED`: 74 OOS trades, `-0.431R` net expectancy, `0.487` profit factor, `33.21R` drawdown, 0/3 positive walk-forward folds and 0/9 passing stress scenarios. Live publication is disabled; no setup is described as profitable.
