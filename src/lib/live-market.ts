import { fetchBybit } from "./bybit-client.ts";
import { assembleMarketSnapshot } from "./market-route.ts";
import { OI_INTERVAL, RATIO_PERIOD, type SupportedInterval, type SupportedSymbol } from "./strategy-config.ts";

export async function fetchLiveMarketSnapshot(symbol: SupportedSymbol, interval: SupportedInterval, signal?: AbortSignal) {
  const results = await Promise.allSettled([
    fetchBybit(`kline?category=linear&symbol=${symbol}&interval=${interval}&limit=500`, 3, signal),
    fetchBybit(`orderbook?category=linear&symbol=${symbol}&limit=50`, 3, signal),
    fetchBybit(`tickers?category=linear&symbol=${symbol}`, 3, signal),
    fetchBybit(`open-interest?category=linear&symbol=${symbol}&intervalTime=${OI_INTERVAL[interval]}&limit=3`, 3, signal),
    fetchBybit(`account-ratio?category=linear&symbol=${symbol}&period=${RATIO_PERIOD[interval]}&limit=3`, 3, signal),
    fetchBybit(`funding/history?category=linear&symbol=${symbol}&limit=3`, 3, signal),
    fetchBybit(`recent-trade?category=linear&symbol=${symbol}&limit=60`, 3, signal),
  ]);
  return assembleMarketSnapshot(results, symbol, interval, Date.now());
}
