import { addDurableSetMember, getDurableJson, getDurableSetMembers, getDurableStoreStatus, setDurableJson, withDurableLock } from "./durable-store.ts";
import type { PaperTrade, PaperTradeStatus } from "./paper-trading.ts";

export const JOURNAL_VERSION = "2026-07-14-phase9-v1";
export const JOURNAL_LIMITS = { signals: 200, paperTrades: 500, bodyBytes: 3_500_000, ownersPerReconcile: 25 } as const;
export type JournalSignal = Record<string, unknown> & { id: string; status: string; createdAt: number };
export type JournalSnapshot = { version: string; ownerId: string; signals: JournalSignal[]; paperTrades: PaperTrade[]; updatedAt: number };

const ownerPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const signalMutable = new Set(["status", "resolvedAt", "resolvedPrice", "confirmationStatus", "rejectionReasons", "validationStatus", "validationCheckedAt", "confirmingFactors", "counterFactors", "nearestLiquidity", "targetLiquidity", "scoreComponents", "historicalEvidence", "riskDecision", "paperTradeId", "strategyLifecycleStatus", "score"]);
const paperMutable = new Set(["status", "lastObservedAt", "fundingCoverageComplete", "exitSlippageBps", "exitFee", "fundingCost", "fundingSettlements", "grossPnl", "netPnl", "resultR", "paperVsBacktestR", "exitTime", "exitPrice"]);
const terminalPaper = new Set<PaperTradeStatus>(["TARGET_REACHED", "STOPPED", "EXPIRED", "INVALIDATED"]);
const terminalSignal = new Set(["TARGET_REACHED", "STOPPED", "EXPIRED", "INVALIDATED", "FILTERED", "DATA_UNAVAILABLE"]);
const signalStatuses = new Set(["FORMING", "CONFIRMED", "ACTIVE", ...terminalSignal]);
const signalTransitions: Record<string, ReadonlySet<string>> = {
  FORMING: new Set(["FORMING", "CONFIRMED", "FILTERED", "DATA_UNAVAILABLE", "INVALIDATED", "EXPIRED"]),
  CONFIRMED: new Set(["CONFIRMED", "ACTIVE", "TARGET_REACHED", "STOPPED", "EXPIRED", "INVALIDATED"]),
  ACTIVE: new Set(["ACTIVE", "TARGET_REACHED", "STOPPED", "EXPIRED", "INVALIDATED"]),
};

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (object(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
};
const immutableView = (record: Record<string, unknown>, mutable: Set<string>) =>
  Object.fromEntries(Object.entries(record).filter(([key]) => !mutable.has(key)));

export function isJournalOwner(value: string | null): value is string { return Boolean(value && ownerPattern.test(value)); }

export function isJournalSignal(value: unknown): value is JournalSignal {
  return object(value) && typeof value.id === "string" && value.id.length > 0 && value.id.length <= 180 &&
    typeof value.status === "string" && signalStatuses.has(value.status) && finite(value.createdAt) && typeof value.symbol === "string" && typeof value.interval === "string";
}

export function isPaperTrade(value: unknown): value is PaperTrade {
  if (!object(value)) return false;
  const plan = value.immutablePlan;
  return typeof value.id === "string" && value.id.length > 0 && value.id.length <= 180 && typeof value.symbol === "string" &&
    typeof value.interval === "string" && typeof value.setup === "string" && (value.direction === "LONG" || value.direction === "SHORT") &&
    typeof value.status === "string" && ["OPEN", "TARGET_REACHED", "STOPPED", "EXPIRED", "INVALIDATED"].includes(value.status) &&
    finite(value.signalTime) && finite(value.observedAt) && finite(value.lastObservedAt) && object(plan) && finite(plan.entry) && finite(plan.stop) && finite(plan.target) &&
    Array.isArray(value.fundingSettlements) && object(value.backtestReference) && object(value.featureSnapshot);
}

function mergeSignal(existing: JournalSignal, incoming: JournalSignal): JournalSignal {
  if (stable(immutableView(existing, signalMutable)) !== stable(immutableView(incoming, signalMutable))) return existing;
  if (terminalSignal.has(existing.status) && incoming.status !== existing.status) return existing;
  if (!terminalSignal.has(existing.status) && !signalTransitions[existing.status]?.has(incoming.status)) return existing;
  if (finite(existing.resolvedAt) && (!finite(incoming.resolvedAt) || incoming.resolvedAt < existing.resolvedAt)) return existing;
  return { ...existing, ...incoming, ...(finite(incoming.resolvedAt) ? { resolvedAt: incoming.resolvedAt, resolvedPrice: incoming.resolvedPrice } : {}) };
}

function fundingIsAppendOnly(existing: PaperTrade, incoming: PaperTrade) {
  return incoming.fundingSettlements.length >= existing.fundingSettlements.length &&
    stable(incoming.fundingSettlements.slice(0, existing.fundingSettlements.length)) === stable(existing.fundingSettlements);
}

function mergePaperTrade(existing: PaperTrade, incoming: PaperTrade): PaperTrade {
  if (stable(immutableView(existing as unknown as Record<string, unknown>, paperMutable)) !== stable(immutableView(incoming as unknown as Record<string, unknown>, paperMutable))) return existing;
  if (terminalPaper.has(existing.status) && incoming.status !== existing.status) return existing;
  if (incoming.lastObservedAt < existing.lastObservedAt || !fundingIsAppendOnly(existing, incoming)) return existing;
  return incoming;
}

export function mergeJournalSnapshot(existing: JournalSnapshot | null, incoming: { signals: unknown[]; paperTrades: unknown[] }, ownerId: string, now = Date.now()): JournalSnapshot {
  const previousSignals = new Map((existing?.signals ?? []).map((item) => [item.id, item]));
  const previousPaper = new Map((existing?.paperTrades ?? []).map((item) => [item.id, item]));
  for (const item of incoming.signals.filter(isJournalSignal)) {
    const previous = previousSignals.get(item.id);
    previousSignals.set(item.id, previous ? mergeSignal(previous, item) : item);
  }
  for (const item of incoming.paperTrades.filter(isPaperTrade)) {
    const previous = previousPaper.get(item.id);
    previousPaper.set(item.id, previous ? mergePaperTrade(previous, item) : item);
  }
  return {
    version: JOURNAL_VERSION,
    ownerId,
    signals: [...previousSignals.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, JOURNAL_LIMITS.signals),
    paperTrades: [...previousPaper.values()].sort((a, b) => b.signalTime - a.signalTime).slice(0, JOURNAL_LIMITS.paperTrades),
    updatedAt: now,
  };
}

const snapshotKey = (ownerId: string) => `journal:${ownerId}`;

export async function getJournalSnapshot(ownerId: string): Promise<JournalSnapshot> {
  return await getDurableJson<JournalSnapshot>(snapshotKey(ownerId)) ?? { version: JOURNAL_VERSION, ownerId, signals: [], paperTrades: [], updatedAt: 0 };
}

export async function saveJournalSnapshot(ownerId: string, incoming: { signals: unknown[]; paperTrades: unknown[] }, now = Date.now()) {
  return withDurableLock(snapshotKey(ownerId), async () => {
    const snapshot = mergeJournalSnapshot(await getJournalSnapshot(ownerId), incoming, ownerId, now);
    await setDurableJson(snapshotKey(ownerId), snapshot);
    await addDurableSetMember("journal-owners", ownerId);
    return snapshot;
  });
}

export async function listJournalOwners() { return (await getDurableSetMembers("journal-owners")).filter((owner) => isJournalOwner(owner)); }
export function journalPersistenceStatus() { return getDurableStoreStatus(); }
