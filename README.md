# Axiom Flow — Bybit Liquidity Terminal

## Current validation safety model (2026-07-14)

- Phase 4 explanation engine `2026-07-14-phase4-v1` emits causal pivot confirmation, historical BOS/CHoCH/failed-break events, regime transitions and evidence, and liquidity zones with side/strength plus `active/tested/weakened/swept/invalidated/consumed` lifecycle states.
- Trade flow, order book, OI, funding, absorption/exhaustion and price-volume divergence are presented as bounded observations. Order-book persistence, participant intent and spoofing are never inferred from a single snapshot; regime/pressure confidence is not a probability.
- Live order-flow detector `ofe-1.0.0` records versioned wall/refill/pull/vacuum/flip/sweep/absorption/exhaustion observations with evidence and invalidation. Iceberg and spoof-like classifications remain explicitly labeled candidates; the 200-event session journal is context only and never a standalone signal.
- The terminal opens in a chart-first `CHART + DOM` layout. CLEAN/FLOW/RESEARCH presets prevent annotation overload, while the DOM exposes cumulative depth, spread, density/depth controls and separate Tape/Events modes.
- Phase 2 makes the data boundary fail closed: REST/WebSocket rows are validated per source and symbol, critical history must be aligned, fresh and continuous, and superseded requests cancel through remote pagination and cache writes.
- REST and WebSocket state is selected per-source by timestamp and keeps the full 500-candle live analysis window. Historical endpoints expose explicit completeness/gap/duplicate/invalid/open-candle quality evidence.
- Live and backtest share candidate and executable-plan code. Quotes beyond the original invalidation or more than `0.5R` from the planned entry are rejected; confirmed stops are not rewritten.
- Backtest `2026-07-14-phase6-v1` reproduces the live multi-timeframe directional veto with causally closed HTF/LTF candles and refuses to claim parity when any required historical window is incomplete.
- Live publication is closed by default and requires an automatic, versioned 15,000-candle validation result for the exact symbol/timeframe.
- Every validation, untouched OOS, confidence-interval, profit-factor, drawdown, walk-forward, period-stability, profit-concentration, full stress-suite and sensitivity gate must pass.
- Profitability Filter `2026-07-14-phase11-v1` is the single fail-closed live-candidate contract. Its 14 named gates cover current data, closed candles, regime fit, HTF conflict, immutable entry/stop/target, R/R, historical sample, independent net expectancy, PF/drawdown, period stability, asset/month independence, parameter stability, all-cost edge and stress resilience.
- A candidate that misses any phase-11 gate receives `FILTERED` plus the exact observed reason. Scanner API rows expose the full versioned decision, and the terminal uses the same pure evaluator before Risk Engine or paper-lifecycle checks.
- Those gates are evaluated independently for every setup ID; a profitable aggregate or another setup can never unlock an unproven setup.
- Strategy `2.2.0` contains ten symmetric setup IDs across five non-duplicate families: liquidity reclaim, confirmed breakout/breakdown, breakout retest, trend pullback and range mean reversion. The typed catalogue documents every rule and expiration contract.
- Validation also requires complete timestamped Bybit funding-rate and mark-price coverage plus a configurable train→validation→test expectancy-degradation ceiling.
- All long/short strategies share one closed-candle detector and executable-entry plan in live and backtest code.
- `GET /api/scanner?intervals=5,15,60` scans 8 active Bybit USDT perpetuals from one validation-cache snapshot with versioned bounded concurrency. Every row separates closed-data health, technical formation and publication status, then reports stable rejection codes plus available setup-specific OOS statistics.
- `GET /api/validation?symbol=BTCUSDT&interval=15` returns compact cached evidence; `GET /api/backtest?...&candles=15000|30000|50000` returns the full report.
- `GET /api/history?symbol=BTCUSDT&interval=15&purpose=backtest&limit=15000` returns configurable closed-candle history; repeated requests reuse the incremental server cache.
- `GET /api/validation/matrix` exposes cross-market coverage and `/api/validation/recompute` performs the protected scheduled refresh configured in `vercel.json`.
- Market explanations expose timestamped structure, liquidity, volume, OI, funding, public trade-flow, volatility and MTF evidence. They also emit typed liquidity/OI/funding/order-flow states plus a scenario invalidation reference. Pressure/confidence values are explainable indices, not probabilities.
- Historical candle clicks produce a bounded decision snapshot that cannot read future candles and labels unavailable historical derivative evidence instead of substituting current values.
- Risk Engine `2026-07-14-phase7-v1` is independent from signal generation. It requires real equity, margin, PnL and open-position inputs; absent account context blocks publication instead of inventing a default balance.
- Cost-aware effective stop distance determines monetary risk and position size. The engine also gates total/symbol/directional/correlated exposure, daily/weekly/account drawdown, loss cooldown, execution quality, margin, liquidation distance and net R/R. Leverage never increases allowed risk.
- Scanner rows separate profitability evidence from account risk and remain `ACCOUNT_CONTEXT_REQUIRED` until a real snapshot passes. Approved signal records include the immutable risk decision and sizing evidence.
- Phase 8 adds browser-local paper execution only after OOS, walk-forward, stress, Profitability Filter, account-risk, MTF and data-health gates pass. It records signal/observation time, first available quote and executable top-of-book fill, spread, latency, slippage, fees, funding, immutable entry/stop/target and the difference from OOS expectancy.
- Strategy lifecycle is explicit: `RESEARCH`, `BACKTESTING`, `OOS_FAILED`, `OOS_PASSED`, `WALK_FORWARD_PASSED`, `PAPER_TRADING`, `PAPER_FAILED`, `LIMITED_LIVE`, `LIVE_APPROVED`, `DEGRADED`, `PAUSED`, `DISABLED`. No code path automatically grants `LIVE_APPROVED`; even a passing paper sample stops at `LIMITED_LIVE` with `liveAllowed=false`.
- Degradation monitoring tracks rolling expectancy, profit factor, win rate, drawdown, slippage, signal frequency, feature/regime drift, data quality and paper-vs-OOS alignment. Negative expectancy, excessive drawdown, OOS confidence-interval breach, uncovered regime, bad data or incomplete funding observation pauses the strategy.

Phase 9 uses one asynchronous durable-store boundary for signal journals, paper trades, historical candles and validation evidence. Vercel/multi-instance production uses Upstash Redis REST; Docker/self-hosted production explicitly uses an atomic filesystem backend on a mounted `.data` volume. Production readiness fails with HTTP 503 when neither backend is configured—memory-only operation is never reported as ready.

The browser keeps `localStorage` as an immediate offline fallback and synchronizes bounded signal/paper snapshots through `/api/journal` under a random browser-held owner identifier. Server merges enforce immutable signal plans and append-only funding history. `/api/journal/reconcile` observes open paper trades every minute in configured deployments; observation gaps still mark funding coverage incomplete instead of inventing fills or mark prices. No exchange order is sent.

Backtest funding uses the public Bybit V5 funding-history endpoint and the official hourly mark-price kline open at every settlement timestamp. Longs pay positive rates and shorts receive them; negative rates reverse that sign. Missing rate or mark-price coverage blocks validation. Positions still open at a partition boundary are force-closed at the last available close, reported as terminal time exits and never silently discarded.

The phase-6 BTCUSDT 15m run over 15,000 closed candles returned `OOS_FAILED`: 74 untouched-test trades, `-0.431R` net expectancy, `0.487` profit factor and `33.21R` drawdown. Gross expectancy was `+0.060R`, but `36.34R` of execution/funding costs produced `-31.91R` net. All nine stress scenarios and all three walk-forward folds were negative, so every setup remains filtered.

The feature engine precomputes EMA, ATR and causal regime arrays once and reuses them across train/validation/test, walk-forward folds, sensitivity scenarios and setup-level reports. A deterministic 50,000-candle full-engine benchmark completed in 1.758 seconds with 1,369 trades; a cold real 50,000-candle Bybit request remained network-bound and exceeded a 180-second client timeout, so large production recomputations belong in background jobs while the browser continues to render only its bounded lazy-loaded window.

Аналитический MVP для публичных данных Bybit USDT Perpetuals. Терминал показывает реальные market data, ищет ограниченный набор объяснимых closed-candle setup и проверяет ту же торговую логику на хронологическом backtest. Это исследовательский инструмент, а не торговая рекомендация и не гарантия результата.

## Быстрый запуск

Требования: Node.js 22+, npm.

```bash
npm ci
npm run dev
```

Откройте `http://localhost:3000`. API-ключ не нужен. Переменных окружения сейчас нет.

Полная проверка: `npm run check`. После `npm run build` standalone production server запускается через `npm start`. Отдельные проверки: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.

## Production deployment

Copy `.env.example` into the deployment environment; never commit real values.

- Vercel: provision Upstash Redis through Vercel Marketplace, set `PERSISTENCE_BACKEND=redis`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` and `CRON_SECRET`. `vercel.json` schedules daily validation and one-minute paper reconciliation. The selected Vercel plan must support the configured cron frequency.
- Docker: set `CRON_SECRET`, then run `docker compose up --build -d`. Compose mounts the named `axiom-data` volume and starts a reconciliation sidecar that invokes the protected endpoint every minute.
- `/api/ready` actively probes the configured backend. A 503 response means the instance must not receive production traffic.
- GitHub Actions runs `npm ci`, the complete quality gate and an image build on pull requests and `main`.

The journal owner UUID is pseudonymous browser isolation, not user authentication. The application stores no exchange API key and performs no live orders. A deployment that introduces accounts or private exchange data must add real authentication and authorization before enabling those features.

## Архитектура

1. `api/market` получает и валидирует публичные Bybit V5 ответы.
2. `normalizeCandles` сортирует, дедуплицирует и отбрасывает invalid/open candles.
3. `market.ts` рассчитывает EMA, ATR, режим и единый pipeline кандидата.
4. `detectCandidate` используется и live-анализом, и `backtest-engine.ts`.
5. Backtest входит только на open следующей свечи, считает издержки и формирует train/validation/test + walk-forward отчёт.
6. `risk-engine.ts` независимо применяет account, execution и portfolio limits после Profitability Filter.
7. UI разделяет биржевые значения, расчётные признаки, diagnostics, data health и явные risk inputs.

Все параметры находятся в `src/lib/strategy-config.ts` и имеют `strategyVersion`/`parameterVersion`.

## Источники данных

REST Bybit V5: klines; ticker, volume, turnover, funding и OI snapshot; order book; open-interest history с периодом timeframe; long/short account ratio; funding history; recent public trades.

WebSocket: ticker, order book snapshot/delta и текущая kline. Он используется для live-отображения, но подтверждённый setup рассчитывается только по закрытым свечам. Optional-источник может перейти в `degraded`; отсутствие critical klines/ticker блокирует новый сигнал. Фиктивных fallback-данных нет.

## Стратегии и режимы

Версионированный `STRATEGY_CATALOG` описывает пять симметричных семейств: liquidity sweep + reclaim, breakout + confirmation, breakout + retest, trend pullback и range mean reversion. Для каждого setup явно заданы допустимый режим, formation, подтверждение закрытой свечой, invalidation, entry, stop, target, expiration, minimum R/R, используемые данные и причины принятия/отказа.

Pipeline проверяет formation, confirmation, volume, regime, ATR и risk/reward. Режимы: восходящий/нисходящий тренд, range, low/high volatility, volatility expansion и uncertain. Score — объяснимый индекс совпадения правил, **не калиброванная вероятность**. OI, funding, order book и trade flow остаются контекстом и не подменяют отсутствующее правило стратегии.

## Backtest methodology

- Единственный детектор setup для live и history.
- Исторический MTF-veto использует только HTF/LTF-свечи, закрытые к timestamp решения; неполное покрытие блокирует parity.
- Сигнал после close; модельный вход — следующий candle open.
- Stop по signal low и ATR, target 2R, максимум 12 свечей.
- Если stop и target затронуты одной свечой, первым считается stop.
- Round trip включает 6 bps fee, 2 bps slippage и 1 bps half-spread на сторону.
- Funding учитывается только при полном timestamp-aligned покрытии funding-rate и mark-price history; неполнота блокирует validation.
- Хронологическое разбиение: 60% train, 20% validation, 20% untouched test.
- Дополнительно выполняются три expanding-window walk-forward fold.
- Обязательный stress suite отдельно проверяет fees 1.5×/2×, slippage 1.5×/2×, latency, worst allowed entry, adverse funding и combined adverse.
- Отчёт содержит gross/net expectancy и profit, costs, median/average trade, payoff/recovery, drawdown, consecutive losses, exposure, profitable weeks/months, CI и breakdown по setup/regime/direction.
- Денежные показатели нормализованы на одну `RISK_UNIT`; фактический account-currency PnL не заявляется без заданного капитала и риска.

Параметры фиксированы до просмотра untouched test. Отрицательные или недостаточные результаты показываются как `REJECT`/`INSUFFICIENT_SAMPLE`, а не скрываются. Репозиторий не содержит подобранного «лучшего периода».

## Data health и lifecycle

Статусы данных: `loading`, `live`, `stale`, `degraded`, `error`. Scanner дополнительно использует строгий row-контракт `LIVE` / `STALE` / `INSUFFICIENT` / `UNAVAILABLE`: нехватка закрытых свечей, gap, duplicate, invalid row или превышение freshness ceiling блокируют поиск кандидата. Formation (`NO_SETUP` / `REJECTED` / `CONFIRMED`) отделена от publication status, поэтому техническое подтверждение не скрывается downstream-фильтром и одновременно не разрешает live. Все обязательные причины отказа имеют стабильные коды и видны непосредственно в строке. Data Health показывает per-source freshness для order book / OI / funding / public trades, snapshot delay, fallback/degraded sources и состояние cache. Confirmed signal сохраняет source candle, entry/stop/target, причины, score и версии стратегии/параметров.

Persistence использует server journal с shared Redis или mounted filesystem и сохраняет `localStorage` как мгновенный offline fallback. Сервер принимает только bounded snapshots, сохраняет immutable поля и forward-only lifecycle; cron продолжает paper reconciliation после закрытия браузера. Если наблюдение действительно пропущено, запись получает incomplete funding coverage и не квалифицирует стратегию.

## API и эксплуатация

- `GET /api/health` — liveness.
- `GET /api/ready` — readiness конфигурации.
- `GET /api/market?symbol=BTCUSDT&interval=15` — market snapshot + source health.
- `GET /api/backtest?symbol=BTCUSDT&interval=15` — historical report.
- `POST /api/risk` — non-cacheable independent risk decision для immutable plan и реального account snapshot; setup profitability берётся только из server-side validation cache, а блокировка возвращает HTTP 422 с точными причинами.
- `GET|PUT /api/journal` — private/no-store bounded signal and paper journal sync; requires `x-journal-owner` UUID and preserves immutable history.
- `GET /api/journal/reconcile` — `CRON_SECRET`-protected server reconciliation of open paper trades using real public Bybit snapshots.
- `GET /api/ready` — configuration and durable-persistence readiness probe; returns 503 without a working production backend.

Symbol/timeframe ограничены whitelist. API имеют best-effort in-memory rate limit, request ID, safe errors, timeout и exponential backoff с jitter. Для нескольких serverless instances нужен distributed rate limiter.

Docker: задайте `CRON_SECRET`, затем выполните `docker compose up --build -d`.

## History, MTF and chart architecture

The terminal market picker is no longer limited to the eight scanner symbols. `GET /api/instruments` cursor-paginates Bybit `instruments-info?category=linear`, filters active `LinearPerpetual` contracts, and joins the full USDT/USDC catalogue with ticker price, 24-hour change, turnover and open-interest value. The searchable picker supports settlement filters and locally stored favourites. Live routes accept safely formatted symbols selected from this catalogue; the Scanner intentionally retains its bounded eight-symbol validation rotation so unvalidated markets are not presented as production-ready.

The Lightweight Charts workspace supports wheel/pinch scaling, kinetic pan, draggable axes, lazy history, a remembered viewport per symbol/timeframe, adjustable height and fullscreen. Toolbar and keyboard controls provide zoom (`+`/`-`), fit (`0`), live edge (`End`), normal/log price scale (`L`), magnet crosshair (`M`), fullscreen (`F`) and PNG snapshot (`S`). Analytical layers and chart preferences persist locally.

### Axiom Order Flow Pressure (AOFP)

AOFP consumes Bybit V5 `publicTrade`, `orderbook.50`, `allLiquidation` and ticker/open-interest updates. Trades are classified by taker side; the order book is rebuilt from snapshot plus deltas with duplicate/out-of-order rejection, update-gap detection and forced snapshot resynchronization. The Data Health workspace exposes update ID, cross sequence, matching-engine latency, age, gap/duplicate/order/reconnect counters and `HEALTHY / DEGRADED / STALE / DISCONNECTED` state. The browser batches microstructure events before updating React. See [`docs/ORDER_BOOK.md`](docs/ORDER_BOOK.md).

Per-candle aggregates include aggressive buy/sell volume and delta, CVD dynamics, relative large-trade activity, weighted book pressure, additions/cancellations, replenishment, possible spoof-like churn, absorption, price efficiency, open-interest change, liquidations, completeness and latency. Robust rolling median/MAD normalization avoids fixed cross-symbol thresholds. AOFP is a bounded `-100..100` context score with a separate confidence value; incomplete data fails closed as `INSUFFICIENT_DATA`.

The AOFP histogram is an independent synchronized chart pane and is enabled by default. Its preference and sensitivity mode are stored locally. AOFP is explicitly **not a standalone entry/exit signal** and does not participate in validated live strategy gates until a separate microstructure-history backtest has sufficient out-of-sample evidence. OHLCV is never used to fabricate historical order flow. Finalized aggregates are written to `GET|PUT /api/order-flow`; if the configured durable backend is unavailable the UI declares live-session-only history.

The Order Flow workspace combines the synchronized DOM and executed Trade Tape. DOM aggregation supports 1x/5x/10x instrument ticks, 10/20/30 levels, coin/USDT sizing and 0.5x/1x/2x/4x visual volume scaling. Aggregation, depth, units, row density and volume scale are persisted independently per symbol; the mouse wheel over the DOM changes that symbol's price aggregation. The tape keeps at most 500 deduplicated Bybit executions and visually groups only same-side executions within 250 ms and 1 bp. Desktop embeds the workspace beside the chart; the separate `Order Flow` tab keeps it available on narrow screens. See [`docs/ORDER_FLOW_ENGINE.md`](docs/ORDER_FLOW_ENGINE.md) and [`docs/DATA_PIPELINE.md`](docs/DATA_PIPELINE.md).

The terminal starts in `CHART + DOM` focus mode with a small left chart gutter, CLEAN analytical layers and long level labels disabled. A compact market-read strip summarizes pressure balance, regime, impulse, evidence agreement, leading factor and invalidation. It fails closed to `INSUFFICIENT` when evidence is weak and is explicitly context, not a forecast or a guarantee of profitable trading.

Terminal typography uses a bounded fluid scale with a 9 px minimum for dense secondary labels and larger data/control text. Wide monitors receive a wider DOM and chart gutter; 1366/1024-class laptops use compact navigation and height-aware chart sizing. Below 900 px the chart and DOM stack vertically, so order-book access is retained instead of being hidden.

The optional chart heatmap shows only the current browser session: up to five minutes of one-second L50 frames, capped at 25 levels per side. It is price-scale aligned, adaptively log-scaled and explicitly labelled `SESSION ONLY`; candles are never used to fabricate earlier liquidity.

### Axiom Whale Tracker (AWT)

AWT is an explainable probabilistic tracker for likely large-player activity. Public data cannot identify a participant or reveal an exact position, so the UI deliberately uses language such as `probable whale activity`, `estimated entry`, `position likely active`, `possible partial exit`, `exit probability` and `hypothesis lost`.

Architecture:

1. The shared Market Data Layer parses and reconstructs the existing Bybit `publicTrade`, `orderbook.50`, `kline`, ticker/open-interest and liquidation streams. No duplicate WebSocket is opened.
2. AOFP and `WhaleTrackerEngine` independently consume the same mutable, batched buffers. Trade direction is always taker side. Trade IDs are deduplicated, symbol isolation is enforced, sequence regression fails closed, and an order-book update gap forces resynchronization.
3. Adaptive large-trade classification uses a rolling notional distribution, median, MAD, percentile rank and robust z-score. `ELEVATED`, `LARGE`, `VERY_LARGE` and `EXTREME` observations can form side/time/price-bounded execution clusters. Cluster and Whale VWAP are volume weighted: `sum(price × anomalous volume) / sum(anomalous volume)`.
4. Entry Score weights anomalous flow 25%, OI 20%, clustering 15%, absorption/replenishment 15%, price response 10%, persistent book behavior 10% and liquidations 5%. Holding Score uses OI retention 25%, VWAP retention 20%, defense 15%, directional flow 15%, absence of exit flow 15% and structure/response 10%. Exit Score uses opposite flow 25%, OI contraction 20%, level loss 15%, distribution 15%, CVD divergence 10%, disappearing liquidity 10% and liquidations 5%.
5. The state machine preserves immutable events instead of repainting them: `POSSIBLE_ACCUMULATION → ENTRY_DETECTED → POSITION_ACTIVE → ADDING / DEFENDING → PARTIAL_EXIT → EXIT_DETECTED / FAILED / POSSIBLE_FORCED_EXIT / LOST_TRACK`. One LONG and one SHORT hypothesis may coexist; comparable opposing evidence displays `WHALE CONFLICT`.
6. The chart layer provides timestamp-aligned markers, Whale VWAP, entry zone, defense and invalidation lines. ON/OFF, marker visibility, sensitivity and minimum confidence are stored in `localStorage`. AWT remains context-only and does not alter the validated Signal Engine.
7. `GET|PUT /api/whale-tracker` stores bounded microstructure snapshots, execution clusters, OI/liquidation aggregates, immutable events and hypotheses through the shared durable backend. The UI explicitly reports live-session-only mode when persistence is unavailable.

`validateWhaleHistory` accepts only timestamped microstructure snapshots and declares insufficient history until a meaningful sample exists. A production validation study must use chronological 60/20/20 partitions, expanding walk-forward folds, point-in-time signals, fees, spread, slippage and latency, then report false entry/exit rates, MFE/MAE, expectancy, profit factor, drawdown, score/confidence buckets and calibration by symbol/timeframe/regime. Until that out-of-sample evidence exists the UI displays `AWT LIVE · NOT YET HISTORICALLY VALIDATED`.

- `GET /api/history` serves a bounded visible page (900 initially, 1,000 per lazy page); the browser buffer is capped at 5,000 candles.
- `GET /api/analysis` calculates closed-candle multi-timeframe context on the server. Default windows are 500 local, 2,000 medium and 7,500 macro candles.
- `GET /api/backtest?...&candles=15000|30000|50000` paginates Bybit in 1,000-candle pages and returns metrics instead of the full candle set.
- Timeframe plans are explicit in `TIMEFRAME_PLANS`: 15m uses 4h/1h context and 5m confirmation; 5m uses 1h/15m context and 1m confirmation.
- Liquidity outputs are hypotheses. Every level includes provenance, timestamp, age, touches, sweeps, distance, relevance, lifecycle status and explanatory reasons.
- Lightweight Charts provides wheel zoom, drag pan, price-scale drag, mobile pinch, crosshair, OHLCV, live price, countdown, fullscreen and lazy left-edge loading. Viewport and layer preferences are not reset by price updates.
- Chart annotations now include timestamp-aligned structure events, sweep/retest/pullback markers, signal entry/outcome markers, volume-spike markers, open-interest change markers, funding-state markers and public liquidation-event markers, all bounded to the client history window.

Vercel: импортируйте репозиторий как Next.js project; build command `npm run build`. Railway/Docker: используйте Dockerfile и probes `/api/health`, `/api/ready`. Исходящий HTTPS/WSS к `api.bybit.com` и `stream.bybit.com` должен быть разрешён.

## Troubleshooting

- `Market data unavailable`: проверьте доступ к Bybit и региональные/network ограничения; приложение не подменит ошибку demo-ценами.
- `INSUFFICIENT_SAMPLE`: расширяйте историю; не снижайте quality threshold ради количества сделок.
- WebSocket `stale/reconnecting`: новые сигналы при stale critical data приостановлены.
- PowerShell блокирует `npm.ps1`: используйте `npm.cmd run dev`.

## Известные ограничения

- Нет автоторговли и приватных API.
- Scanner анализирует 8 активных рынков на 5m/15m/1h; автоматическая полная валидация каждой комбинации выполняется и кэшируется отдельно, чтобы не перегружать Bybit и интерфейс.
- Backtest учитывает timestamped funding по публичной истории Bybit и mark-price на settlement; неполное покрытие funding/mark-price блокирует live validation.
- Серверный журнал не является системой учёта фактических биржевых сделок: он хранит только paper outcomes и публичные market observations под псевдонимным browser owner ID.
- Нет приватного Bybit account feed: Risk-панель и `/api/risk` требуют реальные account/open-position значения; при их отсутствии live-сигнал блокируется.
- In-memory rate limit не глобален в serverless.
- Upstash Redis backend и Vercel cron требуют внешнего provision/configuration; без backend `/api/ready` намеренно возвращает 503.
- График использует Lightweight Charts с lazy history, ограниченным клиентским буфером и инспектором; OI/funding/liquidation overlays строятся только из доступного bounded snapshot и пока не образуют полный архив производных данных для каждой прошлой свечи.
- Историческая устойчивость стратегии не заявляется без достаточного untouched OOS результата.
