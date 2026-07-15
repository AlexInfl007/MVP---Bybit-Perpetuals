"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { compact, formatPrice } from "@/lib/market";
import type { TrackedWhalePosition, WhaleTrackerSettings, WhaleTrackerSnapshot } from "@/lib/whale-tracker-engine";

type Props = { symbol: string; interval: string; snapshot: WhaleTrackerSnapshot | null; settings: WhaleTrackerSettings; onSettings: (settings: WhaleTrackerSettings) => void };
const terminal = new Set(["EXIT_DETECTED", "FAILED", "POSSIBLE_FORCED_EXIT", "LOST_TRACK"]);
const choosePosition = (snapshot: WhaleTrackerSnapshot | null): TrackedWhalePosition | null => {
  if (!snapshot) return null;
  const positions = [snapshot.long, snapshot.short].filter((item): item is TrackedWhalePosition => Boolean(item));
  return positions.sort((a, b) => Number(terminal.has(a.state)) - Number(terminal.has(b.state)) || b.updatedAt - a.updatedAt)[0] ?? null;
};

export function WhaleTrackerPanel({ symbol, interval, snapshot, settings, onSettings }: Props) {
  const [persistence, setPersistence] = useState<"durable" | "live-only">("live-only");
  const [historical, setHistorical] = useState<WhaleTrackerSnapshot[]>([]);
  const lastPersistedAt = useRef(0);
  const lastPersistedEventCount = useRef(0);
  const position = choosePosition(snapshot);
  const events = useMemo(() => {
    const byId = new Map(historical.flatMap((item) => item.events).map((event) => [event.id, event]));
    for (const event of snapshot?.events ?? []) byId.set(event.id, event);
    return [...byId.values()].sort((a, b) => b.timestamp - a.timestamp).slice(0, 12);
  }, [historical, snapshot]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/whale-tracker?symbol=${symbol}&interval=${interval}`, { signal: controller.signal }).then(async (response) => {
      const payload = await response.json() as { snapshots?: WhaleTrackerSnapshot[]; persistence?: { durable?: boolean } };
      if (!response.ok) throw new Error("unavailable");
      setHistorical(Array.isArray(payload.snapshots) ? payload.snapshots : []);
      setPersistence(payload.persistence?.durable ? "durable" : "live-only");
    }).catch(() => { if (!controller.signal.aborted) { setHistorical([]); setPersistence("live-only"); } });
    return () => controller.abort();
  }, [interval, symbol]);

  useEffect(() => {
    if (!snapshot || !settings.enabled) return;
    const eventCount = snapshot.events.length;
    if (snapshot.updatedAt - lastPersistedAt.current < 10_000 && eventCount === lastPersistedEventCount.current) return;
    lastPersistedAt.current = snapshot.updatedAt;
    lastPersistedEventCount.current = eventCount;
    fetch(`/api/whale-tracker?symbol=${symbol}&interval=${interval}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ snapshots: [snapshot] }),
    }).then((response) => setPersistence(response.ok ? "durable" : "live-only")).catch(() => setPersistence("live-only"));
  }, [interval, settings.enabled, snapshot, symbol]);

  const update = (next: Partial<WhaleTrackerSettings>) => onSettings({ ...settings, ...next });
  const toggles: [keyof WhaleTrackerSettings, string][] = [
    ["showEntries", "Entries"], ["showAdding", "Adding"], ["showDefense", "Defense"], ["showPartialExits", "Partial exits"],
    ["showExits", "Exits"], ["showWhaleVwap", "Whale VWAP"], ["showEntryZone", "Entry zone"], ["showInvalidation", "Invalidation"],
  ];
  return (
    <section className="whale-panel" aria-label="Axiom Whale Tracker">
      <div className="whale-heading">
        <div><small>AWT LIVE · NOT YET HISTORICALLY VALIDATED</small><b>AXIOM WHALE TRACKER</b><span>Probabilistic public-data hypothesis · not an identified participant or exact position</span></div>
        <button className={settings.enabled ? "active" : ""} onClick={() => update({ enabled: !settings.enabled })}>WHALE TRACKER: {settings.enabled ? "ON" : "OFF"}</button>
      </div>
      <div className="whale-settings">
        {toggles.map(([key, label]) => <button key={key} className={Boolean(settings[key]) ? "active" : ""} onClick={() => update({ [key]: !settings[key] })}>{label}</button>)}
        <label>Sensitivity <select value={settings.sensitivity} onChange={(event) => update({ sensitivity: event.target.value as WhaleTrackerSettings["sensitivity"] })}><option>CONSERVATIVE</option><option>BALANCED</option><option>AGGRESSIVE</option></select></label>
        <label>Min confidence <input type="range" min="40" max="90" step="5" value={settings.minimumConfidence} onChange={(event) => update({ minimumConfidence: Number(event.target.value) })} /><b>{settings.minimumConfidence}%</b></label>
      </div>
      {!settings.enabled ? <div className="whale-empty">WHALE TRACKER DISABLED</div> : snapshot?.conflict ? <div className="whale-conflict"><b>WHALE CONFLICT</b><span>NO CLEAR LARGE-PLAYER EDGE</span></div> : position ? (
        <div className="whale-body">
          <div className="whale-primary"><small>DIRECTION / STATE</small><b className={position.direction === "LONG" ? "bullish" : "bearish"}>{position.direction} · {position.state}</b><span>{snapshot?.context}</span></div>
          <div><small>ENTRY ZONE</small><b>{formatPrice(position.entryLow)}–{formatPrice(position.entryHigh)}</b><span>Estimated entry {formatPrice(position.estimatedAverageEntry)}</span></div>
          <div><small>WHALE VWAP</small><b>{formatPrice(position.whaleVwap)}</b><span>Observed notional ${compact(position.observedEntryNotional + position.observedAddedNotional)} · {position.sizeClass}</span></div>
          <div><small>CONFIDENCE</small><b>{position.entryConfidence}% / {position.holdingConfidence}%</b><span>Entry / holding · exit probability {position.exitScore}%</span></div>
          <div><small>DATA QUALITY</small><b>{position.dataQuality}%</b><span>{snapshot?.stale ? "STALE — hypothesis confidence reduced" : `Last evidence ${Math.max(0, Math.round(((snapshot?.updatedAt ?? position.updatedAt) - position.lastEvidenceAt) / 1_000))} sec ago`}</span></div>
          <div><small>DEFENSE</small><b>{position.defenseLevels.length}</b><span>levels · OI/public flow evidence is probabilistic</span></div>
        </div>
      ) : <div className="whale-empty">NO RELIABLE LARGE-PLAYER POSITION DETECTED</div>}
      <div className="whale-journal"><b>STATE TRANSITION JOURNAL</b>{events.length ? events.map((event) => <span key={event.id}><time>{new Date(event.timestamp).toLocaleTimeString()}</time><i className={event.direction === "LONG" ? "bullish" : "bearish"}>{event.direction}</i><strong>{event.state}</strong><em>{event.reasons[0]}</em></span>) : <p>No immutable AWT transitions recorded yet.</p>}</div>
      <footer>{persistence === "live-only" ? "LIVE SESSION ONLY · HISTORICAL WHALE TRACKING IS NOT AVAILABLE" : "DURABLE MICROSTRUCTURE HISTORY ACTIVE"}</footer>
    </section>
  );
}
