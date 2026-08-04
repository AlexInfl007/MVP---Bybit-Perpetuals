# Technical audit and implementation report

## Improvement-plan Stage 5 / chart and DOM usability — 2026-08-05

- The prior terminal devoted the first screen to watchlist and research panels while enabling nearly every annotation layer. Up to 18 verbose price-line titles and multiple marker families could obscure candles; DOM, Tape and Events competed for the same narrow right column.
- The default is now a chart-first `CHART + DOM` layout with a viewport-height chart and a dedicated 360 px DOM. Full analytical panels remain one click away and no analytical evidence was removed.
- Chart presets separate clean execution view, live flow context and full research. Text labels are off by default; CLEAN keeps candles, volume, signals and a small bounded set of unlabeled liquidity references.
- Embedded Order Flow now switches between DOM, Tape and Events. DOM adds cumulative depth, spread bps, 10/20/30 rows and density control; Tape adds pause/resume for inspection.
- Browser runtime checks confirmed the intended state transitions. The complete gate passes with 107 deterministic tests.

## Improvement-plan Stage 4 / formalized order-flow events — 2026-08-05

- Added detector `ofe-1.0.0` downstream of synchronized L50 reconstruction and validated public trades. It maintains bounded 200-event and 1,000-trade session buffers and publishes through the existing 250 ms UI batch.
- Formalized wall, refill, pull, vacuum, book flip, sweep, absorption and exhaustion observations. Iceberg and spoof-like interpretations are always suffixed `CANDIDATE` because public L50 cannot prove hidden quantity, order identity or intent.
- Every event includes adaptive metrics, duration, evidence, invalidation, quality index and source update/sequence reference. The quality index is not a calibrated probability.
- The Order Flow workspace now exposes a dedicated live event feed labeled `OBSERVATIONS · NOT SIGNALS`; desktop runtime verification showed synchronized DOM, public Trade Tape and live wall/refill/pull observations together.
- Six deterministic detector scenarios pass. The full gate passes with 106 tests, ESLint, TypeScript and production build. Signal Engine, profitability gates, risk vetoes and trading capability are unchanged.

## Improvement-plan Stage 3 / live liquidity heatmap — 2026-08-04

- The chart exposed current estimated liquidity lines but no short-term visual history of actual public L50 depth.
- A new in-memory buffer replaces updates within one-second buckets, retains 25 levels per side and evicts frames beyond a five-minute/300-frame ceiling. It resets on subscription change and is not persisted as historical exchange evidence.
- A pointer-transparent canvas projects bid/ask cells through the candlestick price scale. Intensity is log-scaled against rolling visible depth and remains a visual context layer only.
- Browser verification observed a growing 18-second live buffer, a 740×326 canvas, visible bid/ask cells, functional layer toggle, no overlay/console error and no page overflow.
- No OHLCV proxy, hidden-liquidity inference, replay claim, signal gate or trading permission was added.

## Improvement-plan Stage 2 / DOM and Trade Tape — 2026-08-04

- The previous UI displayed ten raw book levels but had no configurable tick aggregation. Normalized public trades fed AOFP/AWT yet were not exposed as a live executed-trade tape.
- A bounded `TradeTapeBuffer` now deduplicates real Bybit executions and retains at most 500 newest observations. Display-only burst grouping requires matching taker side, no more than 250 ms separation and no more than 1 bp VWAP distance.
- The DOM aggregates using the selected instrument tick size at 1x/5x/10x, supports 10/20 levels and coin/USDT sizing, and continues to consume only synchronized book updates.
- React receives the new tape through the existing 250 ms batch. No second WebSocket, unbounded array or raw snapshot persistence path was introduced.
- Desktop embeds DOM/Tape beside the chart. A dedicated responsive Order Flow tab makes the same module available on mobile; browser verification found no overlay, console error or horizontal page overflow.
- Order-flow observations remain context-only and do not bypass signal, profitability, data-integrity or risk gates.

## Improvement-plan audit / order-book integrity — 2026-08-04

### Finding

- The repository already passed its complete quality gate and contained the staged analytics, validation, risk, paper, AOFP and AWT work described below.
- The level-50 local book rebuilt snapshot/delta data and reconnected on a missing update, but duplicate deltas were incorrectly treated as fatal gaps and the UI did not expose local reconstruction state, sequence counters or matching-engine latency.
- The broad plan must remain staged. This iteration is restricted to the data-reliability and local-order-book boundary; it does not claim replay, complete historical depth, profitable signals or live readiness.

### Outcome

- Normalized order-book events retain exchange, matching-engine and receive timestamps. Duplicate and out-of-order updates are ignored without mutation; a true update-ID gap invalidates the book and forces a fresh snapshot.
- The local book exposes `HEALTHY`, `DEGRADED`, `STALE` and `DISCONNECTED` plus update ID, cross sequence, age, latency and duplicate/order/gap/reconnect counters in Data Health.
- AOFP and AWT consume only applied synchronized books. Tests cover snapshot, delta, zero removal, duplicate, out-of-order, missing update, stale state and reconnect diagnostics.
- The behavior and public Bybit limitations are documented in `docs/ORDER_BOOK.md`; implementation changes are recorded in `docs/CHANGELOG_IMPLEMENTATION.md`.
- Strategy gates and risk vetoes were not weakened. Live trading remains absent and the latest recorded OOS evidence remains negative.

## Requested phase 11 / Profitability Filter audit — 2026-07-14

### Pre-fix finding

- Setup-specific historical profitability validation was already strict, but the first six MASTER SPEC gates (fresh data, closed candle, regime, HTF, known plan and R/R) were enforced by separate scanner/terminal branches rather than one auditable Profitability Filter verdict.
- `setupDecision.liveAllowed` described historical eligibility only. Reusing it as `profitabilityApproved` could not prove that the current candidate also passed every runtime gate at the same observation time.
- Scanner rejection codes exposed individual failures, but no returned object enumerated all 14 phase-11 gates and their exact evidence in one versioned decision.

### Phase 11 outcome

- `profitability-filter.ts` implements one pure fail-closed evaluator, version `2026-07-14-phase11-v1`, with exactly 14 named gates matching MASTER SPEC §11. It returns only `ELIGIBLE` when every gate passes; otherwise it returns `FILTERED` and every exact failed reason.
- Runtime gates prove current critical data/stream state, a causally closed decision candle, strategy-regime compatibility, absence of critical HTF conflict, a directionally valid pre-known entry/stop/target and minimum R/R.
- Historical gates preserve all existing setup-specific validation: validation/test sample, OOS expectancy and CI, PF/drawdown, train-to-test degradation, walk-forward/period/month stability, concentration, cross-symbol/timeframe/market coverage, sensitivity, complete funding and cost stress, historical MTF parity and the adverse stress suite. Missing or unknown evidence fails closed.
- Scanner rows now return the complete Profitability Filter decision and include its exact failed reasons in visible rejections. Terminal publication, Risk Engine approval input and paper creation all consume the same decision instead of reconstructing phase-11 conditions independently.
- Risk Engine and paper lifecycle remain downstream independent vetoes. No account assumptions, paper samples, live exchange orders, phase-12 backtest changes or later-phase work were added.
- Deterministic coverage is 67 tests. A dedicated fixture proves the all-pass case, all 14 blocking paths, `FILTERED` status and exact reason propagation. ESLint, TypeScript, tests and production build pass.
- The real BTCUSDT 15m result remains `OOS_FAILED` (`-0.431R`, PF `0.487`, 33.21R drawdown, 0/3 positive folds, 0/9 passing stress scenarios). Phase 11 correctly leaves every live signal filtered.

## Requested phase 10 / Opportunity Scanner pre-fix audit — 2026-07-14

- The API counted technically confirmed candidates, but the row UI exposed only the downstream publication result. A valid closed-candle formation blocked by historical or account gates therefore appeared only as `FILTERED`, hiding whether scanner confirmation itself had passed.
- Data failures were reduced to an error string. The scanner had no stable row-level `LIVE`/`STALE`/`INSUFFICIENT`/`UNAVAILABLE` contract, did not reject duplicate input explicitly and did not expose the age of the latest closed candle.
- Rejections were free-form strings available primarily through hover. Mandatory categories such as low sample, negative OOS expectancy, excessive drawdown and unstable parameters could not be consumed reliably or inspected accessibly on touch devices.
- Every market task could enumerate the durable validation cache separately, increasing shared-store work and allowing one scan response to mix different validation snapshots.

### Requested phase 10 outcome

- Scanner configuration `2026-07-14-phase10-v1` centralizes default intervals, bounded concurrency, the minimum 60 closed candles and a two-interval freshness ceiling. No strategy threshold, profitability gate or risk rule was reduced.
- Closed-candle inputs are classified as `LIVE`, `STALE`, `INSUFFICIENT` or `UNAVAILABLE`. Too few candles, any gap, duplicate or invalid row blocks candidate detection; stale closed data is separately identified with its exact age.
- Formation status is independent from publication status: each row now exposes `DATA_UNAVAILABLE`, `NO_SETUP`, `REJECTED` or `CONFIRMED`, while the existing fail-closed publication result remains `FILTERED`/`ELIGIBLE` as appropriate.
- Stable typed rejection codes cover stale/insufficient data, no valid setup, regime mismatch, HTF conflict, weak volume/OI confirmation, poor R/R, low sample, negative OOS evidence, excessive drawdown, unstable parameters and strategy-not-validated. Account-risk and other quality gates remain explicit additional blockers.
- The response uses one immutable validation-cache snapshot for all 24 bounded-concurrency tasks. Exact symbol/timeframe/candle/version selection chooses the newest compatible decision and ignores legacy cache shapes instead of misreporting a validation error as unavailable market data. Setup-specific OOS trades, expectancy, PF, drawdown, confidence interval and validation date remain attached only when real cached evidence exists.
- Scanner rows display data age, formation/publication states, MTF/regime, historical evidence and every rejection code directly instead of requiring hover. Missing OI evidence is not invented: the OI rejection category is emitted only when a versioned strategy declares such a gate.
- Three deterministic tests raise coverage from 63 to 66: they prove live/stale/insufficient closed-data classification, exact newest versioned validation selection and every mandatory rejection category. Existing scanner tests continue to prove MTF, profitability and independent risk blocking.
- `npm run check` passed ESLint, TypeScript, all 66 tests and the production build. An unrestricted production-server scan against public Bybit data returned 8/8 `LIVE` rows, 8 honest `NO_SETUP` outcomes and zero eligible signals; BTC/DOGE/ADA retained `OOS_FAILED` rather than becoming data errors. The home page and health route returned HTTP 200.
- Automated visual browser control could not initialize because the bundled browser runtime attempted to redefine its protected `process` property, and no standalone browser runner was installed. UI behavior is therefore supported by the production build, HTTP smoke check and source/test contracts, but not claimed as a completed screenshot interaction run in this environment.
- The real strategy result is unchanged and remains `OOS_FAILED` (`-0.431R`, PF `0.487`, 33.21R drawdown, 0/3 positive folds, 0/9 passing stress scenarios). Phase 10 does not create a signal, weaken filters or enter later Profitability Filter/backtest/paper/risk phases.

## Phase 9 pre-fix audit — 2026-07-14

- Signal and paper journals were browser-only. A reload survived, but another browser process, server restart or a closed client could not preserve/reconcile the authoritative lifecycle.
- History and validation caches used synchronous local files with memory fallback. On multi-instance/serverless deployment they could diverge, and readiness still returned 200 when no durable backend existed.
- The phase-8 UI exposed paper metrics but not persistence/sync health. Deployment files lacked a persistent Docker volume, backend healthcheck, reconciliation scheduler, security headers and CI quality gate.
- Phase 9 is limited to final UI/accessibility, persistence, tests, deployment readiness and documentation. It does not add strategies, relax validation, enable live orders or alter the negative statistical result.

### Phase 9 outcome

- A lazy, build-safe durable-store boundary supports Upstash Redis REST for shared Vercel/multi-instance operation and atomic filesystem JSON for explicitly configured single-instance Docker/self-hosting. Redis writes use distributed owner locks; filesystem writes use serialized locks and atomic rename.
- History and validation caches now use asynchronous durable reads/writes, retain legacy local files as a migration fallback and expose `memory+redis` or `memory+disk` honestly. A durable write failure aborts the operation instead of silently authorizing from memory.
- `GET|PUT /api/journal` stores bounded pseudonymous-owner snapshots with rate/size limits and private no-store headers. Server merge rules reject changes to immutable signal/paper evidence, terminal-state rewrites, decreasing observation time and non-append-only funding history.
- Browser state hydrates from the server, merges its immediate local fallback and debounces abortable writes. The Paper panel exposes sync/backend state with an accessible live status. Navigation gained an explicit label and button types.
- The protected one-minute `/api/journal/reconcile` job batches owners, deduplicates symbol/timeframe market requests and reconciles open paper trades from real Bybit candles, order book and funding. Missing/unhealthy observations remain fail-closed and never become synthetic execution evidence.
- `/api/ready` actively probes persistence and returns 503 in production without an explicit working backend. Docker uses a mounted named volume, healthcheck and reconciliation sidecar; Vercel config includes daily validation and minute reconciliation; GitHub Actions runs the complete quality gate and Docker image build.
- Security headers disable framing/MIME sniffing and restrict referrer and device permissions. `.env.example` documents names only; no token, database credential or exchange key is committed.
- Three persistence tests raise deterministic coverage from 60 to 63: durable JSON/set/locking, production fail-closed backend selection and immutable journal merge/client hydration.
- `npm run check` passed ESLint, TypeScript, all 63 tests and the production build. Runtime verification returned page/readiness HTTP 200 with configured filesystem persistence, preserved a sentinel signal across a full server restart, accepted the authorized reconciliation job, emitted `nosniff`, and returned readiness HTTP 503 without a backend.
- Docker image execution could not be verified because Docker Desktop's Linux daemon was not running (`dockerDesktopLinuxEngine` pipe absent). The checked Next standalone artifact is the artifact copied by the Dockerfile, Docker Compose config validation passed, and CI is configured to perform the actual image build where a daemon exists.
- No production Vercel deployment or Upstash network write was performed because no project credentials/resource were provided. Deployment configuration is ready, but external provisioning remains an operator action.
- The real strategy remains `OOS_FAILED` (`-0.431R`, PF `0.487`, 0/3 positive folds, 0/9 passing stress scenarios). No paper record is fabricated, no filter is lowered and live trading remains disabled.

## Phase 8 pre-fix audit — 2026-07-14

- Phase 7 correctly required profitability and account-risk approval, but a future passing setup could still create a confirmed browser signal without a paper-execution stage or an explicit strategy lifecycle.
- Signal records contained immutable analytical and risk evidence but did not record the executable price available after the signal, top-of-book paper fill, spread, latency, realized slippage, funding settlements, net paper P/L or paper-vs-OOS difference.
- There was no rolling degradation monitor for expectancy, profit factor, win rate, drawdown, execution quality, signal frequency, feature/regime drift, data quality or OOS confidence-interval alignment.
- Phase 8 is restricted to paper trading and degradation monitoring. Durable server persistence, authentication, live exchange orders, deployment and other phase-9 work are excluded.

### Phase 8 outcome

- Paper engine `2026-07-14-phase8-v1` starts only after setup-specific OOS/walk-forward/stress profitability evidence, MTF, critical data health and the independent account-risk decision all pass. It never sends an order.
- Each paper record preserves real signal and observation timestamps, the quote available after the signal, executable bid/ask fill, spread, latency, entry/exit slippage, quantity/risk, fees, timestamped funding settlements, immutable entry/stop/target, gross/net P/L, result in R and paper-vs-OOS expectancy difference.
- Reconciliation is immutable, conservative when stop and target occur in one observation, adverse-gap aware at a stop, deduplicates funding settlements and refuses to fabricate exact funding attribution after an offline observation gap. Incomplete funding coverage remains visible and blocks qualification.
- The versioned qualification requires 30 completed trades across 14 days, positive expectancy, PF at least 1.10, drawdown no more than 8R, average slippage no more than 6 bps, complete funding coverage and paper expectancy inside the untouched OOS confidence interval.
- The degradation monitor reports full and rolling expectancy/PF/win rate/drawdown/slippage/signal frequency/paper-vs-OOS metrics plus feature drift, regime coverage and current data health. It yields `DEGRADED` or `PAUSED` for worsening execution/frequency/features and pauses for negative expectancy, excessive drawdown, OOS-CI breach, uncovered regime, bad data or incomplete funding coverage.
- The lifecycle implements all required states. A validated strategy enters `PAPER_TRADING`; a mature failing sample becomes `PAPER_FAILED`; a passing healthy sample reaches only `LIMITED_LIVE`. Direct transitions from research or validation states to `LIVE_APPROVED` are forbidden and phase 8 never sets `liveAllowed=true`.
- The terminal adds a Paper view with lifecycle, rolling metrics, qualification gates and execution records. Signal cards are explicitly labelled PAPER and reference their paper trade. Browser-local/offline limitations are displayed rather than hidden.
- Deterministic coverage increased from 57 to 60 tests, including exact paper execution/funding/fee arithmetic, stop-first immutability, offline funding-gap blocking, qualification, OOS alignment, negative-expectancy pause, feature drift, uncovered regime and forbidden direct live approval.
- `npm run check` passed ESLint, TypeScript, all 60 tests and the Next.js production build. A production-server smoke check returned HTTP 200 for `/` and `/api/health`, and the rendered HTML contained the Paper navigation entry. The React/Next review found no new hook, list-key or build violations.
- The current real strategy evidence remains `OOS_FAILED`, so no genuine paper trade is manufactured and no live strategy is claimed.

## Phase 7 pre-fix audit — 2026-07-14

- The phase-6 validation decision already failed closed on setup-specific OOS, confidence, profit factor, drawdown, walk-forward, concentration, cross-market coverage, sensitivity and stress evidence, but it did not expose a versioned list of exact failed reasons and had no explicit month-dependence gate.
- `liveAllowed` represented profitability eligibility in scanner rows even though no real account equity, margin, open-risk or loss snapshot existed. A future profitable setup could therefore reach the client signal path without an independent portfolio-risk veto.
- Position size, effective stop distance, monetary risk, expected net P/L, margin/liquidation distance and portfolio/correlation limits were absent. The terminal displayed entry/stop/target only and could not honestly invent account-currency values.
- Phase 7 is restricted to the Profitability Filter, independent Risk Engine and their publication/signal-card integration. Paper trading, degradation monitoring and phase-9 persistence/deployment work are excluded.

### Phase 7 outcome

- Profitability Filter `2026-07-14-phase7-v1` exposes exact aggregate and per-setup failed reasons. It retains all phase-6 OOS/walk-forward/stress/cross-market gates and adds an explicit requirement for at least two profitable untouched-test months with a minimum 50% profitable-month ratio.
- Risk Engine `2026-07-14-phase7-v1` is independent from candidate generation. It consumes an immutable execution plan plus a real account/open-position snapshot and may veto a trade even when profitability passed.
- Effective stop distance includes the raw stop, round-trip fees/spread/slippage, conservative buffer and optional adverse funding. Position size is `allowed monetary risk / effective stop distance`; leverage changes margin and modelled liquidation distance but never allowed monetary risk.
- The engine reports monetary risk, risk percent, quantity/notional, expected net profit/loss, net R/R, margin/liquidation distance, total open risk/exposure, symbol/directional/correlated exposure and daily/weekly/account drawdown.
- Versioned limits cover 0.5% risk per trade, 2% total open risk, four positions, symbol/directional/correlation exposure, daily/weekly loss, maximum drawdown, post-loss cooldown, maximum leverage, execution quality, margin and net R/R. No martingale, averaging or risk increase after losses is implemented.
- Scanner publication now separates `profitabilityAllowed` from `riskStatus`. Without an authenticated real account snapshot it returns `ACCOUNT_CONTEXT_REQUIRED`, `FILTERED`, `liveAllowed=false` and the exact risk reason instead of assuming capital.
- The terminal adds a Risk panel with blank-by-default real account inputs. A confirmed signal is stored only after candidate, MTF, health, Profitability Filter and Risk Engine all pass; its immutable snapshot includes the full risk decision and sizing calculations.
- `POST /api/risk` exposes the same pure engine for real integrations, is rate-limited and non-cacheable, and derives setup profitability from the current server validation cache. A client-supplied approval cannot unlock it; blocked requests return HTTP 422 with exact reasons.
- Deterministic coverage increased from 54 to 57 tests. Exact fixtures verify cost-aware sizing, long/short liquidation symmetry, leverage/risk independence, no risk increase after losses, portfolio/loss/cooldown/execution blocks, month stability and scanner risk separation.
- `npm run check` passed ESLint, TypeScript, all 57 tests and the production build. The exact pure-engine fixture approves `50` monetary risk and `22.7272727273` units. Production runtime returned page HTTP 200 and HTTP 422 from `/api/risk` because the real setup remains unvalidated/OOS-failed; spoofing `profitabilityApproved=true` is ignored. The arithmetic fixture is not strategy-profit evidence.
- The real phase-6 BTCUSDT result remains `OOS_FAILED` (`-0.431R`, PF `0.487`, 0/3 folds, 0/9 stress). Consequently every real setup remains filtered before risk approval and no live strategy is claimed.
- In-app visual automation could not attach because its runtime raised `Cannot redefine property: process`. Production HTML/API runtime checks and the Next build passed; browser automation remains an environment limitation recorded rather than silently claimed.

## Phase 6 pre-fix audit — 2026-07-14

- The chronological 60/20/20 split, next-candle entry, immutable stop, stop-first ambiguity policy, funding alignment and three expanding walk-forward folds already existed, but backtest evaluation still set `multiTimeframeIncluded=false`. Historical signals therefore did not reproduce the live context/confirmation veto.
- The metrics contract omitted gross pre-cost return, total costs, median trade, payoff/recovery factors, consecutive losses, exposure, profitable weeks/months and explicit applicability of risk-adjusted ratios. Monetary output could not be stated honestly without a risk amount, so results need an explicit normalized risk-unit basis rather than fabricated account currency.
- Stress coverage combined all execution costs into one 1.5× scenario. It did not independently test fees 1.5×/2×, slippage 1.5×/2×, worst allowed entry, adverse funding or a combined adverse scenario, and stress results were mixed with target sensitivity.
- Walk-forward folds were chronological and parameter-static, but the report did not expose aggregate fold stability or prove that fold/test boundaries and MTF observations were causally closed at each decision timestamp.
- Phase 6 is limited to historical MTF parity, backtest metrics, OOS/walk-forward/stress evidence and deterministic/runtime verification. Profitability Filter/Risk Engine, paper trading, UI/persistence and deployment work from phases 7–9 are excluded.

### Phase 6 outcome

- Backtest methodology is versioned independently as `2026-07-14-phase6-v1`. Validation-cache keys include this version, so older setup-only evidence cannot authorize the MTF-aware engine.
- Historical MTF datasets are loaded for every configured context/confirmation timeframe. At each signal timestamp the engine binary-selects only candles whose close was already available, applies the same directional conflict semantics as live analysis, counts insufficient/conflicting candidates and claims parity only when the full tested window is covered.
- The immutable trade journal now separates gross result, fees, spread, slippage, signed funding and net result. Metrics include gross/net expectancy and profit, costs, median/average trade, payoff/recovery, consecutive losses, exposure and profitable weeks/months. Monetary figures use exactly one normalized `RISK_UNIT`; account-currency PnL is not fabricated before the phase-7 risk model exists.
- Sharpe and Sortino are reported only as non-annualized per-trade descriptive ratios after 30 trades. Calmar remains `null` because a capital/time return series is unavailable; the API states this applicability limit explicitly.
- Untouched-test stress is predeclared and separate from target sensitivity: fees 1.5×/2×, slippage 1.5×/2×, one-candle latency, worst permitted entry, adverse funding 2× and a combined adverse scenario. Any required stress failure marks robustness unstable and fails the validation `stress-suite` gate.
- Three expanding chronological walk-forward folds retain fixed parameters. The report exposes each fold plus aggregate fold trades/expectancy, and methodology records `FIXED_BEFORE_UNTOUCHED_TEST`.
- Deterministic coverage increased from 51 to 54 tests. New fixtures prove future OOS edits cannot change train, future HTF edits cannot change an earlier MTF decision, complete MTF coverage is required, cost components reconcile exactly, and all mandatory stress scenarios are emitted.
- `npm run check` passed ESLint, TypeScript, all 54 tests and the production build. A real 500-candle smoke test had complete MTF/funding data but only one OOS trade (`-0.815R`), correctly returning `INSUFFICIENT_SAMPLE` and `liveAllowed=false`.
- The real BTCUSDT 15m / 15,000-candle run covered 45,080 5m, 3,830 1h and 1,018 4h candles plus 469 funding observations. MTF evaluated 1,356 candidates and rejected 969. Train was 233 trades at `-0.383R`, validation 80 at `-0.462R`, and untouched OOS 74 at `-0.431R`, profit factor `0.487`, drawdown `33.21R`, median `-0.969R` and net `-31.91R`.
- OOS gross expectancy before costs was `+0.060R`, but `36.34R` of aggregate execution/funding costs destroyed it. No week (0/5), month (0/2) or walk-forward fold (0/3) was profitable; maximum consecutive losses were 7 and exposure was 17.07%.
- All nine reported scenarios were negative: base `-0.431R`, fees 2× `-0.757R`, slippage 2× `-0.540R`, one-candle latency `-0.422R`, worst allowed entry `-0.606R`, adverse funding 2× `-0.435R`, and combined adverse `-1.089R`. Status is `OOS_FAILED`; no strategy passed.
- OOS setup results: trend-pullback long 22 trades / `-0.371R`, momentum breakdown short 18 / `-0.378R`, momentum breakout long 13 / `-0.661R`, trend-pullback short 16 / `-0.377R`, breakout-retest short 2 / `-0.936R`, breakout-retest long 3 / `-0.153R`. Both liquidity-reclaim and range-mean-reversion directions had zero OOS trades after causal MTF filtering and remain unvalidated.

## Phase 5 pre-fix audit — 2026-07-14

- The shared strategy engine covered four symmetric families (liquidity reclaim, confirmed breakout, breakout retest and trend pullback), but their required regime, formation, confirmation, invalidation, entry, stop, target, expiration, minimum R/R and data contracts were implicit in one detector rather than exposed as a complete versioned catalogue.
- The existing families were trend/expansion-heavy. A distinct range strategy was absent; adding several failed-breakout/squeeze/exhaustion variants would substantially overlap liquidity reclaim without phase-6 evidence, so phase 5 is limited to one independent symmetric range mean-reversion family.
- Scanner rows exposed a candidate and validation label, but did not expose a stable candidate status, composed rejection reasons or setup-specific historical statistics. A technically rejected candidate could also retain `liveAllowed=true` if cached validation passed, because finalization only vetoed an explicit MTF conflict.
- Scanner diagnostics did not distinguish low sample, negative OOS expectancy, excessive drawdown and unstable parameters. `weakOiConfirmation` was present but could never be incremented because OI is contextual rather than a causal input to the shared live/backtest strategy detector.
- Phase 5 changes are restricted to the strategy catalogue/detector, scanner contract/presentation and causal regression tests. No OOS, walk-forward, stress, profitability/risk, paper-trading or persistence implementation from phases 6–9 is included.

### Phase 5 outcome

- Strategy version `2.2.0` exposes a complete typed catalogue for ten symmetric setup IDs across five independent families. Every entry declares regime, formation, closed-candle confirmation, invalidation, entry, stop, target, expiration, minimum R/R, source data and acceptance/rejection semantics.
- A distinct long/short range mean-reversion family tests a bounded prior range and inward rejection without duplicating the existing sweep-and-reclaim rule. Failed breakout, squeeze, OI continuation and exhaustion variants were deliberately not added because they either overlap existing rules or lack shared historical inputs.
- Multi-timeframe alignment now evaluates the detected candidate direction, so a valid range setup can be confirmed by neutral context rather than being structurally vetoed merely because the setup timeframe is ranging.
- Scanner finalization is fail-closed: data, candidate quality, MTF permission and setup-specific validation must all pass. Rows expose stable statuses, composed rejection reasons and available OOS sample/expectancy/profit-factor/drawdown/confidence evidence.
- Diagnostics now distinguish low sample, negative OOS evidence, drawdown and parameter/evidence instability. OI remains explicitly contextual for the current catalogue and cannot silently unlock or reject a setup.
- The parameter version changed to `2026-07-14-phase5-strategy-v1`; prior cached results cannot authorize the modified catalogue. Phase 5 does not recompute or claim phase-6 validation, so new-version strategies remain filtered until later independent evidence exists.
- Deterministic coverage increased from 49 to 51 tests, including catalogue completeness and symmetric/no-look-ahead range fixtures.
- `npm run check` passed ESLint, TypeScript, all 51 tests and the production build. A real 8-market 15m scanner request returned eight valid rows, zero source failures and zero live-eligible signals; every current row was honestly classified `NO_SETUP` with one explicit no-formation reason.

## Phase 4 pre-fix audit — 2026-07-14

- Market structure labelled HH/HL/LH/LL across the historical window, but BOS, CHoCH and failed breakouts were evaluated almost exclusively against the latest candle. Earlier confirmed breaks were therefore absent from the explanation timeline.
- Pivot timestamps did not expose when the three-candle confirmation became available. The labels were valid for the completed window, but their causal availability was not explicit to downstream consumers.
- Liquidity hypotheses exposed provenance, age, interactions and relevance, but lacked the MASTER SPEC `swept` lifecycle state, an explicit price zone, side and normalized strength. Repeated seeds could also represent the same local hypothesis more than once.
- Regime output was a single strategy enum. It did not explain the previous regime, transition timestamp, duration, directional/volatility state, confidence index or the evidence behind the classification.
- Volume/OI/funding/order-flow interpretations were cautious, but the explanation contract did not surface possible absorption/exhaustion as distinct observational states. Order-book wall persistence cannot be inferred from the available single snapshot and must remain explicitly unclaimed.
- Phase 4 changes are restricted to market structure, liquidity, regime and explanation engines plus their presentation/tests. No new scanner strategies, profitability rules, risk engine, paper trading or later-phase work is included.

### Phase 4 outcome

- `detectMarketStructure` now walks the completed window causally. Confirmed pivots carry both the event timestamp and `confirmedAt`; historical BOS, CHoCH and first failed-break reactions are emitted when the confirming close actually becomes available rather than only for the latest candle.
- Liquidity hypotheses now expose a tolerance-derived zone, side, normalized strength, lifecycle state and deduplicated provenance. `swept` is distinct from `tested`, `invalidated` and `consumed`, and confirmed sweep reactions retain relevance without being presented as proof that resting orders exist.
- A dedicated regime engine reports current/previous regime, transition timestamp, duration, direction, volatility state, evidence-strength index and recent transitions. Its confidence is explicitly an explainability index, not a calibrated probability.
- Market explanation now exposes versioned parameters (`2026-07-14-phase4-v1`), regime transition evidence and typed trade/book imbalance, possible absorption, possible exhaustion and price-volume divergence observations. Snapshot walls explicitly state that persistence and spoofing cannot be inferred.
- The UI displays regime age/strength/evidence, flow observations, liquidity strength/side/zones and strength-aware chart/inspector labels. The React review found no hook, key, accessibility or TypeScript violations in the edited components.
- Deterministic coverage increased from 45 to 49 tests. New fixtures prove historical BOS→CHoCH sequencing, pivot confirmation timing, regime transitions, swept lifecycle/zone/strength and cautious absorption/order-book semantics.
- `npm run check` passed ESLint, TypeScript, all 49 tests and the production build. A real BTCUSDT 15m snapshot produced 499 closed candles, `TREND_UP` after `RANGE` for 33 candles, 40 recent structure events (3 BOS, 6 CHoCH), 24 liquidity hypotheses (8 swept), seven target/invalidation references and 100/100 source data quality.
- The local home page returned HTTP 200 with rendered HTML. Full visual browser automation remains environment-blocked because the in-app browser runtime cannot initialize (`Cannot redefine property: process`); no visual sign-off is claimed.
- Remaining phase-4 data limitation: the public order book is a current snapshot, while OI/funding/trade/liquidation history in the live view is bounded. Wall appearance/disappearance, historical spoofing and complete per-candle derivatives context are therefore not claimed.

## Phase 2 pre-fix audit — 2026-07-14

- UI cancellation stopped the local fetch but did not propagate an `AbortSignal` through Next route handlers to Bybit REST, historical pagination, funding or mark-price requests. Superseded work could therefore continue consuming rate limit and overwrite caches.
- The REST boundary validated candles structurally but treated ticker, order-book, OI, ratio, funding and public-trade rows as generic objects. Symbol mixing, malformed numeric fields and invalid timestamps were not rejected consistently.
- Candle normalization sorted and deduplicated rows but did not reject timestamps that were not aligned to the requested timeframe. Historical responses exposed no explicit continuity/completeness contract, and validation could run on a shorter-than-requested backtest window.
- REST refresh merging retained WebSocket ticker/order-book values solely because the aggregate source string contained `WebSocket`. Their per-source timestamps were not updated, so stale WebSocket values could be presented under a fresh REST health report; the merge also truncated the 500-row analysis snapshot to 160 rows.
- Live and backtest share feature and setup functions, but execution could silently move the stop after the executable quote had crossed the original invalidation. There was also no explicit validation evidence that the live MTF veto had been reproduced historically; publishing such a strategy would overstate live/backtest parity.
- Phase 2 fixes these defects only. Professional chart work, new market-explanation logic, strategy expansion, risk-engine work and later phases remain out of scope.

### Phase 2 outcome

- Bybit REST and WebSocket payloads now pass source-specific numeric, timestamp and symbol checks. Cross-symbol rows, malformed book/trade/derivative data and unaligned candle timestamps are rejected instead of entering analysis.
- Request cancellation now propagates from every relevant Next route through market/history/funding/mark-price pagination and aborts retries and cache writes for superseded work.
- Historical responses expose completeness, gap, duplicate, invalid-row and open-candle evidence. Analysis rejects discontinuous critical history; backtests reject windows shorter than requested; persisted cache entries are revalidated before reuse.
- REST/WebSocket state is merged per source timestamp, preserves the full 500-row live window and never labels stale WebSocket values with a fresh REST health timestamp. The pure WebSocket parser and merge policy have deterministic cross-symbol, malformed-payload and freshness tests.
- Live and backtest keep the same candidate and executable-plan code. An executable quote that has crossed the original invalidation or drifted more than `0.5R` is rejected; the stop is never silently rewritten after confirmation.
- Historical MTF parity is not implemented in phase 2. The validation contract records `multiTimeframeIncluded=false` and the new `live-backtest-parity` gate therefore keeps live publication disabled. This is an explicit fail-closed limitation for a later phase, not a profitability claim.
- Verification passed: ESLint, TypeScript, 45 deterministic tests and the production build. Live Bybit REST checks returned 500 ETHUSDT 15m rows with all checked sources `live`, a complete 500-row history window with zero gaps, 8 scanner rows, and a funded 500-candle backtest classified `INSUFFICIENT_SAMPLE` with `liveAllowed=false`.
- Direct Bybit WebSocket sign-off remains blocked by the host network policy on `stream.bybit.com:443`; schema/state behavior is covered deterministically, but end-to-end WSS success is not claimed.

## Phase 1 runtime audit — 2026-07-14

- The full quality gate passed before runtime inspection: lint, TypeScript, 38 deterministic tests and the production build. After the runtime fix, the suite contains 39 deterministic tests.
- Real local runtime requests returned `200` for the home page, health/readiness, current market snapshot, paginated history and the multi-market scanner. The market snapshot used live Bybit REST data with no degraded source in the checked request.
- Runtime logs exposed a UI defect that static checks missed: identical higher-timeframe target references produced duplicate React keys continuously, so target rows could be duplicated or omitted by reconciliation.
- Market-explanation targets are now deduplicated at the data boundary by type, timestamp and price. A deterministic regression test covers duplicate level inputs.
- The scanner correctly returned `NO VALID SETUP` semantics as `candidate: null` for the checked latest closed candle and kept live publication disabled for `OOS_FAILED` or `NOT_VALIDATED` strategy evidence.
- A real 500-candle BTCUSDT 15m funded backtest completed through the local API in 1.7 seconds with 16 funding observations and complete mark-price coverage. The untouched test remained negative (6 trades, `-0.882R` expectancy, `0.195` profit factor), so the result was honestly classified `INSUFFICIENT_SAMPLE` / `VALIDATING` with `liveAllowed=false`.
- Direct WebSocket verification is blocked by this host's network policy: `stream.bybit.com` resolves and answers ping, but TCP/443 is denied. The client stale/error gate remains covered by deterministic tests, but a fresh end-to-end WSS sign-off is not claimed.
- Full visual automation remains environment-limited: the in-app browser runtime failed to initialize and the fallback `agent-browser` executable is not installed. Rendered HTML, live API contracts and Next runtime logs were inspected instead; this is not represented as a full visual sign-off.

## Funding-correctness iteration — 2026-07-14

- Validation and live/scanner publication now operate on the active setup's own eligibility. All eight setup IDs have independent validation/OOS/degradation/walk-forward/stability/cost/sensitivity/cross-market gates, preventing cross-subsidy from the aggregate strategy or a different setup.
- EMA, ATR and causal regimes are precomputed once and reused by every partition, fold, sensitivity scenario and setup report. The complete synthetic 50,000-candle engine run finished in 1.758 seconds (1,369 trades, six sensitivity scenarios and eight setup reports), proving compute does not block on quadratic indicator recalculation.
- A cold real 50,000-candle Bybit route request exceeded the 180-second HTTP client timeout during remote pagination. This is recorded as network-bound rather than a successful 50k integration run; production-scale cold recomputation should run as a background job against shared durable history.
- Backtests now paginate public Bybit funding-rate history and hourly mark-price klines, align both to each trade holding interval and apply signed funding in R units. Incomplete rate or mark-price coverage blocks live validation.
- Open positions at train/validation/test boundaries are force-closed at the last available close and explicitly counted; no open position is silently omitted.
- Profitability validation rejects excessive train→validation→test expectancy degradation and ignores cached peers from any different strategy or parameter version.
- Robustness now includes an adverse 5-bps execution-price scenario in addition to cost, delay and target sensitivity.
- Real BTCUSDT 15m / 15,000-candle evidence loaded 468 funding rates from 3 pages plus complete mark prices from 4 pages, applied 178 settlements and reported 0 excluded open positions. Untouched OOS remained negative: 160 trades, `-0.556R` expectancy and `0.395` profit factor, so live publication remains blocked.
- Browser verification rendered funding coverage, terminal exits, degradation and adverse-entry gates without a framework error overlay. The deterministic suite increased to 25 tests.

## Evidence and cache validation iteration — 2026-07-14

- Historical API pagination was runtime-verified with 15,000 closed BTCUSDT 15m candles: the first request used 15 Bybit pages and the second returned the same 15,000 rows from cache with zero network pages.
- Validation decisions now require cross-market evidence covering at least three symbols and two timeframes with the configured positive-result ratio. A single strong market cannot unlock live publication.
- The scanner contains symmetric reclaim, momentum breakout, breakout-retest and trend-pullback families, and reports dedicated formation/data/MTF/volume/OI/RR/regime/volatility/validation rejection counters.
- Signal records contain an immutable confirmation candle, regime, data quality, confirming/counter factors, liquidity references, weighted score components, train/validation/OOS evidence and methodology assumptions.
- Browser verification confirmed a 59/100 weighted score, 24 completed scanner rows, real cache telemetry, and a historical candle decision snapshot that labels non-aligned derivative sources unavailable.
- Automated verification now contains 21 tests. Remaining limitations are tracked in `COMPLETION_MATRIX.md`; notably historical funding is not included in PnL and local filesystem caches are not a distributed production store.

## Implementation outcome — 2026-07-14

- Critical live/backtest divergence was removed through a shared executable-entry plan. Both long and short directions use symmetric stop/target and lifecycle rules.
- Automatic live gating now requires a versioned cached Profitability Filter decision. Manual opening of the Backtest tab is no longer required.
- The strict filter evaluates validation and untouched OOS sample size, expectancy, 95% CI, profit factor, drawdown, walk-forward folds, period stability, top-three profit concentration, 1.5x costs and execution/target sensitivity.
- Bootstrap/Monte Carlo evidence includes expectancy bounds and P95 drawdown. Reports include direction/setup/regime breakdown and buy-and-hold baseline.
- A Market Explanation Engine and `Why Price Is Moving` panel provide timestamped structure, bullish/bearish factors, cautious OI/funding/order-book interpretations, contradictions, possible targets and component scores.
- The scanner now processes 24 symbol/timeframe combinations (8 active contracts x 5m/15m/1h) with bounded concurrency and explicit data/no-formation/quality/profitability counts.
- Signals include direction, expiry, invalidation condition, risk/reward and validation provenance; terminal states distinguish target reached and stopped.
- The chart includes a click-driven candle inspector and Data Health reports REST delay, WebSocket state, last closed candle, gaps, duplicates, invalid/open rows, pagination and cache policy.

### Verified real-data result

`BTCUSDT 15m`, 15,000 closed Bybit candles: 96 untouched-test trades, expectancy `-0.486R`, profit factor `0.408`, 95% CI lower bound `-0.723R`, zero positive walk-forward folds. Status: `OOS_FAILED`; `liveAllowed=false`. Failed gates: expectancy, confidence interval, profit factor, drawdown, walk-forward, period stability, cost stress and sensitivity. The system correctly publishes no live strategy for this evidence.

Runtime verification also processed all 24 scanner rows with zero data errors after replacing closed `TONUSDT` with active `LINKUSDT`. Browser verification confirmed the professional chart, MTF panel, explanation panel and scanner render without an application error overlay.

## Повторный аудит по расширенному ТЗ — 2026-07-14

### Проверенная базовая линия

- `npm install` завершён без изменений зависимостей; lint, TypeScript, 11 тестов и production build проходят.
- Public Bybit `/v5/market/time` и `/v5/market/kline` отвечают актуальными timestamp; локальные `/api/market`, `/api/history` и `/api/analysis` отвечают `200` реальными данными.
- Ручная browser-проверка подтверждает: chart canvas, 900-свечной клиентский буфер, 8 слоёв, 4 MTF-карточки и WebSocket работают без console error или Next error overlay.
- Нормализация удаляет открытую свечу из аналитики, сортирует и дедуплицирует данные; backtest входит не раньше следующей свечи и консервативно выбирает stop при неоднозначной intrabar-последовательности.

### Критические дефекты

1. **Live допускает стратегию без независимой валидации.** `validationVerdict` выводится в UI, но `signalQualified` и запись сигнала проверяют только candidate/data status. Это нарушает обязательный OOS/walk-forward gate.
2. **Live/backtest расходятся по торговому плану.** Live сохраняет close сигнальной свечи как entry и исходные stop/target, а backtest использует следующий open и пересчитывает stop/target. Поэтому показанная live-логика не совпадает с проверенной.
3. **Стратегии long-only.** Реализованы только `LIQUIDITY_RECLAIM_LONG` и `MOMENTUM_BREAKOUT_LONG`; при bearish-режиме система не может создать short-кандидата. Это одна из прямых причин редких/отсутствующих сигналов.
4. **Нет строгого Profitability Filter.** PASS учитывает лишь минимум сделок, expectancy, PF и число положительных folds; отсутствуют лимит drawdown, confidence interval, концентрация прибыли, sensitivity, устойчивость по символам/периодам и комиссии stress test.
5. **Нет заранее рассчитанного validation cache.** Полный backtest запускается из UI; live pipeline не имеет быстрого versioned результата по symbol/timeframe/setup/regime.

### Функциональные пробелы относительно ТЗ

- Нет отдельного Market Explanation Engine и панели `Why Price Is Moving` с bullish/bearish factors, contradictions и targets.
- Market structure ограничена EMA/regime и swing liquidity; нет типизированных HH/HL/LH/LL, BOS, CHoCH, failed breakout и timestamped structural events.
- Scanner показывает только выбранный рынок, а не поддерживаемую матрицу symbol/timeframe; aggregate candidate counters отсутствуют.
- Signal score монолитный; нет вклада structure/liquidity/regime/volume/OI/funding/order-flow/MTF/RR/history/data.
- Signal card не содержит direction, invalidation text, expiry, OOS stats, CI и last-backtest timestamp; lifecycle не различает target reached/stopped/filtered/data unavailable.
- Backtest не имеет short breakdown, Monte Carlo/bootstrap, expectancy CI, parameter sensitivity, baseline comparison и period/profit-concentration diagnostics.
- Candle tooltip показывает только OHLCV; candle explanation mode, ATR/relative volume/OI/funding/order-flow/strategy gates отсутствуют.
- Data Health не показывает gap/duplicate counts, cache state и точную freshness каждой live-сущности.
- Историческая выборка пагинируется, но не имеет persistent server cache или incremental merge между запросами.

### Почему сигналы не появлялись

- Детектор проверяет только последнюю закрытую свечу и честно возвращает `no valid setup`, если формации на ней нет.
- Два существующих сетапа работают только в long-направлении; текущий проверенный рынок имел `TREND_DOWN` на setup и bearish 1h/5m.
- Formation, volume, regime, volatility, risk и data gates должны пройти одновременно; rejected candidate не публикуется.
- Исторический PASS ранее не являлся причиной отсутствия сигнала, потому что gate фактически не был подключён — это дефект, а не усиление качества.

### Приоритет исправления

1. Единый immutable execution plan для live/backtest и реальный OOS profitability gate.
2. Симметричные short-стратегии, typed rejection reasons и полная candidate diagnostics.
3. Market Explanation Engine и объяснимый component score.
4. Расширенная validation/stability статистика и versioned cache.
5. Multi-market scanner, candle inspector и расширенный Data Health.

## Первоначальные критические проблемы

- Live-сигналы были скрыто заблокированы до ручного открытия Backtest и получения `PASS`.
- Live и backtest использовали разные setup/filters; OOS gate не валидировал live-логику.
- Незакрытая свеча попадала в подтверждение, а REST rows разворачивались без validation/dedup/gap checks.
- Backtest имел только 70/30 split, без validation, untouched test и walk-forward; baseline не учитывал издержки и иначе разрешал same-candle stop/target.
- Bybit boundary не имел jitter/429 handling и строгой row validation; OI period не соответствовал timeframe.
- Не было candidate diagnostics, per-source health, signal metadata и persistence после reload.
- UI имел принудительную минимальную ширину 1100px.

## Исправлено

- Введены единые versioned config, normalization, regime и `detectCandidate` для live/backtest.
- Подтверждение выполняется только по закрытым свечам; backtest entry — следующий open.
- Добавлены train/validation/untouched test, expanding walk-forward, costs и conservative fills.
- Расширены Bybit sources и graceful degradation; добавлены rate limit, timeout, backoff+jitter, request IDs, health/readiness.
- Добавлены Diagnostics/Data Health, persistent signal metadata, lifecycle reconciliation, chart scales/tooltips/risk levels и responsive breakpoints.
- Добавлены численные fixture tests для normalization, indicators, setups, look-ahead, fills и metrics.

## Неподтверждённые и оставшиеся области

- Среда аудита не имела исходящего доступа к Bybit: `/api/market` честно вернул 502. Поэтому фактические OOS-метрики не заявляются.
- Browser runner не смог подключиться к host-local dev server; HTTP `/`, health и validation routes проверены напрямую.
- Нужны production DB adapter, lifecycle reconciliation, funding-aware PnL, multi-symbol scanner и distributed rate limit.
- Стратегия может показать отрицательный OOS результат; инфраструктура отображает его без подбора test-периода.
