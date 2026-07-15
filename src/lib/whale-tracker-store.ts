import { getDurableJson, getDurableStoreStatus, setDurableJson, withDurableLock } from "./durable-store.ts";
import type { WhaleTrackerSnapshot } from "./whale-tracker-engine.ts";

const LIMIT = 2_000;
const keyOf = (symbol: string, interval: string) => `whale-tracker:${symbol}:${interval}`;
export function whaleTrackerPersistenceStatus() { return getDurableStoreStatus(); }
export async function getWhaleTrackerHistory(symbol: string, interval: string) { return await getDurableJson<WhaleTrackerSnapshot[]>(keyOf(symbol, interval)) ?? []; }
export async function appendWhaleTrackerSnapshots(symbol: string, interval: string, incoming: WhaleTrackerSnapshot[]) {
  return await withDurableLock(keyOf(symbol, interval), async () => {
    const current = await getWhaleTrackerHistory(symbol, interval), merged = new Map(current.map((item) => [item.updatedAt, item]));
    for (const item of incoming) if (item.symbol === symbol && item.interval === interval && item.updatedAt > 0) merged.set(item.updatedAt, item);
    const next = [...merged.values()].sort((a, b) => a.updatedAt - b.updatedAt).slice(-LIMIT);
    await setDurableJson(keyOf(symbol, interval), next);
    return next;
  });
}
