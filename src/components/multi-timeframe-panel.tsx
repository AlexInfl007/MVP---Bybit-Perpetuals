"use client";

import { useEffect, useState } from "react";
import type { MultiTimeframeAnalysis } from "@/lib/multi-timeframe";
import type { LiquidityLevel } from "@/lib/liquidity-analysis";

type MultiTimeframePanelProps = {
  symbol: string;
  interval: string;
  onLevels: (levels: LiquidityLevel[]) => void;
  onAnalysis?: (analysis: MultiTimeframeAnalysis) => void;
};

export function MultiTimeframePanel({ symbol, interval, onLevels, onAnalysis }: MultiTimeframePanelProps) {
  const key = `${symbol}:${interval}`;
  const [result, setResult] = useState<{ key: string; value: MultiTimeframeAnalysis | null }>({ key: "", value: null });
  const [error, setError] = useState("");
  const analysis = result.key === key ? result.value : null;
  const loading = result.key !== key && !error;

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/analysis?symbol=${symbol}&interval=${interval}`, { signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "MTF analysis unavailable");
        return payload as MultiTimeframeAnalysis;
      })
      .then((payload) => {
        setResult({ key, value: payload });
        setError("");
        onLevels(payload.summaries.flatMap((item) => item.levels));
        onAnalysis?.(payload);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "MTF analysis unavailable");
      });
    return () => controller.abort();
  }, [symbol, interval, key, onLevels, onAnalysis]);

  return (
    <section className="mtf-panel" aria-label="Multi-timeframe analysis">
      <div className="mtf-heading">
        <div><small>MULTI-TIMEFRAME DECISION</small><b>{loading ? "LOADING CLOSED WINDOWS..." : analysis?.verdict || "UNAVAILABLE"}</b></div>
        <span className={`mtf-verdict ${analysis?.allowed ? "allowed" : "rejected"}`}>{analysis?.alignment || "pending"}</span>
      </div>
      {error ? <p className="mtf-error">{error}</p> : (
        <div className="mtf-grid">
          {analysis?.summaries.map((summary) => (
            <article key={`${summary.role}:${summary.timeframe}`}>
              <small>{summary.role.toUpperCase()} · {summary.timeframe}m</small>
              <b className={summary.direction}>{summary.direction}</b>
              <span>{summary.candleCount.toLocaleString()} closed candles</span>
              <span>{summary.agreement} · {summary.reason}</span>
              <span>{summary.levels.length} relevant hypotheses</span>
              <ul>
                {summary.levels.slice(0, 3).map((level) => (
                  <li key={level.id} title={level.reasons.join(" · ")}>
                    <span>{level.label} · {level.status}</span>
                    <b>{displayPrice(level.price)}</b>
                    <em>{level.sourceTimeframe}m · strength {level.strength}/100 · relevance {level.relevance}/100 · {level.side} · zone {displayPrice(level.zoneLow)}–{displayPrice(level.zoneHigh)} · {level.touches} touches · {level.sweeps} sweeps · age {level.ageCandles} candles</em>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      )}
      {analysis && <p className="mtf-reasons">{analysis.reasons.join(" · ")}</p>}
    </section>
  );
}

function displayPrice(value: number) {
  return value.toLocaleString("en-US", { maximumFractionDigits: 4 });
}
