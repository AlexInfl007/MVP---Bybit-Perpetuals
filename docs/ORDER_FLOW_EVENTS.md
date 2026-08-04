# Order-flow event model

Detector version: `ofe-1.0.0`.

The event engine converts synchronized public Bybit L50 snapshots and `publicTrade` prints into bounded, explainable observations. It does not place orders, modify Signal Engine gates, infer participant intent, or treat confidence as a probability.

## Contract

Every event stores a stable type, symbol, observation time, side, price range, quality index (`confidence`, 0–100), duration, metrics, human-readable evidence, an invalidation statement, detector version and the source order-book `updateId` / `sequence` reference.

The in-memory journal is newest-first and capped at 200 events. Trades are deduplicated and capped at 1,000. Equivalent observations have a two-second cooldown to prevent an update-rate-dependent UI flood.

## Detectors

- `LIQUIDITY_WALL`: visible size at least 3× the current frame median, present for at least three synchronized snapshots and 500 ms. Lifecycle state is recorded (`PERSISTENT`, followed by separate pull/refill observations when applicable).
- `REFILL`: a tracked level recovers at least 60% of its prior visible reduction. Initial volume, matched executed volume, refill amount/count and inferred visible liquidity are retained.
- `ICEBERG_CANDIDATE`: repeated same-price refill after public executions. It is always a candidate because L50 exposes neither order identity nor hidden quantity.
- `SPOOFING_CANDIDATE`: a short-lived outsized level disappears with little matched execution. It is always a candidate because cancellation intent is unknowable.
- `LIQUIDITY_PULL`: at least 70% of a tracked level disappears without enough same-price aggressive executions to explain it.
- `LIQUIDITY_VACUUM`: top-five same-side depth falls below 40% of its rolling median after warm-up.
- `ORDER_BOOK_FLIP`: top-five imbalance changes sign with magnitude of at least 0.25 and persists for three samples on each side of the transition.
- `SWEEP`: at least four same-side aggressive prints cross at least three distinct prices inside 500 ms.
- `ABSORPTION`: aggressive volume reaches an adaptive trade-size threshold while displacement remains at most 1.5 bps; nearby persistent/refilling levels strengthen the quality index.
- `EXHAUSTION`: repeated aggressive prints show limited displacement and no expansion in trade size. It is contextual and invalidated by renewed directional volume.

All thresholds are centralized in `ORDER_FLOW_EVENT_CONFIG`. They must be versioned when changed; production tuning must use recorded out-of-sample microstructure data rather than the current session display.

## Known limits

Public L50 omits RPI/hidden orders, individual order IDs, queue position and complete historical depth. A reduction may be cancellation or an unmatched execution when the public trade feed is incomplete. For that reason, each event carries explicit invalidation text and the UI labels the feed `OBSERVATIONS · NOT SIGNALS`.
