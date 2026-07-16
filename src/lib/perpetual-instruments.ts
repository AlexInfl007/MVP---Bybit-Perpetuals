import { fetchBybit, requireList, type BybitResult } from "./bybit-client.ts";

export type PerpetualInstrument = {
  symbol: string;
  baseCoin: string;
  quoteCoin: string;
  settleCoin: string;
  displayName: string;
  tickSize: number;
  priceScale: number;
  maxLeverage: number;
  fundingInterval: number;
  launchTime: number;
  lastPrice: number;
  change24h: number;
  turnover24h: number;
  volume24h: number;
  openInterestValue: number;
};

const text = (value: unknown) => typeof value === "string" ? value : "";
const number = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;
const object = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

type BybitFetcher = (path: string, attempts?: number, signal?: AbortSignal) => Promise<BybitResult>;

export async function fetchPerpetualInstruments(signal?: AbortSignal, fetcher: BybitFetcher = fetchBybit): Promise<PerpetualInstrument[]> {
  // The catalogue is still useful when the bulk ticker endpoint is temporarily
  // unavailable. Individual market routes populate prices after selection.
  const tickerRequest = fetcher("tickers?category=linear", 3, signal).catch(() => ({ list: [] } as BybitResult));
  const instrumentRows: Record<string, unknown>[] = [];
  const cursors = new Set<string>();
  let cursor = "";
  for (let page = 0; page < 10; page += 1) {
    const query = new URLSearchParams({ category: "linear", status: "Trading", limit: "1000" });
    if (cursor) query.set("cursor", cursor);
    const result = await fetcher(`instruments-info?${query}`, 3, signal);
    instrumentRows.push(...requireList(result, "instruments-info"));
    const next = text(result.nextPageCursor);
    if (!next || cursors.has(next)) break;
    cursors.add(next);
    cursor = next;
  }
  const tickerRows = requireList(await tickerRequest, "linear tickers");
  const tickers = new Map(tickerRows.map((row) => [text(row.symbol), row]));
  const unique = new Map<string, PerpetualInstrument>();
  for (const row of instrumentRows) {
    const symbol = text(row.symbol), contractType = text(row.contractType), status = text(row.status);
    if (!/^[A-Z0-9]{3,32}$/.test(symbol) || contractType !== "LinearPerpetual" || status !== "Trading") continue;
    const priceFilter = object(row.priceFilter), leverageFilter = object(row.leverageFilter), ticker = tickers.get(symbol) ?? {};
    const baseCoin = text(row.baseCoin), quoteCoin = text(row.quoteCoin), settleCoin = text(row.settleCoin);
    if (!baseCoin || !quoteCoin || (settleCoin !== "USDT" && settleCoin !== "USDC")) continue;
    unique.set(symbol, {
      symbol, baseCoin, quoteCoin, settleCoin, displayName: text(row.displayName) || `${baseCoin}/${quoteCoin}`,
      tickSize: number(priceFilter.tickSize), priceScale: number(row.priceScale), maxLeverage: number(leverageFilter.maxLeverage),
      fundingInterval: number(row.fundingInterval), launchTime: number(row.launchTime), lastPrice: number(ticker.lastPrice),
      change24h: number(ticker.price24hPcnt) * 100, turnover24h: number(ticker.turnover24h), volume24h: number(ticker.volume24h),
      openInterestValue: number(ticker.openInterestValue),
    });
  }
  return [...unique.values()].sort((a, b) => b.turnover24h - a.turnover24h || a.symbol.localeCompare(b.symbol));
}

export function filterPerpetualInstruments(instruments: PerpetualInstrument[], query: string, settlement: "ALL" | "USDT" | "USDC") {
  const normalized = query.trim().toUpperCase();
  return instruments.filter((item) => (settlement === "ALL" || item.settleCoin === settlement) &&
    (!normalized || item.symbol.includes(normalized) || item.baseCoin.includes(normalized) || item.displayName.toUpperCase().includes(normalized)));
}
