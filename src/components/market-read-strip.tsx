import type { MarketExplanation } from "@/lib/market-explanation";
import { formatPrice } from "@/lib/market";
import { deriveMarketRead } from "@/lib/market-read";

export function MarketReadStrip({ explanation, locale = "en" }: { explanation: MarketExplanation | null; locale?: "en" | "ru" }) {
  const ru = locale === "ru";
  if (!explanation) return <section className="market-read-strip unavailable" aria-label={ru ? "Краткое чтение рынка" : "Compact market read"}><b>{ru ? "НЕДОСТАТОЧНО ДАННЫХ" : "INSUFFICIENT DATA"}</b><span>{ru ? "Ожидание закрытых свечей и контекста" : "Waiting for closed candles and context"}</span></section>;
  const balance = explanation.pressure.bullish - explanation.pressure.bearish;
  const direction = deriveMarketRead(explanation.pressure.bullish, explanation.pressure.bearish, explanation.pressure.dataQuality, explanation.pressure.confidence);
  const topFactor = (balance >= 0 ? explanation.bullishFactors : explanation.bearishFactors).toSorted((a, b) => b.weight - a.weight)[0];
  const invalidation = explanation.scenarioInvalidation;
  return <section className={`market-read-strip ${direction.toLowerCase()}`} aria-label={ru ? "Краткое чтение рынка" : "Compact market read"}>
    <div className="market-read-direction"><small>{ru ? "БАЛАНС ДАВЛЕНИЯ" : "PRESSURE BALANCE"}</small><b>{direction}</b></div>
    <div className="market-read-pressure" aria-label={`${explanation.pressure.bullish}% bullish, ${explanation.pressure.bearish}% bearish`}><i style={{ width: `${explanation.pressure.bullish}%` }} /><em style={{ width: `${explanation.pressure.bearish}%` }} /></div>
    <span><small>{ru ? "РЕЖИМ" : "REGIME"}</small><b>{explanation.regime}</b></span>
    <span><small>{ru ? "ИМПУЛЬС" : "IMPULSE"}</small><b>{explanation.shortTermImpulse}</b></span>
    <span><small>{ru ? "СОГЛАСОВАННОСТЬ" : "AGREEMENT"}</small><b>{explanation.pressure.confidence.toFixed(0)}/100</b></span>
    <span className="market-read-factor" title={topFactor?.explanation}><small>{ru ? "ВЕДУЩИЙ ФАКТОР" : "LEADING FACTOR"}</small><b>{topFactor?.category ?? (ru ? "нет" : "none")}</b></span>
    <span><small>{ru ? "ОТМЕНА СЦЕНАРИЯ" : "INVALIDATION"}</small><b>{invalidation ? formatPrice(invalidation.price) : "—"}</b></span>
    <strong>{ru ? "КОНТЕКСТ · НЕ ПРОГНОЗ" : "CONTEXT · NOT A FORECAST"}</strong>
  </section>;
}
