import { NextResponse } from "next/server";
import { STRATEGY, SUPPORTED_INTERVALS, SUPPORTED_SYMBOLS } from "@/lib/strategy-config";

export function GET() {
  const ready = SUPPORTED_SYMBOLS.length > 0 && SUPPORTED_INTERVALS.length > 0;
  return NextResponse.json(
    { status: ready ? "ready" : "not-ready", strategyVersion: STRATEGY.version, timestamp: Date.now() },
    { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
