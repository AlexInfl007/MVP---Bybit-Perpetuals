import { NextRequest, NextResponse } from "next/server";
import { getJournalSnapshot, JOURNAL_LIMITS, listJournalOwners, saveJournalSnapshot } from "@/lib/journal-store";
import { fetchLiveMarketSnapshot } from "@/lib/live-market";
import { evaluateCriticalMarketHealth, normalizeCandles } from "@/lib/market";
import { reconcilePaperTrade } from "@/lib/paper-trading";
import { PAPER_TRADING_CONFIG, isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const authorized = process.env.NODE_ENV !== "production" || Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
  if (!authorized) return NextResponse.json({ error: "Unauthorized journal reconciliation" }, { status: 401 });
  try {
    const owners = await listJournalOwners();
    const offset = owners.length ? (Math.floor(Date.now() / 60_000) * JOURNAL_LIMITS.ownersPerReconcile) % owners.length : 0;
    const selected = [...owners.slice(offset), ...owners.slice(0, offset)].slice(0, JOURNAL_LIMITS.ownersPerReconcile);
    const snapshots = await Promise.all(selected.map((owner) => getJournalSnapshot(owner)));
    const marketKeys = new Set(snapshots.flatMap((snapshot) => snapshot.paperTrades.filter((trade) => trade.status === "OPEN").map((trade) => `${trade.symbol}:${trade.interval}`)));
    const markets = new Map<string, Awaited<ReturnType<typeof fetchLiveMarketSnapshot>>>();
    await Promise.all([...marketKeys].map(async (key) => {
      const [symbol, interval] = key.split(":");
      if (!isSupportedSymbol(symbol) || !isSupportedInterval(interval)) return;
      markets.set(key, await fetchLiveMarketSnapshot(symbol, interval, request.signal));
    }));
    let reconciledTrades = 0;
    for (const snapshot of snapshots) {
      const paperTrades = snapshot.paperTrades.map((trade) => {
        if (trade.status !== "OPEN") return trade;
        const market = markets.get(`${trade.symbol}:${trade.interval}`);
        if (!market || !isSupportedInterval(trade.interval)) return trade;
        const closed = normalizeCandles(market.klines, trade.interval, market.receivedAt, true).candles.at(-1) ?? null;
        const observed = normalizeCandles(market.klines, trade.interval, market.receivedAt, false).candles.at(-1);
        const bestBid = Number(market.orderbook.b[0]?.[0]), bestAsk = Number(market.orderbook.a[0]?.[0]);
        if (!observed || !Number.isFinite(bestBid) || !Number.isFinite(bestAsk) || bestBid <= 0 || bestAsk < bestBid) return trade;
        const markPrice = Number(market.ticker.markPrice || market.ticker.lastPrice);
        const next = reconcilePaperTrade(trade, {
          timestamp: market.receivedAt, candle: observed, bestBid, bestAsk,
          dataHealthy: evaluateCriticalMarketHealth(market, closed, market.receivedAt).passed,
          funding: market.funding.map((point) => ({ timestamp: Number(point.fundingRateTimestamp), rate: Number(point.fundingRate), markPrice }))
            .filter((point) => Number.isFinite(point.timestamp) && Number.isFinite(point.rate) && Number.isFinite(point.markPrice) && point.markPrice > 0 && Math.abs(market.receivedAt - point.timestamp) <= PAPER_TRADING_CONFIG.maximumObservationGapMs),
        });
        if (next !== trade) reconciledTrades += 1;
        return next;
      });
      await saveJournalSnapshot(snapshot.ownerId, { signals: snapshot.signals, paperTrades });
    }
    return NextResponse.json({ status: "ok", owners: selected.length, markets: markets.size, reconciledTrades, timestamp: Date.now() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Journal reconciliation failed" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
