import { NextResponse } from "next/server";
import { STRATEGY, SUPPORTED_INTERVALS, SUPPORTED_SYMBOLS } from "@/lib/strategy-config";
import { probeDurableStore } from "@/lib/durable-store";

export const dynamic = "force-dynamic";

export async function GET() {
  const persistence = await probeDurableStore();
  const ready = SUPPORTED_SYMBOLS.length > 0 && SUPPORTED_INTERVALS.length > 0 && persistence.configured && persistence.durable;
  return NextResponse.json(
    { status: ready ? "ready" : "not-ready", strategyVersion: STRATEGY.version, persistence, timestamp: Date.now() },
    { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
