import test from "node:test";
import assert from "node:assert/strict";
import { fetchPerpetualInstruments, filterPerpetualInstruments } from "../src/lib/perpetual-instruments.ts";
import { isSupportedSymbol } from "../src/lib/strategy-config.ts";

const instrument = (symbol: string, baseCoin: string, quoteCoin: "USDT" | "USDC") => ({
  symbol, baseCoin, quoteCoin, settleCoin: quoteCoin, contractType: "LinearPerpetual", status: "Trading", displayName: `${baseCoin}/${quoteCoin}`,
  priceScale: "4", launchTime: "1700000000000", fundingInterval: 480,
  priceFilter: { tickSize: "0.0001" }, leverageFilter: { maxLeverage: "50" },
});

test("perpetual catalogue follows Bybit cursor pagination and merges ticker statistics", async () => {
  const requested: string[] = [];
  const fetcher = async (path: string) => {
    requested.push(path);
    if (path.startsWith("tickers")) return { list: [
      { symbol: "BTCUSDT", lastPrice: "100000", price24hPcnt: "0.025", turnover24h: "9000000", volume24h: "90", openInterestValue: "500000" },
      { symbol: "ETHPERP", lastPrice: "5000", price24hPcnt: "-0.01", turnover24h: "2000000", volume24h: "400", openInterestValue: "200000" },
    ] };
    if (!path.includes("cursor=")) return { list: [instrument("BTCUSDT", "BTC", "USDT")], nextPageCursor: "page-2" };
    return { list: [instrument("ETHPERP", "ETH", "USDC"), { ...instrument("OLDUSDT", "OLD", "USDT"), status: "Closed" }], nextPageCursor: "" };
  };
  const result = await fetchPerpetualInstruments(undefined, fetcher);
  assert.deepEqual(result.map((item) => item.symbol), ["BTCUSDT", "ETHPERP"]);
  assert.equal(result[0].change24h, 2.5);
  assert.equal(result[1].maxLeverage, 50);
  assert.ok(requested.some((path) => path.includes("cursor=page-2")));
});

test("market search covers all loaded settlements while formatted dynamic symbols remain safe", () => {
  const instruments = [
    { symbol: "1000PEPEUSDT", baseCoin: "1000PEPE", quoteCoin: "USDT", settleCoin: "USDT", displayName: "1000PEPE/USDT", tickSize: .000001, priceScale: 6, maxLeverage: 25, fundingInterval: 480, launchTime: 1, lastPrice: .01, change24h: 1, turnover24h: 10, volume24h: 1, openInterestValue: 2 },
    { symbol: "ETHPERP", baseCoin: "ETH", quoteCoin: "USDC", settleCoin: "USDC", displayName: "ETHUSDC", tickSize: .01, priceScale: 2, maxLeverage: 50, fundingInterval: 480, launchTime: 1, lastPrice: 1, change24h: 0, turnover24h: 5, volume24h: 1, openInterestValue: 2 },
  ] as const;
  assert.deepEqual(filterPerpetualInstruments([...instruments], "pepe", "ALL").map((item) => item.symbol), ["1000PEPEUSDT"]);
  assert.deepEqual(filterPerpetualInstruments([...instruments], "", "USDC").map((item) => item.symbol), ["ETHPERP"]);
  assert.equal(isSupportedSymbol("1000PEPEUSDT"), true);
  assert.equal(isSupportedSymbol("ETHPERP"), true);
  assert.equal(isSupportedSymbol("../../BTCUSDT"), false);
  assert.equal(isSupportedSymbol("BTCUSD"), false);
});

test("catalogue remains available when bulk ticker statistics are temporarily unavailable", async () => {
  const fetcher = async (path: string) => {
    if (path.startsWith("tickers")) throw new Error("temporary ticker outage");
    return { list: [instrument("BTCUSDT", "BTC", "USDT")], nextPageCursor: "" };
  };
  const result = await fetchPerpetualInstruments(undefined, fetcher);
  assert.equal(result.length, 1);
  assert.equal(result[0].symbol, "BTCUSDT");
  assert.equal(result[0].lastPrice, 0);
});
