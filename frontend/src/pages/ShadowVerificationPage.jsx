import { EngineeringDisclaimer } from "../components/AdvisoryDisclaimer";
import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { ArrowLeft, FileText, FileSpreadsheet, Trash2 } from "lucide-react";
import { useActiveJobSelection } from "../context/ActiveJobContext";
import { useAuth } from "../context/AuthContext";
import LiveTrial from "../components/shadow/LiveTrial";
import DeltaBadge from "../components/shadow/DeltaBadge";
import DeltaGauge from "../components/shadow/DeltaGauge";
import ShadowCalcCard from "../components/shadow/ShadowCalcCard";
import { LOG_MAX } from "../lib/shadow/trial";
import { CATEGORIES, STATUS, summarize, hydrostaticPsi, buoyedWeightLbf, buildRecord } from "../lib/shadow/variance";
import { downloadReport } from "../lib/shadow/shadowReport";
const PRESSURE_FIELDS = [
  { key: "mw", label: "Fluid (ppg)", default: "" },
  { key: "tvd", label: "TVD (ft)", default: "" },
];
const WEIGHT_FIELDS = [
  { key: "wpf", label: "Air weight (lbf/ft)", default: "" },
  { key: "len", label: "Length (ft)", default: "" },
  { key: "mw", label: "Fluid (ppg)", default: "" },
];

// Module-level so the card's memoised compute never churns.
const calcPressure = (v) => hydrostaticPsi(v.mw, v.tvd);
const calcWeight = (v) => buoyedWeightLbf(v.wpf, v.len, v.mw);

export default function ShadowVerificationPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const job = useActiveJobSelection();
  const [trialId, setTrialId] = useState("");
  const [revision, setRevision] = useState("");
  const scope = { user: user?.user_id, team: user?.team_id, job: job.jobId, run: job.runNumber, rig: job.rig, revision };
  const valid = Object.values(scope).every(Boolean) && [trialId, revision].every(v => /^[a-z0-9][a-z0-9_.-]{0,39}$/i.test(v));
  const storageKey = `shadow:manual:${JSON.stringify([scope, trialId])}`;

  return (
    <div className="aegis-cabin" data-testid="shadow-page">
      <header className="sticky top-0 z-30 flex flex-wrap items-center gap-3 border-b border-[#22304A] bg-[#0B1220]/95 px-4 py-3">
        <button type="button" className="cab-btn cab-btn-ghost" onClick={() => navigate("/job")} aria-label="Back to Job"><ArrowLeft className="h-4 w-4" /></button>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-extrabold text-white">Shadow trials · UNVERIFIED</h1>
          <p className="text-sm text-slate-300">Decision support only. Qualified engineer review required. Never use for control.</p>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-4 p-4 pb-24">
        <EngineeringDisclaimer />
        <section className="cab-card p-4">
          <p>Rig {job.rig || "not selected"} · Run {job.runNumber}. Use codes only, no customer details. Stop and export before changing scope.</p>
          <label>Trial ID<input className="cab-input" data-testid="trial-id" value={trialId} onChange={e => setTrialId(e.target.value)} /></label>
          <label>Point map revision<input className="cab-input" data-testid="revision" value={revision} onChange={e => setRevision(e.target.value)} /></label>
          {!valid && <p role="status">Select a team job and rig. Enter both codes (1–40 characters, start with a letter or digit; dots, hyphens and underscores allowed).</p>}
        </section>
        {valid && <>
          <LiveTrial scope={scope} trialId={trialId} />
          <ManualComparisons key={storageKey} storageKey={storageKey} trialId={trialId} revision={revision} />
        </>}
      </main>
    </div>
  );
}

function ManualComparisons({ storageKey, trialId, revision }) {
  const [log, setLog] = useState(() => {
    try {
      const rows = JSON.parse(sessionStorage.getItem(storageKey) ?? "[]");
      return Array.isArray(rows) && rows.every(r => r?.jobId === trialId && Number.isFinite(r.aegis) &&
        Number.isFinite(r.reference) && typeof r.ts === "string" && STATUS[r.status]) ? rows : null;
    } catch { return null; }
  });
  if (!log) return <p role="alert">Cannot read this trial's manual log. Check browser storage.</p>;
  const save = next => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(next));
      setLog(next);
      return true;
    } catch { toast.error("Manual log not saved. Export retained rows."); return false; }
  };
  const onRecord = input => {
    const record = buildRecord({ ...input, jobId: trialId });
    if (!record || log.length >= LOG_MAX) { toast.error("Invalid record or full log. Check inputs and capacity."); return false; }
    return save([...log, record]);
  };
  const exportReport = kind => {
    try { downloadReport(kind, { records: log, meta: { jobId: trialId, revision } }); }
    catch (error) { toast.error(`Manual export failed: ${error.message}`); }
  };
  return <>
        <p>Manual checks only · temporary tab storage. Export separately. Display bands are not engineering limits. No fatigue life assessment.</p>
        <div className="grid gap-3 md:grid-cols-2" data-testid="shadow-summary">
          {["pressure", "weight"].map(key => {
            const c = CATEGORIES[key];
            const s = summarize(log, key);
            return (
              <div key={key} className="cab-card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0"><p className="truncate text-sm font-bold text-white">{c.label}</p><p className="text-xs text-slate-400">{s.n} comparisons</p></div>
                  <span className="rounded px-2 py-0.5 text-xs font-bold" style={{ color: STATUS[s.overall].color, background: STATUS[s.overall].bg }}>{STATUS[s.overall].label}</span>
                </div>
                <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-white">{s.meanAbsDelta == null ? "—" : `${s.meanAbsDelta.toFixed(3)}%`}<span className="ml-2 text-xs font-normal text-slate-400">mean |Δ|</span></p>
                <DeltaGauge delta={s.meanAbsDelta} status={s.overall} />
                <p className="text-xs text-slate-400">{s.alerts} above 2% · max {s.maxAbsDelta == null ? "—" : `${s.maxAbsDelta.toFixed(2)}%`}</p>
              </div>
            );
          })}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <ShadowCalcCard category="pressure" fields={PRESSURE_FIELDS} compute={calcPressure} unit="psi" onRecord={onRecord} />
          <ShadowCalcCard category="weight" fields={WEIGHT_FIELDS} compute={calcWeight} unit="lbf" onRecord={onRecord} />
        </div>

        <section className="cab-card overflow-hidden" data-testid="variance-log">
          <div className="flex flex-wrap items-center gap-2 p-4">
            <h2 className="flex-1 text-sm font-bold text-white">Variance log ({log.length})</h2>
            <button type="button" className="cab-btn" onClick={() => exportReport("pdf")} data-testid="export-pdf"><FileText className="mr-1 inline h-4 w-4" />PDF report</button>
            <button type="button" className="cab-btn cab-btn-ghost" onClick={() => exportReport("csv")} data-testid="export-report-csv"><FileSpreadsheet className="mr-1 inline h-4 w-4" />CSV</button>
            <button type="button" className="cab-btn cab-btn-ghost" disabled={!log.length}
              onClick={() => { if (window.confirm("Clear this trial's manual log?")) save([]); }} aria-label="Clear log"><Trash2 className="h-4 w-4" /></button>
          </div>
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Variance log table">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="bg-[#0B1220] text-slate-400"><tr>{["Time", "Metric", "Aegis", "Reference", "Delta", ""].map((h) => <th key={h} className="px-3 py-2 font-bold uppercase tracking-wide">{h}</th>)}</tr></thead>
              <tbody>
                {[...log].reverse().slice(0, 200).map((r) => (
                  <tr key={r.id} className="border-t border-[#22304A]" style={r.alert ? { background: STATUS[r.status].bg } : undefined}>
                    <td className="px-3 py-2 font-mono text-slate-300">{r.ts.slice(11, 19)}</td>
                    <td className="px-3 py-2 text-white">{r.metric}</td>
                    <td className="px-3 py-2 font-mono tabular-nums">{r.aegis.toFixed(3)} {r.unit}</td>
                    <td className="px-3 py-2 font-mono tabular-nums">{r.reference.toFixed(3)} {r.unit}</td>
                    <td className="px-3 py-2"><DeltaBadge delta={r.delta} status={r.status} /></td>
                    <td className="px-3 py-2 text-right"><button type="button" className="text-slate-400 hover:text-white" onClick={() => save(log.filter(item => item.id !== r.id))} aria-label="Remove entry"><Trash2 className="h-3.5 w-3.5" /></button></td>
                  </tr>
                ))}
                {!log.length && <tr><td colSpan={6} className="px-3 py-8 text-center text-slate-400">No comparisons yet. Enter a reference reading above and log it.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>

  </>;
}
