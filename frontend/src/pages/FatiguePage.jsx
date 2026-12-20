import { EngineeringDisclaimer } from "../components/AdvisoryDisclaimer";
import React, { useEffect, useMemo, useState, useRef } from "react";
import axios from "axios";
import { toast } from "sonner";
import { Phase1PageHeader } from "../components/Phase1Header";
import { useAuth, API } from "../context/AuthContext";
import { useCurrentDepth } from "../context/ActiveReelContext";
import { useActiveJobSelection } from "../context/ActiveJobContext";
import { useJobPrefill } from "../hooks/useJobPrefill";
import { damageColor, injectorSkateMechanics, DEFAULT_SKATE, intervalAt } from "../lib/ctPhysics";
import { isSupervisorOrHigher } from "../lib/roles";
import { Play, Pause, RotateCcw, Zap, AlertTriangle, Gauge } from "lucide-react";
import ShareLinksButton from "../components/ShareLinksButton";
import { useUnits } from "../context/UnitContext";
import { postResilient, getStateSync, setState as saveSnapshot, walAppend } from "../lib/fieldStore";
import { parseNumericInput, plausibilityError } from "../lib/inputSafety";

export default function FatiguePage() {
  const job = useActiveJobSelection();
  return <ReelLedger key={job.activeReel?.reel_id} job={job} />;
}

function ReelLedger({ job }) {
  const { user } = useAuth();
  const canReset = isSupervisorOrHigher(user);
  const { activeReel } = job;
  const { currentDepth, setCurrentDepth } = useCurrentDepth();
  const seed = useJobPrefill();
  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const revision = useRef(0);
  const units = useUnits();
  const snapshotKey = `${job.jobId}:${activeReel?.reel_id}:fatigue_inputs`;
  const saved = useMemo(() => getStateSync(snapshotKey, null), [snapshotKey]);
  const [pressure, setPressure] = useState(saved?.pressure ?? seed.telemetry?.skatePressure ?? "");
  const [simOn, setSimOn] = useState(false);
  const [depth, setDepth] = useState(saved?.depth ?? seed.depthFt ?? currentDepth ?? 0); // canonical ft
  const [depthText, setDepthText] = useState(null); // raw typed text while editing (display units)
  const [cycles, setCycles] = useState(() => getStateSync("fatigue_cycles", {}));
  const timerRef = useRef(null);

  const depthParsed = depthText === null ? null : parseNumericInput(depthText);
  const depthErr = depthParsed && (depthParsed.empty ? "Enter a depth" : depthParsed.error
    || plausibilityError(`Depth (${units.label("depth")})`, depthParsed.value));
  const pressureParsed = parseNumericInput(pressure);
  const pressureErr = pressureParsed.empty ? "Enter a pressure" : pressureParsed.error
    || plausibilityError("Traction pressure (psi)", pressureParsed.value);
  const totalFt = activeReel?.total_length_ft;
  const lengthErr = !depthErr && totalFt && depth > totalFt ? `Exceeds reel length (${units.fmt(totalFt, "depth")})` : null;
  const inputsInvalid = !!(depthErr || pressureErr || lengthErr);
  const sandbox = !!activeReel?.sandbox;

  useEffect(() => {
    saveSnapshot(snapshotKey, { depth, pressure });
    walAppend("fatigue_inputs", { depth_ft: depth, pressure_psi: pressure, reel_id: activeReel?.reel_id });
  }, [depth, pressure, activeReel?.reel_id, snapshotKey]);

  const refresh = async () => {
    if (!activeReel) return;
    const request = ++revision.current;
    setLoadError(false);
    setState(null);
    try {
      const { data } = await axios.get(`${API}/fatigue/state`, { params: { reel_id: activeReel.reel_id }, withCredentials: true });
      if (request !== revision.current) return;
      if (data?.reel_id !== activeReel.reel_id || typeof data.has_ledger !== "boolean"
          || !Array.isArray(data.damage) || !Number.isFinite(data.worst_damage)) {
        setLoadError(true);
        return;
      }
      setState(data);
    } catch {
      if (request === revision.current) setLoadError(true);
    }
  };
  useEffect(() => { refresh(); }, [activeReel?.reel_id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setCurrentDepth(depth); }, [depth, setCurrentDepth]);

  const feed = async (overrides = {}) => {
    if (!activeReel) return toast.error("No active reel");
    const isSim = overrides.source === "simulated";
    if (!isSim && inputsInvalid) return toast.error(depthErr || pressureErr || lengthErr);
    if (!isSim && !window.confirm(`Record one manual cycle for ${activeReel.name} at ${units.fmt(depth, "depth")} and ${pressureParsed.value} psi traction pressure? Confirm the reel, units and inputs. This changes the ledger.`)) return;
    if (isSim && !sandbox) return toast.error("Simulation is only allowed on a sandbox reel");
    const res = await postResilient("/fatigue/feed", {
      reel_id: activeReel.reel_id,
      depth_ft: overrides.depth ?? depth,
      traction_pressure_psi: overrides.pressure ?? Number(pressureParsed.value),
      cycle_count: 1,
      source: overrides.source || "manual",
    }, { kind: "fatigue" });
    if (res.status === "rejected") return toast.error(`Feed rejected: ${res.error}`);
    if (res.data?.duplicate) return toast.warning("Duplicate event ID. Verify the original event in the ledger.");
    // Cycle is durably logged on this device whether or not the server has it yet.
    const next = { ...cycles, [activeReel.reel_id]: (cycles[activeReel.reel_id] || 0) + 1 };
    setCycles(next); saveSnapshot("fatigue_cycles", next);
    if (res.status === "queued") return toast.warning("Saved offline — cycle will sync automatically when signal returns");
    const d = res.data;
    if (d) {
      revision.current++;
      setLoadError(false);
      setState({ ...d, has_ledger: true });
    }
    if (d?.derate_warning) toast.warning(`Review the reel history: estimated damage index ${(d.worst_damage * 100).toFixed(0)}%.`);
  };

  // Simulated feed (Phase 1 convenience — animates without hardware)
  useEffect(() => {
    if (!simOn) { if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; } return; }
    timerRef.current = setInterval(() => {
      const jitter = 400 + Math.random() * 1200;
      setPressure(Math.round(jitter));
      const d = Math.max(0, Math.min(activeReel?.total_length_ft || 10000, depth + 100));
      setDepth(d);
      feed({ pressure: Math.round(jitter), depth: d, source: "simulated" });
    }, 2000);
    return () => timerRef.current && clearInterval(timerRef.current);
    // eslint-disable-next-line
  }, [simOn, depth, activeReel?.reel_id]);

  const reset = async () => {
    if (!canReset) return;
    if (!activeReel) return;
    if (!window.confirm("Delete the current ledger for this reel? This does not restore physical life. Verify a recoverable history first.")) return;
    try { await axios.post(`${API}/fatigue/reset`, null, { params: { reel_id: activeReel.reel_id }, withCredentials: true }); toast.success("Reel ledger reset"); refresh(); }
    catch (e) { toast.error(e.response?.data?.detail || "Reset failed"); }
  };

  const worst = state?.has_ledger ? state.worst_damage : null;
  const warn = worst >= 0.8;
  const nodes = state?.has_ledger ? state.damage : [];
  const spacing = state?.spacing_ft || 100;


  // Injector-skate ovality + fatigue scaling (local client-side preview — Phase 2 pathway).
  // No default pipe: without a reel interval (OD + wall) the preview is not computed.
  const seg = useMemo(() => intervalAt(activeReel, depth), [activeReel, depth]);
  const segOd = Number(seg?.od_in) > 0 ? Number(seg.od_in) : null;
  const segWt = Number(seg?.wt_in) > 0 && 2 * Number(seg.wt_in) < Number(seg?.od_in) ? Number(seg.wt_in) : null;
  const skate = useMemo(() => (segOd && segWt && !inputsInvalid ? injectorSkateMechanics({
    skate_pressure_psi: pressureParsed.value, OD: segOd, WT: segWt,
  }) : null), [inputsInvalid, pressureParsed.value, segOd, segWt]);

  return (
    <div className="job-legacy-screen bg-[#F3F3F3]">
      <p className="job-muted px-3 py-2">Initial snapshot / Depth: {seed.sources.depth}; skate pressure: {saved ? "saved input" : seed.sources.skatePressure}. Fatigue results are calculated; manually entered cycles remain explicit.</p>
      <Phase1PageHeader title="Reel Fatigue · Legacy estimate" subtitle="Traction pressure is not tubing internal pressure." right={<ShareLinksButton scope="fatigue" targetId={activeReel?.reel_id} reelId={activeReel?.reel_id} compact />} />
      <div className="max-w-6xl mx-auto p-3 space-y-3">
        <EngineeringDisclaimer />
        <p className="text-sm text-slate-900">Unvalidated damage index, not remaining life. Check the complete reel history and pending offline events before interpreting it.</p>
        {activeReel && !state && (loadError
          ? <p role="alert">Ledger unavailable. Damage is unknown. Check connectivity and server version. <button onClick={refresh} className="underline">Retry</button></p>
          : <p role="status">Loading reel history...</p>)}
        {state?.has_ledger === false && <p role="status">No stored ledger. Damage is unknown, not zero. Reconcile prior jobs and resets.</p>}
        {!activeReel && (
          <div className="bg-[#FFF3CD] text-[#856404] text-sm rounded p-3 border border-[#FFE69C]">
            Set an active reel in <b>Reels</b> first.
          </div>
        )}

        <div className="bg-white border border-[#D4D4D4] rounded-lg p-3 grid gap-2 sm:grid-cols-4 text-xs">
          <label className="flex flex-col"><span className="font-bold text-[#595959]">Depth ({units.label("depth")})</span>
            <input data-testid="fatigue-depth" type="text" inputMode="decimal"
              value={depthText ?? String(Number(units.from(depth, "depth").toFixed(2)))}
              onChange={(e) => {
                setDepthText(e.target.value);
                const p = parseNumericInput(e.target.value);
                if (!p.empty && !p.error && !plausibilityError("Depth (ft)", units.to(p.value, "depth"))) setDepth(units.to(p.value, "depth"));
              }}
              onBlur={() => { if (!depthErr) setDepthText(null); }}
              aria-invalid={!!(depthErr || lengthErr)}
              className={`border rounded px-2 py-1 ${depthErr || lengthErr ? "aegis-invalid" : ""}`} />
            {(depthErr || lengthErr) && <span className="aegis-field-error" data-testid="fatigue-depth-error">{depthErr || lengthErr}</span>}
          </label>
          <label className="flex flex-col"><span className="font-bold text-[#595959]">Traction pressure (psi)</span>
            <input data-testid="fatigue-pressure" type="text" inputMode="decimal" value={pressure}
              onChange={(e) => setPressure(e.target.value)} aria-invalid={!!pressureErr}
              className={`border rounded px-2 py-1 ${pressureErr ? "aegis-invalid" : ""}`} />
            {pressureErr && <span className="aegis-field-error" data-testid="fatigue-pressure-error">{pressureErr}</span>}
          </label>
          <div className="flex flex-col justify-center gap-2">
            <button data-testid="fatigue-feed-btn" disabled={inputsInvalid} onClick={() => feed()} className="bg-[#FF6B1A] disabled:opacity-40 text-white px-3 py-1.5 text-xs font-bold rounded flex items-center justify-center gap-1"><Zap className="w-3.5 h-3.5" />Advance 1 cycle</button>
            {activeReel && <span className="text-[10px] text-[#595959]" data-testid="fatigue-cycles-local">Cycles logged on this device: {cycles[activeReel.reel_id] || 0}</span>}
          </div>
          <div className="flex flex-col justify-center gap-1">
            <button data-testid="fatigue-sim-btn" disabled={!sandbox} title={sandbox ? "" : "Simulation is blocked on real reels — use a sandbox reel"} onClick={() => setSimOn(!simOn)} className={`${simOn ? "bg-[#C00000]" : "bg-[#0056B3]"} disabled:opacity-40 text-white px-3 py-1.5 text-xs font-bold rounded flex items-center justify-center gap-1`}>
              {simOn ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {simOn ? "Pause sim" : "Simulate feed"}
            </button>
            {canReset && (
              <button data-testid="fatigue-reset-btn" onClick={reset} className="bg-[#F3F4F6] text-[#262626] px-3 py-1 text-xs font-bold rounded flex items-center justify-center gap-1 border"><RotateCcw className="w-3 h-3" />Reset reel</button>
            )}
          </div>
        </div>

        {state?.has_ledger && <div className={`rounded-lg border p-3 ${warn ? "bg-[#F8D7DA] border-[#F5C6CB]" : "bg-white border-[#D4D4D4]"}`}>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase text-[#595959]">Worst node damage</p>
              <p className="text-2xl font-bold tabular-nums" data-testid="fatigue-worst" style={{ color: damageColor(worst) }}>
                {(worst * 100).toFixed(1)}%
              </p>
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase text-[#595959]">Nodes</p>
              <p className="text-xl font-bold tabular-nums">{nodes.length}</p>
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase text-[#595959]">Reel length</p>
              <p className="text-xl font-bold tabular-nums">{totalFt ? units.fmt(totalFt, "depth", { digits: 0 }) : "Unknown"}</p>
            </div>
            {warn && (
              <div className="flex items-center gap-2 text-[#721C24] font-bold text-sm">
                <AlertTriangle className="w-5 h-5" /> Estimated index ≥ 80%. Review history and approved limits.
              </div>
            )}
          </div>
        </div>}

        {/* Injector-skate ovality + fatigue scaling (clean-room public mechanics) */}
        <div
          data-testid="skate-panel"
          className={`rounded-lg border p-3 ${skate?.over_recommended ? "bg-[#FFF3CD] border-[#FFE69C]" : "bg-white border-[#D4D4D4]"}`}
        >
          <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
            <h3 className="font-bold text-sm flex items-center gap-1.5">
              <Gauge className="w-4 h-4 text-[#FF6B1A]" />
              Injector Skate · Ovality + Fatigue Scaling
            </h3>
            <span className="text-[10px] text-[#595959]">
              Assumed reference {DEFAULT_SKATE.recommended_max_psi} psi · pipe {skate ? `${segOd}" × ${segWt}"` : "not set"}
            </span>
          </div>
          {!skate ? (
            <p className="text-[11px] text-[#856404]" data-testid="skate-no-pipe">
              Confirm valid depth, traction pressure and reel OD and wall before previewing ovality.
            </p>
          ) : (<>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-[11px]">
            <div className="flex flex-col">
              <span className="font-bold text-[9px] uppercase text-[#595959]">Skate psi</span>
              <span className="font-bold tabular-nums text-[14px]" data-testid="skate-pressure-display">{Math.round(skate.skate_pressure_psi).toLocaleString()}</span>
            </div>
            <div className="flex flex-col">
              <span className="font-bold text-[9px] uppercase text-[#595959]">Clamp force</span>
              <span className="font-bold tabular-nums text-[14px]">{Math.round(skate.clamping_force_lbf).toLocaleString()} lbf</span>
            </div>
            <div className={`flex flex-col rounded px-1 ${skate.ovality_pct > 2 ? "bg-[#F8D7DA]" : ""}`}>
              <span className="font-bold text-[9px] uppercase text-[#595959]">Ovality</span>
              <span className="font-bold tabular-nums text-[14px]" data-testid="skate-ovality">{skate.ovality_pct.toFixed(2)}%</span>
            </div>
            <div className="flex flex-col">
              <span className="font-bold text-[9px] uppercase text-[#595959]">Contact σ</span>
              <span className="font-bold tabular-nums text-[14px]">{Math.round(skate.contact_stress_psi).toLocaleString()} psi</span>
            </div>
            <div className={`flex flex-col rounded px-1 ${skate.K_t > 1.5 ? "bg-[#FFF3CD]" : ""}`}>
              <span className="font-bold text-[9px] uppercase text-[#595959]">K<sub>t</sub></span>
              <span className="font-bold tabular-nums text-[14px]" data-testid="skate-kt">{skate.K_t.toFixed(2)}</span>
            </div>
            <div className={`flex flex-col rounded px-1 ${skate.fatigue_scale > 1.5 ? "bg-[#F8D7DA]" : "bg-[#FFF7EF]"}`}>
              <span className="font-bold text-[9px] uppercase text-[#595959]">Fatigue × </span>
              <span className="font-bold tabular-nums text-[14px]" data-testid="skate-fatigue-scale">{skate.fatigue_scale.toFixed(2)}×</span>
            </div>
          </div>
          {skate.over_recommended && (
            <p className="mt-2 text-[11px] font-bold text-[#856404] flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5" />
              Skate pressure exceeds the preview reference. Check equipment-specific limits. This preview does not update the ledger.
            </p>
          )}
          </>)}
          <p className="text-[10px] text-[#8A8A8A] mt-1 italic">
            Uncalibrated preview only. Not measured ovality or the stored damage multiplier.
          </p>
        </div>

        {state?.has_ledger && <div className="bg-white border border-[#D4D4D4] rounded-lg p-3">
          <h3 className="font-bold text-sm mb-2">Reel heatmap · estimated damage index</h3>
          <div data-testid="fatigue-heatmap" className="flex flex-wrap gap-[2px]">
            {nodes.map((d, i) => (
              <div key={`fnode-${i * spacing}`} title={`Station ${i * spacing} ft · ${(d * 100).toFixed(1)}% estimated damage`}
                className="w-[14px] h-6 rounded-[2px]"
                style={{ background: damageColor(d) }} />
            ))}
            {nodes.length === 0 && <p className="text-xs text-[#595959]">No fatigue history yet.</p>}
          </div>
          <div className="flex items-center gap-3 text-[10px] text-[#595959] mt-2">
            <span className="flex items-center gap-1"><span className="w-3 h-3 inline-block rounded-sm" style={{ background: damageColor(0.1) }} /> ≤30%</span>
            <span className="flex items-center gap-1"><span className="w-3 h-3 inline-block rounded-sm" style={{ background: damageColor(0.4) }} /> ≤50%</span>
            <span className="flex items-center gap-1"><span className="w-3 h-3 inline-block rounded-sm" style={{ background: damageColor(0.6) }} /> ≤70%</span>
            <span className="flex items-center gap-1"><span className="w-3 h-3 inline-block rounded-sm" style={{ background: damageColor(0.85) }} /> ≤90%</span>
            <span className="flex items-center gap-1"><span className="w-3 h-3 inline-block rounded-sm" style={{ background: damageColor(0.99) }} /> &gt;90%</span>
          </div>
          <p className="text-[10px] text-[#595959] mt-2">
            This ledger counts submitted events, not measured reel or gooseneck reversals. Calculator sheets do not submit cycles.
          </p>
        </div>}
      </div>
    </div>
  );
}
