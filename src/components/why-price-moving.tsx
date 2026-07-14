"use client";

import type { ExplanationFactor, MarketExplanation } from "@/lib/market-explanation";
import { formatPrice } from "@/lib/market";

export function WhyPriceMoving({ explanation }: { explanation: MarketExplanation | null }) {
  if (!explanation)
    return <section className="why-panel"><div className="why-heading"><div><small>WHY PRICE IS MOVING</small><b>Waiting for sufficient validated closed-candle context</b></div></div></section>;
  return (
    <section className="why-panel" aria-label="Why Price Is Moving">
      <div className="why-heading">
        <div><small>WHY PRICE IS MOVING</small><b>{explanation.summary}</b><span>Closed through {new Date(explanation.closedThrough).toLocaleString("ru-RU")}</span></div>
        <div className="pressure-bars" aria-label="Explainable pressure balance">
          <i className="bull-pressure" style={{ width: `${explanation.pressure.bullish}%` }} />
          <i className="neutral-pressure" style={{ width: `${explanation.pressure.neutral}%` }} />
          <i className="bear-pressure" style={{ width: `${explanation.pressure.bearish}%` }} />
        </div>
      </div>
      <div className="why-state">
        <State label="REGIME" value={explanation.regime} />
        <State label="REGIME AGE" value={`${explanation.regimeAnalysis.durationCandles} candles`} />
        <State label="REGIME STRENGTH*" value={`${explanation.regimeAnalysis.confidence.toFixed(0)}/100`} />
        <State label="IMPULSE" value={explanation.shortTermImpulse} />
        <State label="HIGHER TF" value={explanation.higherTimeframeTrend} />
        <State label="VOLATILITY" value={explanation.volatilityState} />
        <State label="LIQUIDITY STATE" value={explanation.states.liquidity.bias} />
        <State label="OI STATE" value={explanation.states.openInterest.state} />
        <State label="FUNDING STATE" value={explanation.states.funding.state} />
        <State label="FLOW STATE" value={explanation.states.orderFlow.state} />
        <State label="DATA QUALITY" value={`${explanation.pressure.dataQuality.toFixed(0)}/100`} />
        <State label="ANALYSIS CONFIDENCE*" value={`${explanation.pressure.confidence.toFixed(0)}/100`} />
      </div>
      <div className="factor-columns">
        <FactorList title="FACTORS SUPPORTING RISE" factors={explanation.bullishFactors} />
        <FactorList title="FACTORS SUPPORTING DECLINE" factors={explanation.bearishFactors} />
        <div className="target-list">
          <small>POSSIBLE TARGETS / INVALIDATION REFERENCES</small>
          {explanation.targets.slice(0, 6).map((target) => <div key={`${target.type}:${target.timestamp}:${target.price}`} title={target.reason}>
            <span>{target.type} · {target.timeframe}m</span><b>{formatPrice(target.price)}</b><em>{target.distancePercent.toFixed(2)}%</em>
          </div>)}
        </div>
      </div>
      <div className="score-components">
        {explanation.scoreComponents.map((item) => <div key={item.component} title={item.reason}>
          <span>{item.component}</span><i><b style={{ width: `${item.score}%` }} /></i><em>{item.score.toFixed(0)}</em>
        </div>)}
      </div>
      <div className="why-notes">
        <p><b>Liquidity state:</b> {explanation.states.liquidity.summary}</p>
        <p><b>Regime transition:</b> {explanation.regimeAnalysis.previous ? `${explanation.regimeAnalysis.previous} → ${explanation.regimeAnalysis.current}` : explanation.regimeAnalysis.current} at {new Date(explanation.regimeAnalysis.transitionedAt).toLocaleString("ru-RU")}. {explanation.regimeAnalysis.evidence.slice(0, 3).join(" · ")}</p>
        <p><b>OI:</b> {explanation.oiInterpretation}</p>
        <p><b>Funding:</b> {explanation.fundingInterpretation}</p>
        <p><b>Order flow:</b> {explanation.orderFlowInterpretation}</p>
        <p><b>Flow observations:</b> {explanation.flowObservations.map((item) => `${item.type}: ${item.summary}`).join(" · ") || "No bounded observation available"}</p>
        <p><b>Scenario invalidation:</b> {explanation.scenarioInvalidation ? `${formatPrice(explanation.scenarioInvalidation.price)} · ${explanation.scenarioInvalidation.reason}` : "No directional invalidation reference is strong enough yet"}</p>
        <p><b>Contradictions:</b> {explanation.contradictions.join(" · ") || "No material contradiction detected"}</p>
        <p>* Confidence measures evidence agreement and data quality; it is not a calibrated probability of price direction. Engine {explanation.explanationVersion}.</p>
      </div>
    </section>
  );
}

function State({ label, value }: { label: string; value: string }) {
  return <div><small>{label}</small><b>{value}</b></div>;
}

function FactorList({ title, factors }: { title: string; factors: ExplanationFactor[] }) {
  return <div className="factor-list"><small>{title}</small>{factors.length ? factors.map((item) => <article key={item.id} title={item.evidence.join(" · ")}>
    <div><b>{item.name}</b><span>{item.timeframe} · {new Date(item.timestamp).toLocaleTimeString("ru-RU")}</span></div>
    <strong>{item.value}</strong><em>{item.weight.toFixed(0)} weight · {item.state}</em><p>{item.explanation}</p>
  </article>) : <p>No active factor in this direction.</p>}</div>;
}
