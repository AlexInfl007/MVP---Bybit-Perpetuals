import type { Candle, RawCandle } from "@/lib/market";

export type BacktestMetrics = {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  expectancyR: number;
  profitFactor: number;
  netR: number;
  maxDrawdownR: number;
  averageWinR: number;
  averageLossR: number;
};

export type AdvancedBacktestResult = {
  symbol: string;
  interval: string;
  candles: number;
  from: number;
  to: number;
  train: BacktestMetrics;
  outOfSample: BacktestMetrics;
  verdict: "PASS" | "REJECT" | "INSUFFICIENT_SAMPLE";
  confidence: number;
  overfitWarning: boolean;
  assumptions: {
    feeBpsPerSide: number;
    slippageBpsPerSide: number;
    targetR: number;
    maxHoldingCandles: number;
  };
};

const emptyMetrics = (): BacktestMetrics => ({
  trades: 0,
  wins: 0,
  losses: 0,
  winRate: 0,
  expectancyR: 0,
  profitFactor: 0,
  netR: 0,
  maxDrawdownR: 0,
  averageWinR: 0,
  averageLossR: 0,
});

export function rawToCandles(rows: RawCandle[]): Candle[] {
  return rows
    .map((row) => ({
      t: +row[0],
      o: +row[1],
      h: +row[2],
      l: +row[3],
      c: +row[4],
      v: +row[5],
    }))
    .sort((a, b) => a.t - b.t);
}

function ema(values: number[], period: number) {
  const output = new Array<number>(values.length).fill(Number.NaN);
  const alpha = 2 / (period + 1);
  let current = values[0] ?? 0;
  for (let i = 0; i < values.length; i += 1) {
    current = i === 0 ? values[i] : values[i] * alpha + current * (1 - alpha);
    output[i] = current;
  }
  return output;
}

function atr(candles: Candle[], period = 14) {
  const ranges = candles.map((candle, index) =>
    index === 0
      ? candle.h - candle.l
      : Math.max(
          candle.h - candle.l,
          Math.abs(candle.h - candles[index - 1].c),
          Math.abs(candle.l - candles[index - 1].c),
        ),
  );
  return ema(ranges, period);
}

function evaluate(
  candles: Candle[],
  start: number,
  end: number,
  feeBps: number,
  slippageBps: number,
): BacktestMetrics {
  if (candles.length < 80) return emptyMetrics();
  const closes = candles.map((item) => item.c),
    fast = ema(closes, 20),
    slow = ema(closes, 50),
    volatility = atr(candles);
  const outcomes: number[] = [];
  for (
    let i = Math.max(60, start);
    i < Math.min(end, candles.length - 13);
    i += 1
  ) {
    const history = candles.slice(i - 30, i),
      signal = candles[i],
      entryCandle = candles[i + 1];
    const priorLow = Math.min(...history.map((item) => item.l)),
      priorHigh = Math.max(...history.map((item) => item.h));
    const averageVolume =
      history.reduce((sum, item) => sum + item.v, 0) / history.length;
    const volumeRatio = signal.v / (averageVolume || 1),
      atrPercent = (volatility[i] / signal.c) * 100;
    const trendAligned = fast[i] > slow[i] && slow[i] > slow[i - 5];
    const liquiditySweep =
      signal.l < priorLow &&
      signal.c > priorLow &&
      signal.c > signal.o &&
      volumeRatio >= 1.2;
    const momentumBreakout =
      signal.c > priorHigh && volumeRatio >= 1.5 && signal.c > signal.o;
    if (
      !trendAligned ||
      (!liquiditySweep && !momentumBreakout) ||
      atrPercent < 0.12 ||
      atrPercent > 4
    )
      continue;
    const entry = entryCandle.o,
      stop = Math.min(signal.l, entry - volatility[i] * 1.2),
      risk = entry - stop;
    if (!(risk > 0) || risk / entry > 0.04) continue;
    const target = entry + risk * 2,
      future = candles.slice(i + 1, Math.min(i + 13, end));
    if (!future.length) continue;
    const targetIndex = future.findIndex((item) => item.h >= target),
      stopIndex = future.findIndex((item) => item.l <= stop);
    const tradingCostR =
      (entry * (((feeBps + slippageBps) * 2) / 10000)) / risk;
    let resultR: number;
    if (stopIndex >= 0 && (targetIndex < 0 || stopIndex <= targetIndex))
      resultR = -1 - tradingCostR;
    else if (targetIndex >= 0) resultR = 2 - tradingCostR;
    else resultR = (future[future.length - 1].c - entry) / risk - tradingCostR;
    outcomes.push(resultR);
    i += Math.max(
      1,
      Math.min(
        targetIndex < 0 ? 12 : targetIndex + 1,
        stopIndex < 0 ? 12 : stopIndex + 1,
      ),
    );
  }
  if (!outcomes.length) return emptyMetrics();
  const wins = outcomes.filter((value) => value > 0),
    losses = outcomes.filter((value) => value <= 0);
  let equity = 0,
    peak = 0,
    maxDrawdownR = 0;
  for (const value of outcomes) {
    equity += value;
    peak = Math.max(peak, equity);
    maxDrawdownR = Math.max(maxDrawdownR, peak - equity);
  }
  const grossWin = wins.reduce((sum, value) => sum + value, 0),
    grossLoss = Math.abs(losses.reduce((sum, value) => sum + value, 0));
  return {
    trades: outcomes.length,
    wins: wins.length,
    losses: losses.length,
    winRate: (wins.length / outcomes.length) * 100,
    expectancyR: equity / outcomes.length,
    profitFactor: grossLoss ? grossWin / grossLoss : grossWin,
    netR: equity,
    maxDrawdownR,
    averageWinR: wins.length ? grossWin / wins.length : 0,
    averageLossR: losses.length ? grossLoss / losses.length : 0,
  };
}

export function runAdvancedBacktest(
  symbol: string,
  interval: string,
  candles: Candle[],
): AdvancedBacktestResult {
  const assumptions = {
    feeBpsPerSide: 6,
    slippageBpsPerSide: 2,
    targetR: 2,
    maxHoldingCandles: 12,
  };
  const split = Math.floor(candles.length * 0.7);
  const train = evaluate(
    candles,
    60,
    split,
    assumptions.feeBpsPerSide,
    assumptions.slippageBpsPerSide,
  );
  const outOfSample = evaluate(
    candles,
    split,
    candles.length,
    assumptions.feeBpsPerSide,
    assumptions.slippageBpsPerSide,
  );
  const enough = outOfSample.trades >= 20;
  const passed =
    enough &&
    outOfSample.expectancyR > 0.05 &&
    outOfSample.profitFactor >= 1.15 &&
    outOfSample.maxDrawdownR <= 10;
  const verdict = !enough ? "INSUFFICIENT_SAMPLE" : passed ? "PASS" : "REJECT";
  return {
    symbol,
    interval,
    candles: candles.length,
    from: candles[0]?.t ?? 0,
    to: candles[candles.length - 1]?.t ?? 0,
    train,
    outOfSample,
    verdict,
    confidence: Math.min(100, (outOfSample.trades / 40) * 100),
    overfitWarning: train.expectancyR > 0 && outOfSample.expectancyR <= 0,
    assumptions,
  };
}
