import { NextRequest, NextResponse } from "next/server";
import { appendWhaleTrackerSnapshots, getWhaleTrackerHistory, whaleTrackerPersistenceStatus } from "@/lib/whale-tracker-store";
import type { WhaleTrackerSnapshot } from "@/lib/whale-tracker-engine";
import { isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "public, max-age=0, must-revalidate" };
function selection(request: NextRequest) {
  const symbol = request.nextUrl.searchParams.get("symbol") ?? "", interval = request.nextUrl.searchParams.get("interval") ?? "";
  return isSupportedSymbol(symbol) && isSupportedInterval(interval) ? { symbol, interval } : null;
}
function validSnapshot(value: unknown, symbol: string, interval: string): value is WhaleTrackerSnapshot {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<WhaleTrackerSnapshot>;
  return item.symbol === symbol && item.interval === interval && Number.isFinite(item.updatedAt) && Number.isFinite(item.dataQuality) &&
    (item.dataQuality as number) >= 0 && (item.dataQuality as number) <= 100 && Array.isArray(item.events) && item.events.length <= 500 && Array.isArray(item.clusters) && item.clusters.length <= 120;
}
export async function GET(request: NextRequest) {
  const selected = selection(request); if (!selected) return NextResponse.json({ error: "Unsupported symbol or interval" }, { status: 400, headers });
  try { return NextResponse.json({ snapshots: await getWhaleTrackerHistory(selected.symbol, selected.interval), persistence: whaleTrackerPersistenceStatus() }, { headers }); }
  catch (error) { return NextResponse.json({ snapshots: [], error: error instanceof Error ? error.message : "Whale history unavailable", persistence: whaleTrackerPersistenceStatus() }, { status: 503, headers }); }
}
export async function PUT(request: NextRequest) {
  const selected = selection(request); if (!selected) return NextResponse.json({ error: "Unsupported symbol or interval" }, { status: 400, headers });
  const limit = consumeRateLimit(requestKey(request, "whale-tracker-write"), 20, 60_000);
  if (!limit.allowed) return NextResponse.json({ error: "Too many whale-tracker writes" }, { status: 429, headers });
  if (Number(request.headers.get("content-length") || 0) > 500_000) return NextResponse.json({ error: "Whale-tracker payload is too large" }, { status: 413, headers });
  try {
    const payload = await request.json() as { snapshots?: unknown };
    if (!Array.isArray(payload.snapshots) || payload.snapshots.length > 10) return NextResponse.json({ error: "Invalid whale-tracker batch" }, { status: 400, headers });
    const snapshots = payload.snapshots.filter((item): item is WhaleTrackerSnapshot => validSnapshot(item, selected.symbol, selected.interval));
    const saved = await appendWhaleTrackerSnapshots(selected.symbol, selected.interval, snapshots);
    return NextResponse.json({ accepted: snapshots.length, stored: saved.length, persistence: whaleTrackerPersistenceStatus() }, { headers });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Whale persistence unavailable" }, { status: 503, headers }); }
}
