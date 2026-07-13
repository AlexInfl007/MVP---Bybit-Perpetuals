export interface SignalRepository<T> {
  load(): T[];
  save(records: T[]): void;
}

export type SignalStatus = "FORMING" | "CONFIRMED" | "ACTIVE" | "INVALIDATED" | "EXPIRED" | "CLOSED";
export type StoredSignal = {
  id: string;
  symbol: string;
  interval: string;
  price: number;
  stop: number;
  target: number;
  candleTime: number;
  status: SignalStatus;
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
    if (record.symbol !== symbol || record.interval !== interval || ["CLOSED", "INVALIDATED", "EXPIRED"].includes(record.status))
      return record;
    let status: SignalStatus = record.status;
    if (price <= record.stop) status = "INVALIDATED";
    else if (price >= record.target) status = "CLOSED";
    else if (now - record.candleTime > intervalMs * maxHoldingCandles) status = "EXPIRED";
    else if (record.status === "CONFIRMED") status = "ACTIVE";
    return status === record.status ? record : { ...record, status };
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
