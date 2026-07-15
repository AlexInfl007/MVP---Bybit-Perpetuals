import { getDurableJson, getDurableStoreStatus, setDurableJson, withDurableLock } from "./durable-store.ts";
import type { OrderFlowBar } from "./order-flow-engine.ts";

const LIMIT = 10_000;
const keyOf = (symbol: string, interval: string) => `order-flow:${symbol}:${interval}`;

export function orderFlowPersistenceStatus() { return getDurableStoreStatus(); }

export async function getOrderFlowBars(symbol: string, interval: string) {
  return await getDurableJson<OrderFlowBar[]>(keyOf(symbol, interval)) ?? [];
}

export async function appendOrderFlowBars(symbol: string, interval: string, incoming: OrderFlowBar[]) {
  return await withDurableLock(keyOf(symbol, interval), async () => {
    const current = await getOrderFlowBars(symbol, interval);
    const merged = new Map(current.map((bar) => [bar.start, bar]));
    for (const bar of incoming) if (bar.symbol === symbol && bar.finalized && bar.intervalMs > 0 && bar.start >= 0 && bar.end > bar.start) merged.set(bar.start, bar);
    const next = [...merged.values()].sort((a, b) => a.start - b.start).slice(-LIMIT);
    await setDurableJson(keyOf(symbol, interval), next);
    return next;
  });
}
