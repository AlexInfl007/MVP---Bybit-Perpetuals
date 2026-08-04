# Implementation changelog

## 2026-08-05 — Stage 7 adaptive readability

- Replaced 6–8 px terminal labels with a fluid 9–12.5 px typography scale using bounded `clamp()` values.
- Increased chart, DOM, tape, event, market-read and analytical-control hit areas without reducing the chart to a small panel.
- Added dedicated layouts for wide displays, 1366-class laptops, 1024-class compact screens, low-height screens and sub-900 px stacked use.
- Kept the DOM available below the chart on narrow screens instead of hiding it from the Terminal workspace.
- Reduced header crowding with flexible brand width and horizontally scrollable navigation.
- Made chart and DOM height respond to short laptop displays instead of enforcing the old 620 px chart minimum.
- Fixed selected-market hydration so a saved non-BTC symbol cannot disagree with server-rendered markup.

## 2026-08-05 — Stage 6 chart/DOM readability and symbol profiles

- Added a deliberate left chart gutter so candles and overlays no longer feel pinned to the viewport edge.
- Added a compact, fail-closed market-read strip for pressure balance, regime, impulse, evidence agreement, leading factor and invalidation. It explicitly labels the output as context rather than a forecast.
- Reset legacy chart preferences to the quieter CLEAN defaults and derived the active preset from the layers actually displayed.
- Stored DOM aggregation, depth, units, density and volume-bar scale independently for every symbol.
- Added per-symbol `0.5x / 1x / 2x / 4x` volume-bar scaling and mouse-wheel price aggregation, alongside the existing direct controls.
- Fixed the terminal-focus hydration mismatch and made `CHART + DOM` the reliable first-load mode.
- Browser-verified independent BTC/ETH profiles, clean chart defaults, the larger chart workspace and an error-free render.

## 2026-08-05 — Stage 5 chart-first trading workspace

- Made `CHART + DOM` the default terminal layout: watchlist and research panels leave the first screen while remaining available through `SHOW ANALYTICS`.
- Increased the chart to a viewport-driven 600–1,000 px workspace instead of a fixed 500 px panel.
- Replaced the noisy default overlay set with `CLEAN`, `FLOW` and `RESEARCH` presets. CLEAN hides long marker text, limits visible liquidity lines and starts with level labels off.
- Changed embedded Order Flow into selectable `DOM / TAPE / EVENTS` workspaces so the DOM no longer competes vertically with two feeds.
- Added 10/20/30-level depth, dense/roomy rows, Price/Size/Total cumulative columns, live spread in price and bps, and Tape pause/resume.
- Browser-verified the chart-first layout, clean annotations, cumulative DOM, panel switching, pause/resume, FLOW preset and analytics restoration.

## 2026-08-05 — Stage 4 formalized order-flow events

- Added versioned, bounded detection for visible walls, refill, pull, vacuum, book flip, sweep, absorption and exhaustion.
- Added explicitly uncertain `ICEBERG_CANDIDATE` and `SPOOFING_CANDIDATE` terminology where public L50 cannot prove identity or intent.
- Every observation now carries metrics, evidence, invalidation, duration and source update/sequence references.
- Added an Order-book Events feed labeled `OBSERVATIONS · NOT SIGNALS` to both embedded and standalone Order Flow workspaces.
- Kept the detector outside Signal Engine and reused the existing 250 ms render batch.
- Added deterministic coverage for persistence, pull, refill, vacuum, sweep and absorption.

## 2026-08-04 — Stage 3 live liquidity heatmap

- Added a five-minute, one-second, 25-level-per-side bounded L50 heatmap buffer.
- Replaced same-second frames instead of retaining every 20 ms order-book update.
- Added a canvas inset aligned to the chart price scale with adaptive logarithmic intensity and separate bid/ask colors.
- Added an explicit `LIVE L50 HEATMAP · SESSION ONLY` label and analytical-layer toggle.
- Verified canvas dimensions, live frame growth, pointer transparency, toggle behavior and clean browser console.
- Added deterministic bucket replacement, bounds, invalid-level and intensity tests.

## 2026-08-04 — Stage 2 DOM and Trade Tape

- Routed normalized Bybit `publicTrade` events into a deduplicated, newest-first 500-entry visual buffer without opening another WebSocket.
- Added side/time/price-bounded trade-burst grouping with quantity, notional, count and VWAP.
- Replaced the fixed ten-row book with tick-size-aware 1x/5x/10x aggregation, selectable depth and coin/USDT sizing.
- Added a standalone Order Flow tab so DOM and Tape remain usable below the 900 px breakpoint.
- Preserved the 250 ms render batch and strict separation from AOFP/AWT raw ingestion and Signal Engine gates.
- Added deterministic buffer, burst and DOM aggregation coverage plus desktop/mobile browser verification.

## 2026-08-04 — order-book integrity hardening

- Audited the current repository against the staged improvement plan.
- Confirmed the baseline quality gate: lint, TypeScript, 93 tests and production build passed before changes.
- Added exchange timestamp preservation to normalized Bybit order-book events.
- Distinguished duplicate, out-of-order and missing-sequence updates. Rejected updates cannot mutate the book or reach AOFP/AWT.
- Added local-book state, timestamps, latency, age, integrity counters and reconnect count to the Data Health workspace.
- Added deterministic reconstruction, duplicate, ordering, gap, stale and reconnect coverage.
- Documented reconstruction behavior and public-feed limitations in `docs/ORDER_BOOK.md`.

No strategy threshold, profitability rule, risk veto or live-trading capability was changed. The latest recorded OOS result remains negative, and automatic trading remains disabled.
