import { NextRequest, NextResponse } from "next/server";
import { appendOrderFlowBars, getOrderFlowBars, orderFlowPersistenceStatus } from "@/lib/order-flow-store";
import type { OrderFlowBar } from "@/lib/order-flow-engine";
import { isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "public, max-age=0, must-revalidate" };
const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value);
function validBar(value: unknown, symbol: string): value is OrderFlowBar {
  if (!value || typeof value !== "object") return false;
  const bar = value as Partial<OrderFlowBar>;
  const score = bar.score;
  return bar.symbol === symbol && bar.finalized === true && finite(bar.intervalMs) && (bar.intervalMs as number) > 0 &&
    finite(bar.start) && finite(bar.end) && (bar.end as number) > (bar.start as number) && finite(bar.confidence) &&
    (bar.confidence as number) >= 0 && (bar.confidence as number) <= 100 && (score === null || (finite(score) && (score as number) >= -100 && (score as number) <= 100));
}

function selection(request: NextRequest) {
  const symbol = request.nextUrl.searchParams.get("symbol") ?? "";
  const interval = request.nextUrl.searchParams.get("interval") ?? "";
  return isSupportedSymbol(symbol) && isSupportedInterval(interval) ? { symbol, interval } : null;
}

export async function GET(request: NextRequest) {
  const selected = selection(request);
  if (!selected) return NextResponse.json({ error: "Unsupported symbol or interval" }, { status: 400, headers });
  try { return NextResponse.json({ bars: await getOrderFlowBars(selected.symbol, selected.interval), persistence: orderFlowPersistenceStatus() }, { headers }); }
  catch (error) { return NextResponse.json({ bars: [], error: error instanceof Error ? error.message : "Order-flow history unavailable", persistence: orderFlowPersistenceStatus() }, { status: 503, headers }); }
}

export async function PUT(request: NextRequest) {
  const selected = selection(request);
  if (!selected) return NextResponse.json({ error: "Unsupported symbol or interval" }, { status: 400, headers });
  const limit = consumeRateLimit(requestKey(request, "order-flow-write"), 30, 60_000);
  if (!limit.allowed) return NextResponse.json({ error: "Too many order-flow writes" }, { status: 429, headers });
  if (Number(request.headers.get("content-length") || 0) > 250_000) return NextResponse.json({ error: "Order-flow batch is too large" }, { status: 413, headers });
  try {
    const payload = await request.json() as { bars?: unknown };
    if (!Array.isArray(payload.bars) || payload.bars.length > 100) return NextResponse.json({ error: "Invalid order-flow batch" }, { status: 400, headers });
    const bars = payload.bars.filter((bar): bar is OrderFlowBar => validBar(bar, selected.symbol));
    const saved = await appendOrderFlowBars(selected.symbol, selected.interval, bars);
    return NextResponse.json({ accepted: bars.length, stored: saved.length, persistence: orderFlowPersistenceStatus() }, { headers });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Order-flow persistence unavailable", persistence: orderFlowPersistenceStatus() }, { status: 503, headers }); }
}
