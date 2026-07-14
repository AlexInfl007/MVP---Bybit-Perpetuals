import { NextRequest, NextResponse } from "next/server";
import { getJournalSnapshot, isJournalOwner, JOURNAL_LIMITS, journalPersistenceStatus, saveJournalSnapshot } from "@/lib/journal-store";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function ownerOf(request: NextRequest) { return request.headers.get("x-journal-owner"); }
const headers = { "Cache-Control": "private, no-store", Vary: "x-journal-owner" };

export async function GET(request: NextRequest) {
  const owner = ownerOf(request);
  if (!isJournalOwner(owner)) return NextResponse.json({ error: "A valid anonymous journal owner is required" }, { status: 400, headers });
  const limit = consumeRateLimit(requestKey(request, "journal-read"), 60, 60_000);
  if (!limit.allowed) return NextResponse.json({ error: "Too many journal requests" }, { status: 429, headers: { ...headers, "Retry-After": String(Math.ceil((limit.resetAt - Date.now()) / 1_000)) } });
  try {
    return NextResponse.json({ snapshot: await getJournalSnapshot(owner), persistence: journalPersistenceStatus() }, { headers });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Journal persistence unavailable", persistence: journalPersistenceStatus() }, { status: 503, headers });
  }
}

export async function PUT(request: NextRequest) {
  const owner = ownerOf(request);
  if (!isJournalOwner(owner)) return NextResponse.json({ error: "A valid anonymous journal owner is required" }, { status: 400, headers });
  const length = Number(request.headers.get("content-length") || 0);
  if (length > JOURNAL_LIMITS.bodyBytes) return NextResponse.json({ error: "Journal payload is too large" }, { status: 413, headers });
  const limit = consumeRateLimit(requestKey(request, "journal-write"), 30, 60_000);
  if (!limit.allowed) return NextResponse.json({ error: "Too many journal writes" }, { status: 429, headers: { ...headers, "Retry-After": String(Math.ceil((limit.resetAt - Date.now()) / 1_000)) } });
  try {
    const payload = await request.json() as { signals?: unknown; paperTrades?: unknown };
    if (!Array.isArray(payload.signals) || !Array.isArray(payload.paperTrades) || payload.signals.length > JOURNAL_LIMITS.signals || payload.paperTrades.length > JOURNAL_LIMITS.paperTrades)
      return NextResponse.json({ error: "Invalid journal snapshot" }, { status: 400, headers });
    const snapshot = await saveJournalSnapshot(owner, { signals: payload.signals, paperTrades: payload.paperTrades });
    return NextResponse.json({ snapshot, persistence: journalPersistenceStatus() }, { headers });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Journal persistence unavailable", persistence: journalPersistenceStatus() }, { status: 503, headers });
  }
}
