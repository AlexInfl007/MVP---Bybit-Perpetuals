import { NextRequest, NextResponse } from "next/server";
import { safeMessage } from "@/lib/bybit-client";
import { consumeRateLimit, requestKey } from "@/lib/rate-limit";
import { evaluateRisk, type RiskRequest } from "@/lib/risk-engine";
import { DATA_WINDOWS, isSupportedInterval, isSupportedSymbol } from "@/lib/strategy-config";
import { SETUP_IDS, STRATEGY_CATALOG, type SetupId } from "@/lib/market";
import { evaluateProfitability } from "@/lib/strategy-validation";
import { getCachedValidation, listCachedValidations, validationCacheKey } from "@/lib/validation-cache";

type RiskApiRequest = Omit<RiskRequest, "profitabilityApproved" | "now"> & {
  interval: string;
  setup: SetupId;
};

export async function POST(request: NextRequest) {
  const rate = consumeRateLimit(requestKey(request, "risk"), 30, 60_000);
  if (!rate.allowed) return NextResponse.json({ error: "Too many risk requests" }, { status: 429 });
  try {
    const payload = await request.json() as RiskApiRequest;
    if (!isSupportedSymbol(payload.symbol) || !isSupportedInterval(payload.interval) || !SETUP_IDS.includes(payload.setup))
      return NextResponse.json({ error: "Unsupported symbol, interval or setup" }, { status: 400 });
    if (STRATEGY_CATALOG[payload.setup].direction !== payload.plan?.direction)
      return NextResponse.json({ error: "Setup direction does not match the execution plan" }, { status: 400 });
    const cached = await getCachedValidation(validationCacheKey(payload.symbol, payload.interval, DATA_WINDOWS.backtestMin));
    const profitability = cached
      ? evaluateProfitability(cached.result, Date.now(), (await listCachedValidations()).filter((item) => item !== cached).map((item) => item.result)).setupEligibility[payload.setup]
      : null;
    const decision = evaluateRisk({ ...payload, profitabilityApproved: profitability?.liveAllowed === true, now: Date.now() });
    return NextResponse.json({ ...decision, profitability: profitability ? { status: profitability.status, failedReasons: profitability.failedReasons } : { status: "NOT_VALIDATED", failedReasons: ["No current server-side setup validation exists"] } }, {
      status: decision.allowed ? 200 : 422,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return NextResponse.json({ error: safeMessage(error, "Risk evaluation unavailable") }, { status: 400 });
  }
}
