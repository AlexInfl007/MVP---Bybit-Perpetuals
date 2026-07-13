export type RawCandle = [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];

export type Market = {
  source: string;
  receivedAt: number;
  symbol: string;
  interval: string;
  klines: RawCandle[];
  orderbook: { b: string[][]; a: string[][]; ts: number };
  ticker: {
    lastPrice: string;
    price24hPcnt: string;
    turnover24h: string;
    fundingRate: string;
    nextFundingTime: string;
    openInterest: string;
  };
  oi: { openInterest: string; timestamp: string }[];
};

export type Candle = {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
};

export type Analysis = {
  last: Candle;
  upper: number;
  lower: number;
  imbalance: number;
  oiChange: number;
  momentum: number;
  volRatio: number;
  score: number;
  signal:
    | "CONFIRMED KNIFE LONG"
    | "MOMENTUM LONG"
    | "LIQUIDITY SWEEP"
    | "WAIT FOR CONFIRMATION";
  bids: number[][];
  asks: number[][];
  regime: "EXPANSION" | "CONTRACTION" | "BALANCED";
};

export function parseCandles(market: Market | null): Candle[] {
  return (
    market?.klines
      .map((x) => ({
        t: +x[0],
        o: +x[1],
        h: +x[2],
        l: +x[3],
        c: +x[4],
        v: +x[5],
      }))
      .reverse() ?? []
  );
}

export function analyze(
  candles: Candle[],
  market: Market | null,
): Analysis | null {
  if (candles.length < 30 || !market) return null;
  const last = candles[candles.length - 1];
  const recent = candles.slice(-48);
  const avgV = recent.reduce((sum, item) => sum + item.v, 0) / recent.length;
  const highs = recent
    .filter(
      (item, i, all) =>
        i > 1 &&
        i < all.length - 2 &&
        item.h > all[i - 1].h &&
        item.h > all[i + 1].h,
    )
    .sort((a, b) => b.h - a.h);
  const lows = recent
    .filter(
      (item, i, all) =>
        i > 1 &&
        i < all.length - 2 &&
        item.l < all[i - 1].l &&
        item.l < all[i + 1].l,
    )
    .sort((a, b) => a.l - b.l);
  const upper = highs[0]?.h ?? Math.max(...recent.map((item) => item.h));
  const lower = lows[0]?.l ?? Math.min(...recent.map((item) => item.l));
  const bids = market.orderbook.b.map((item) => [+item[0], +item[1]]);
  const asks = market.orderbook.a.map((item) => [+item[0], +item[1]]);
  const bidVolume = bids.reduce((sum, item) => sum + item[1], 0);
  const askVolume = asks.reduce((sum, item) => sum + item[1], 0);
  const imbalance = (bidVolume - askVolume) / (bidVolume + askVolume || 1);
  const oiNow = +(market.oi[0]?.openInterest || 0);
  const oiPrevious = +(market.oi[1]?.openInterest || oiNow);
  const oiChange = oiPrevious ? (oiNow / oiPrevious - 1) * 100 : 0;
  const momentum = (last.c / recent[0].o - 1) * 100;
  const volRatio = last.v / (avgV || 1);
  const sweep = last.l < lower * 1.001 && last.c > lower;
  const knife = sweep && volRatio > 1.35 && imbalance > 0;
  const momentumLong = momentum > 0.45 && volRatio > 1.2 && oiChange >= 0;
  const factors = [
    Math.abs(imbalance) > 0.08,
    volRatio > 1.15,
    Math.abs(oiChange) > 0.05,
    Math.abs(momentum) > 0.25,
    Math.abs(+market.ticker.fundingRate) < 0.001,
  ];
  const score = Math.min(
    42 + factors.filter(Boolean).length * 9 + (knife || momentumLong ? 8 : 0),
    92,
  );
  const signal = knife
    ? "CONFIRMED KNIFE LONG"
    : momentumLong
      ? "MOMENTUM LONG"
      : sweep
        ? "LIQUIDITY SWEEP"
        : "WAIT FOR CONFIRMATION";
  const regime =
    volRatio > 1.25
      ? "EXPANSION"
      : volRatio < 0.75
        ? "CONTRACTION"
        : "BALANCED";
  return {
    last,
    upper,
    lower,
    imbalance,
    oiChange,
    momentum,
    volRatio,
    score,
    signal,
    bids,
    asks,
    regime,
  };
}

export type BacktestResult = {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  expectancy: number;
  profitFactor: number;
};

export function runBacktest(candles: Candle[]): BacktestResult {
  let trades = 0,
    wins = 0,
    losses = 0,
    totalR = 0,
    grossWin = 0,
    grossLoss = 0;
  for (let i = 30; i < candles.length - 8; i += 1) {
    const window = candles.slice(i - 30, i);
    const candle = candles[i];
    const priorLow = Math.min(...window.map((item) => item.l));
    const avgVolume =
      window.reduce((sum, item) => sum + item.v, 0) / window.length;
    if (
      !(
        candle.l <= priorLow * 1.001 &&
        candle.c > priorLow &&
        candle.v > avgVolume * 1.15
      )
    )
      continue;
    const risk = Math.max(candle.c - candle.l, candle.c * 0.001);
    const target = candle.c + risk * 2;
    const stop = candle.c - risk;
    const future = candles.slice(i + 1, i + 9);
    const targetIndex = future.findIndex((item) => item.h >= target);
    const stopIndex = future.findIndex((item) => item.l <= stop);
    trades += 1;
    if (targetIndex >= 0 && (stopIndex < 0 || targetIndex < stopIndex)) {
      wins += 1;
      totalR += 2;
      grossWin += 2;
    } else {
      losses += 1;
      totalR -= 1;
      grossLoss += 1;
    }
  }
  return {
    trades,
    wins,
    losses,
    winRate: trades ? (wins / trades) * 100 : 0,
    expectancy: trades ? totalR / trades : 0,
    profitFactor: grossLoss ? grossWin / grossLoss : grossWin,
  };
}

export const formatPrice = (value: number) =>
  value.toLocaleString("en-US", {
    minimumFractionDigits: value < 100 ? 2 : 1,
    maximumFractionDigits: value < 100 ? 4 : 1,
  });
export const compact = (value: number) =>
  Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
