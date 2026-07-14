import type { JournalSnapshot } from "./journal-store.ts";
import type { DurableStoreStatus } from "./durable-store.ts";

export type JournalSyncState = {
  status: "loading" | "synced" | "local-only" | "error";
  backend: DurableStoreStatus["backend"] | "unknown";
  shared: boolean;
  lastSyncedAt: number | null;
  message: string;
};

const ownerKey = "axiom-flow:journal-owner:v1";

function journalOwner() {
  const current = window.localStorage.getItem(ownerKey);
  if (current) return current;
  const created = crypto.randomUUID();
  window.localStorage.setItem(ownerKey, created);
  return created;
}

async function journalRequest(method: "GET" | "PUT", body?: unknown, signal?: AbortSignal) {
  const response = await fetch("/api/journal", {
    method,
    headers: { "x-journal-owner": journalOwner(), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal,
  });
  const payload = await response.json() as { snapshot?: JournalSnapshot; persistence?: DurableStoreStatus; error?: string };
  if (!response.ok || !payload.snapshot) throw new Error(payload.error || `Journal sync returned HTTP ${response.status}`);
  return { snapshot: payload.snapshot, persistence: payload.persistence };
}

export function mergeJournalClientRecords<T extends { id: string }>(local: T[], remote: unknown[]): T[] {
  const records = new Map<string, T>();
  for (const item of remote) if (item && typeof item === "object" && "id" in item && typeof item.id === "string") records.set(item.id, item as T);
  for (const item of local) records.set(item.id, item);
  return [...records.values()];
}

export function loadServerJournal(signal?: AbortSignal) { return journalRequest("GET", undefined, signal); }
export function saveServerJournal(signals: unknown[], paperTrades: unknown[], signal?: AbortSignal) {
  return journalRequest("PUT", { signals: signals.slice(0, 200), paperTrades: paperTrades.slice(0, 500) }, signal);
}

export function journalSyncState(persistence: DurableStoreStatus | undefined, updatedAt: number): JournalSyncState {
  if (!persistence) return { status: "local-only", backend: "unknown", shared: false, lastSyncedAt: null, message: "Server persistence status unavailable" };
  return {
    status: "synced", backend: persistence.backend, shared: persistence.shared, lastSyncedAt: updatedAt,
    message: persistence.shared ? persistence.detail : `${persistence.detail}; browser localStorage remains the immediate fallback`,
  };
}
