const API = "https://api.bybit.com/v5/market";

type BybitEnvelope = { retCode?: unknown; retMsg?: unknown; result?: unknown; time?: unknown };
export type BybitResult = Record<string, unknown> & { list?: unknown[] };

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function fetchBybit(path: string, attempts = 3): Promise<BybitResult> {
  let lastError: Error = new Error("Bybit request failed");
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(`${API}/${path}`, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = Number(response.headers.get("retry-after"));
        if (attempt + 1 < attempts) {
          const backoff = Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1_000
            : Math.min(300 * 2 ** attempt + Math.random() * 250, 3_000);
          await wait(backoff);
          continue;
        }
      }
      if (!response.ok) throw new Error(`Bybit HTTP ${response.status}`);
      const payload = await response.json() as BybitEnvelope;
      if (payload.retCode !== 0) throw new Error(typeof payload.retMsg === "string" ? payload.retMsg : "Bybit API error");
      if (!payload.result || typeof payload.result !== "object" || Array.isArray(payload.result))
        throw new Error("Bybit result schema mismatch");
      return payload.result as BybitResult;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("Bybit request failed");
      if (attempt + 1 < attempts)
        await wait(Math.min(300 * 2 ** attempt + Math.random() * 250, 3_000));
    }
  }
  throw lastError;
}

export function requireList(result: BybitResult, source: string): Record<string, unknown>[] {
  if (!Array.isArray(result.list)) throw new Error(`${source} list schema mismatch`);
  return result.list.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item));
}

export function requireCandleList(result: BybitResult): string[][] {
  if (!Array.isArray(result.list)) throw new Error("kline list schema mismatch");
  const rows = result.list.filter((row): row is string[] =>
    Array.isArray(row) && row.length >= 7 && row.slice(0, 7).every((value) => typeof value === "string" && value.length > 0));
  if (!rows.length || rows.length !== result.list.length) throw new Error("kline row schema mismatch");
  return rows;
}

export function safeMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : fallback;
  return /Bybit HTTP \d{3}|schema mismatch|Insufficient history|unavailable/i.test(message) ? message : fallback;
}
