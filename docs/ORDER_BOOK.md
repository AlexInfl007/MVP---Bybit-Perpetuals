# Local order book

## Source and scope

The terminal consumes Bybit V5 `orderbook.50.{symbol}` for linear perpetuals. It is a public, aggregated level-50 feed: it does not expose participant identity, queue position, hidden liquidity or RPI orders. Order-book observations therefore support execution and context analysis, but never prove an iceberg, spoofing or a specific participant's position.

## Reconstruction contract

`BybitOrderBook` accepts only validated messages from `parseBybitStreamMessage`.

- A `snapshot` clears both sides and becomes the new synchronization base.
- `u = 1` is treated as a service-reset snapshot, as required by Bybit V5.
- A delta with quantity zero deletes that price; another quantity inserts or replaces it.
- Bids are sorted descending and asks ascending; only 50 levels per side leave the reconstruction boundary.
- A repeated update ID is counted and ignored without mutating the book.
- A regressing update ID or non-increasing cross sequence is counted and ignored without mutating the book.
- A missing update ID invalidates synchronization, increments the gap counter and forces WebSocket reconnect. No delta is accepted again until a new snapshot arrives.

This is deliberately fail-closed: order-flow and whale-tracker engines never consume a rejected update.

## Health contract

The Data Health workspace reports:

- state: `HEALTHY`, `DEGRADED`, `STALE` or `DISCONNECTED`;
- latest update ID and cross sequence;
- exchange, matching-engine and client receive timestamps;
- matching-engine-to-client latency and data age;
- duplicate, out-of-order, gap and reconnect counters.

An order book is `STALE` after 15 seconds without an applied update. A recent recovered gap remains `DEGRADED` for 60 seconds. A gap or socket close is `DISCONNECTED` until a fresh snapshot is applied.

## Performance

The mutable book stays outside React. WebSocket updates are reconstructed immediately, while React delivery, AOFP and AWT snapshots are batched to at most four flushes per second. Persistent AOFP/AWT histories are bounded independently; full raw snapshots are not appended to the main store on every update.
