export interface SignalRepository<T> {
  load(): T[];
  save(records: T[]): void;
}

export type SignalStatus = "FORMING" | "CONFIRMED" | "ACTIVE" | "FILTERED" | "DATA_UNAVAILABLE" | "INVALIDATED" | "EXPIRED" | "TARGET_REACHED" | "STOPPED";
export type StoredSignal = {
  id: string;
  symbol: string;
  interval: string;
  price: number;
  stop: number;
  target: number;
  direction?: "LONG" | "SHORT";
  candleTime: number;
  status: SignalStatus;
  resolvedAt?: number;
  resolvedPrice?: number;
};

export function reconcileSignals<T extends StoredSignal>(
  records: T[],
  symbol: string,
  interval: string,
  price: number,
  now: number,
  intervalMs: number,
  maxHoldingCandles: number,
): T[] {
  return records.map((record) => {
    if (record.symbol !== symbol || record.interval !== interval || ["TARGET_REACHED", "STOPPED", "INVALIDATED", "EXPIRED", "FILTERED", "DATA_UNAVAILABLE"].includes(record.status))
      return record;
    let status: SignalStatus = record.status;
    const short = record.direction === "SHORT";
    if (short ? price >= record.stop : price <= record.stop) status = "STOPPED";
    else if (short ? price <= record.target : price >= record.target) status = "TARGET_REACHED";
    else if (now - record.candleTime > intervalMs * maxHoldingCandles) status = "EXPIRED";
    else if (record.status === "CONFIRMED") status = "ACTIVE";
    if (status === record.status) return record;
    const resolved = ["TARGET_REACHED", "STOPPED", "EXPIRED"].includes(status)
      ? { resolvedAt: now, resolvedPrice: price }
      : {};
    return { ...record, status, ...resolved };
  });
}

export function createBrowserSignalRepository<T>(key: string): SignalRepository<T> {
  return {
    load() {
      if (typeof window === "undefined") return [];
      try {
        const value = window.localStorage.getItem(key);
        return value ? (JSON.parse(value) as T[]) : [];
      } catch {
        return [];
      }
    },
    save(records) {
      if (typeof window !== "undefined")
        window.localStorage.setItem(key, JSON.stringify(records));
    },
  };
}
