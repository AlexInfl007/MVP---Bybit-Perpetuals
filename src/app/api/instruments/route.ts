import { NextResponse } from "next/server";
import { fetchPerpetualInstruments } from "@/lib/perpetual-instruments";
import { safeMessage } from "@/lib/bybit-client";
import type { PerpetualInstrument } from "@/lib/perpetual-instruments";

export const dynamic = "force-dynamic";
let cached: { instruments: PerpetualInstrument[]; expiresAt: number } | null = null;
export async function GET(request: Request) {
  try {
    const instruments = cached && cached.expiresAt > Date.now() ? cached.instruments : await fetchPerpetualInstruments(request.signal);
    cached = { instruments, expiresAt: Date.now() + 60_000 };
    return NextResponse.json({ instruments, count: instruments.length, source: "Bybit linear perpetuals" }, {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" },
    });
  } catch (error) {
    return NextResponse.json({ instruments: [], error: safeMessage(error, "Bybit instruments unavailable") }, { status: 502 });
  }
}
