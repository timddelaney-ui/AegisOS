import React, { useEffect, useState } from "react";
import { useOperatorTelemetry } from "../../context/OperatorTelemetryContext";
import { downloadFile } from "../../lib/shadow/shadowReport";
import { openTrial } from "../../lib/shadow/trial";

export default function LiveTrial({ scope, trialId }) {
  return <ScopedTrial key={JSON.stringify([scope, trialId])} scope={scope} trialId={trialId} />;
}

function ScopedTrial({ scope, trialId }) {
  const { feedMode, observeSnapshots } = useOperatorTelemetry();
  const [age, setAge] = useState("");
  const [trial, setTrial] = useState(null);
  const [running, setRunning] = useState(false);
  const [latest, setLatest] = useState(null);
  const [error, setError] = useState("");
  const [count, setCount] = useState(0);
  const maxAgeMs = Number(age) * 1000;
  const configured = Boolean(scope.user && scope.team && scope.rig && scope.job && scope.run && scope.revision && trialId &&
    Number.isFinite(maxAgeMs) && maxAgeMs > 0);
  const live = feedMode === "LIVE" && !!observeSnapshots;

  const open = () => {
    try {
      const next = openTrial(scope, trialId, maxAgeMs);
      setTrial(next);
      setCount(next.records.length);
      setError("");
    } catch (e) { setError(`Cannot open local trial: ${e.message}`); }
  };

  useEffect(() => {
    if (!running) return;
    if (!live) {
      setRunning(false);
      setError("Live mode ended. Review the gap before restarting.");
      return;
    }
    let active = true;
    let lastTime = Date.now();
    const save = (fn) => {
      if (!active) return;
      try {
        const record = fn();
        setCount(trial.records.length);
        if (record) {
          if (!record.error) lastTime = record.time;
          setLatest(record);
        }
      } catch (e) {
        active = false;
        setRunning(false);
        setError(`Capture stopped. Export retained rows. ${e.message}`);
      }
    };
    save(() => trial.mark("Start: permission, rig, mapping and units confirmed", Date.now()));
    const interrupt = (reason) => {
      if (!active) return;
      setLatest(null);
      setRunning(false);
      setError(`${reason}. Capture stopped. Review the gap before restarting.`);
      save(() => trial.mark(reason, Date.now()));
      active = false;
    };
    const unsubscribe = observeSnapshots(sample => {
      if (!sample) interrupt("Transport gap");
      else if (Date.now() - lastTime > maxAgeMs || Date.now() < lastTime) interrupt("Snapshot expired or clock changed");
      else save(() => trial.capture(sample, Date.now()));
    });
    const leave = () => interrupt("Page hidden");
    window.addEventListener("pagehide", leave);
    const timer = setInterval(() => {
      if (Date.now() - lastTime > maxAgeMs || Date.now() < lastTime) interrupt("Snapshot expired or clock changed");
    }, 250);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", leave);
      clearInterval(timer);
    };
  }, [running, live, observeSnapshots, trial, maxAgeMs]);

  const stop = () => {
    setRunning(false);
    setLatest(null);
    try {
      trial.mark("Stopped by observer", Date.now());
      setCount(trial.records.length);
    } catch (e) { setError(`Stop marker not saved: ${e.message}`); }
  };
  return <section className="cab-card space-y-3 p-4 text-sm text-slate-100">
    <h2 className="font-bold">Read-only live trial · UNVERIFIED</h2>
    <p>Rig: {scope.rig || "not selected"}. Capture raw MQTT snapshots only while this page is open. No held or simulated cockpit values. A simulator publishing MQTT is indistinguishable: verify the source first.</p>
    <p>Trial {trialId} · map {scope.revision}. Use the same scope and agreed maximum edge age to reopen after reload. Export before closing this tab; local session data is temporary.</p>
    <label className="block">Maximum age (seconds)
      <input className="cab-input" type="number" step="any" disabled={!!trial} value={age} onChange={e => setAge(e.target.value)} />
    </label>
    {!trial && <button className="cab-btn" disabled={!configured} onClick={open}>Open local trial</button>}
    {!live && <p role="status">Capture unavailable. Select an authorized rig and LIVE mode. Do not connect without site permission.</p>}
    {trial && <>
      <p>{count} local rows including gaps and markers. Compare the CSV with an independent, time-aligned log.</p>
      <div className="flex flex-wrap gap-3">
        {running ? <button className="cab-btn" onClick={stop}>Stop capture</button> :
          <button className="cab-btn" disabled={!live} onClick={() => {
            if (window.confirm(`Trial ${trialId} on ${scope.rig}: confirm site authorization, read-only isolation, clock alignment, channel mapping, units and ${age} s age limit. Start observation only?`)) {
              setError(""); setLatest(null); setRunning(true);
            }
          }}>Start observation</button>}
        <button className="cab-btn" disabled={!count} onClick={() => downloadFile("csv", trial.csv(), "aegis-unverified-trial")}>Export trial CSV</button>
      </div>
    </>}
    {error && <p role="alert" className="text-amber-300">{error}</p>}
    {running && live && <div className="break-words">
      {!latest || latest.error ? <p role="status">{latest?.error || "Waiting for a fresh snapshot. No current readings."}</p> : <>
        <p>Edge: {latest.ts} · Browser UTC: {latest.received}</p>
        <p>Depth 1: {latest.values[0] ?? "—"} ft · Depth 2: {latest.values[1] ?? "—"} ft · Depth 3: {latest.values[2] ?? "—"} ft</p>
        <p>Wellhead: {latest.values[3] ?? "—"} psi · Circulating: {latest.values[4] ?? "—"} psi · Pipe load: {latest.values[5] ?? "—"} lbf · Speed: {latest.values[6] ?? "—"} ft/min</p>
        <p className="font-bold">{latest.difference == null ? "No paired depths in this snapshot" :
          `Depth 1 minus 2: ${latest.difference.toFixed(3)} ft (${latest.percent == null ? "percentage undefined" : `${latest.percent.toFixed(3)}% vs 2`})`}</p>
      </>}
      <p>Encoder agreement is not proof of depth accuracy. No operating verdict.</p>
    </div>}
  </section>;
}
