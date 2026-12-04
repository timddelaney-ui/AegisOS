import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { EngineeringDisclaimer } from "../components/AdvisoryDisclaimer";
import { Phase1PageHeader } from "../components/Phase1Header";
import DamageChart from "../components/ctfatigue/DamageChart";
import StringSetupForm from "../components/ctfatigue/StringSetupForm";
import JobImportWizard from "../components/ctfatigue/JobImportWizard";
import JobHistoryPanel, { OriginBadge } from "../components/ctfatigue/JobHistoryPanel";
import CutsPanel from "../components/ctfatigue/CutsPanel";
import ManualJobForm from "../components/ctfatigue/ManualJobForm";
import { useAuth } from "../context/AuthContext";
import { useReelMetadata } from "../context/ActiveReelContext";
import { useUnits } from "../context/UnitContext";
import { apiError, ctApi, STACK_ORDER } from "../lib/ctFatigue";
import { isCrewOrHigher, isSupervisorOrHigher } from "../lib/roles";

const TABS = [
  ["damage", "Damage"], ["import", "Import CSV"], ["setup", "String Setup"], ["history", "History & cuts"], ["manual", "Manual job"],
];
const REAL_KEYS = STACK_ORDER.filter((k) => k !== "simulated");
const pct = (d, digits = 2) => (Number.isFinite(Number(d)) ? `${(Number(d) * 100).toFixed(digits)} %` : "—");

function ErrorBox({ error, testId }) {
  if (!error) return null;
  return (
    <div className="rounded border border-[#F5C2C7] bg-[#F8D7DA] px-3 py-2 text-xs text-[#842029]" data-testid={testId}>
      <b>{error.message}</b>{error.problems?.length ? ` ${error.problems.join("; ")}` : ""}
    </div>
  );
}

function DamageView({ damage, overlayJobId, onClearOverlay, onOpenSetup }) {
  const u = useUnits();
  const [reference, setReference] = useState("downhole");
  const stacks = useMemo(() => (damage?.setup_complete ? {
    prior: damage.prior, imported: damage.by_origin?.imported, manual: damage.by_origin?.manual, simulated: damage.by_origin?.simulated,
  } : null), [damage]);
  if (!damage) return <p className="text-xs">Loading damage…</p>;
  if (!damage.setup_complete) {
    return (
      <div className="rounded border border-[#FFE69C] bg-[#FFF3CD] px-3 py-2 text-xs text-[#856404] space-y-1" data-testid="damage-setup-needed">
        <p className="font-bold">String Setup is incomplete, so no damage is calculated for this reel.</p>
        <ul className="list-disc pl-5">{(damage.problems || []).map((p) => <li key={p}>{p}</li>)}</ul>
        <button type="button" className="underline font-bold" onClick={onOpenSetup}>Open String Setup</button>
      </div>
    );
  }
  const s = damage.summary || {};
  const ws = s.worst_section;
  const ov = overlayJobId ? damage.overlay : null;
  return (
    <div className="space-y-3" data-testid="damage-view">
      {damage.warnings?.length > 0 && (
        <ul className="rounded border border-[#FFE69C] bg-[#FFF3CD] px-3 py-1.5 text-[11px] text-[#856404] list-disc pl-6" data-testid="damage-warnings">
          {damage.warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-4 text-xs">
        <div className="rounded border bg-white p-2" data-testid="damage-max">
          <p className="text-[10px] uppercase text-[#595959]">Highest live-section damage</p>
          <p className="text-lg font-bold">{pct(s.damage_max_live)}</p>
          <p className="text-[10px] text-[#842029] font-bold">UNVALIDATED estimate</p>
        </div>
        <div className="rounded border bg-white p-2" data-testid="damage-worst">
          <p className="text-[10px] uppercase text-[#595959]">Worst live section</p>
          {ws ? (
            <p>#{ws.section}: {u.fmt(ws.from_downhole_end_ft, "depth", { digits: 0 })} from downhole end
              <br /><span className="text-[10px]">{u.fmt(ws.from_core_end_ft, "depth", { digits: 0 })} from core end</span></p>
          ) : <p>No damage recorded.</p>}
        </div>
        <div className="rounded border bg-white p-2">
          <p className="text-[10px] uppercase text-[#595959]">Applied jobs · bend events</p>
          <p className="font-bold">{s.applied_jobs ?? 0} · {s.events ?? 0}</p>
        </div>
        <div className="rounded border bg-white p-2">
          <p className="text-[10px] uppercase text-[#595959]">Cut-off sections with damage</p>
          <p className="font-bold">{s.removed_sections_with_damage ?? 0}{s.removed_sections_with_damage ? ` (max ${pct(s.removed_damage_max)})` : ""}</p>
        </div>
      </div>
      {ov && (
        <p className="text-[11px]" data-testid="damage-overlay-label">
          Line: damage from job “{ov.name}” <OriginBadge origin={ov.origin} />{ov.status !== "applied" ? " (undone, not in total)" : ""}
          {" "}<button type="button" className="underline" onClick={onClearOverlay}>hide</button>
        </p>
      )}
      <DamageChart
        sectionLengthFt={damage.section_length_ft} live={damage.live} stacks={stacks}
        keys={damage.sandbox ? STACK_ORDER : REAL_KEYS} liveRange={damage.live_range_ft}
        overlay={ov ? ov.damage : null} overlayLabel={ov ? `Job “${ov.name}”` : ""}
        reference={reference} onReference={setReference}
        title={`Cumulative damage vs length${damage.sandbox ? " (SANDBOX)" : ""}`}
      />
      {!damage.sandbox && <p className="text-[10px] text-[#595959]">Real reel: simulated data is never stored in this history.</p>}
      <div className="grid gap-2 sm:grid-cols-2 text-[11px]">
        <div className="rounded border bg-white p-2" data-testid="damage-model">
          <p className="font-bold">{damage.model?.title}</p>
          <p className="font-mono text-[10px] break-words">{damage.model?.equation}</p>
          <p>Coefficient source: <b>{damage.model?.coefficient_source || "—"}</b></p>
          <p>Pressure effect: {damage.model?.pressure_derating ? `derating table (${damage.model.pressure_derating.basis}), source: ${damage.model.pressure_derating.source}` : "NOT modeled"}</p>
        </div>
        <div className="rounded border bg-white p-2">
          <p className="font-bold mb-0.5">Contribution by job</p>
          {!damage.per_job?.length ? <p className="text-[#595959]">None.</p> : (
            <table className="min-w-full" data-testid="damage-per-job">
              <tbody>
                {damage.per_job.map((j) => (
                  <tr key={j.job_id}><td className="pr-2">{j.name}</td><td className="pr-2"><OriginBadge origin={j.origin} /></td>
                    <td className="text-right tabular-nums">{pct(j.damage_max, 3)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

export default function CTFatiguePage() {
  const { user } = useAuth();
  const canCrew = isCrewOrHigher(user);
  const canSupervise = isSupervisorOrHigher(user);
  const { reels = [], activeReel } = useReelMetadata();
  const [reelId, setReelId] = useState(activeReel?.reel_id || "");
  const [tab, setTab] = useState("damage");
  const [models, setModels] = useState(null);
  const [state, setState] = useState(null);
  const [history, setHistory] = useState(null);
  const [damage, setDamage] = useState(null);
  const [overlayJobId, setOverlayJobId] = useState(null);
  const [version, setVersion] = useState(0);
  const [loadError, setLoadError] = useState(null);
  const refresh = () => setVersion((v) => v + 1);

  useEffect(() => {
    if (!reelId && (activeReel?.reel_id || reels[0]?.reel_id)) setReelId(activeReel?.reel_id || reels[0].reel_id);
  }, [reelId, activeReel?.reel_id, reels]);

  useEffect(() => {
    let alive = true;
    ctApi.models().then((m) => alive && setModels(m)).catch((err) => alive && setLoadError(apiError(err)));
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!reelId) return undefined;
    let alive = true;
    Promise.all([ctApi.reel(reelId), ctApi.history(reelId)])
      .then(([s, h]) => { if (alive) { setState(s); setHistory(h); setLoadError(null); } })
      .catch((err) => alive && setLoadError(apiError(err)));
    return () => { alive = false; };
  }, [reelId, version]);

  useEffect(() => {
    if (!reelId) return undefined;
    let alive = true;
    ctApi.damage(reelId, overlayJobId)
      .then((d) => alive && setDamage(d))
      .catch((err) => alive && setLoadError(apiError(err)));
    return () => { alive = false; };
  }, [reelId, overlayJobId, version]);

  const chooseReel = (id) => {
    setReelId(id);
    setState(null); setHistory(null); setDamage(null); setOverlayJobId(null); setLoadError(null);
  };
  const afterMutation = (nextState) => {
    if (nextState?.reel) setState(nextState);
    refresh();
  };
  const reel = state?.reel;
  const note = models?.validation_note || damage?.validation_note;

  return (
    <div className="job-legacy-screen bg-[#F3F3F3]">
      <Phase1PageHeader title="CT Fatigue · Job Import" subtitle="Bend / straighten cycles per string section from DAQ depth data · plastic-strain fatigue · UNVALIDATED" />
      <div className="max-w-6xl mx-auto p-3 space-y-3">
        <div className="rounded border-2 border-[#842029] bg-[#F8D7DA] px-3 py-2 text-xs text-[#842029]" role="note" data-testid="ct-unvalidated-banner">
          <b>UNVALIDATED.</b> {note || "Engineering estimate only. Do not use as the sole basis for pipe retirement, cutting or job decisions."}
          {" "}Read-only data import: AegisOS never controls equipment.
        </div>
        <EngineeringDisclaimer />
        {!reels.length ? (
          <div className="rounded border border-[#FFE69C] bg-[#FFF3CD] p-3 text-sm text-[#856404]" data-testid="ct-no-reels">
            No reels yet. Create one in <Link to="/reels" className="underline font-bold">Reels</Link> (tick “sandbox” for training or simulated data).
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label htmlFor="ct-reel" className="font-bold">Reel</label>
            <select id="ct-reel" value={reelId} onChange={(e) => chooseReel(e.target.value)} className="border rounded px-2 py-1 bg-white" data-testid="ct-reel-select">
              {reels.map((r) => (
                <option key={r.reel_id} value={r.reel_id}>{r.sandbox ? "[SANDBOX] " : ""}{r.name || r.reel_id}{r.serial ? ` · S/N ${r.serial}` : ""}{r.retired ? " (retired)" : ""}</option>
              ))}
            </select>
            {reel && (reel.sandbox
              ? <span className="rounded bg-[#FCE7F3] px-2 py-0.5 font-bold text-[#9D174D]" data-testid="ct-reel-kind">SANDBOX: simulated data allowed, not real history</span>
              : <span className="rounded bg-[#E7F1FF] px-2 py-0.5 font-bold text-[#084298]" data-testid="ct-reel-kind">REAL reel: imported and manual data only</span>)}
            {state && !state.setup_complete && (
              <button type="button" onClick={() => setTab("setup")} className="rounded bg-[#FFF3CD] px-2 py-0.5 font-bold text-[#856404]" data-testid="ct-setup-incomplete">
                String Setup incomplete
              </button>
            )}
          </div>
        )}
        <ErrorBox error={loadError} testId="ct-load-error" />
        {reelId && (
          <>
            <div role="tablist" aria-label="CT fatigue sections" className="flex flex-wrap gap-1 border-b border-[#D4D4D4]">
              {TABS.map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} data-testid={`ct-tab-${k}`}
                  className={`px-3 py-1 text-xs font-bold rounded-t ${tab === k ? "bg-white border border-b-0 border-[#D4D4D4]" : "text-[#595959]"}`}>
                  {label}
                </button>
              ))}
            </div>
            <div role="tabpanel" className="bg-[#FAFAFA] rounded-b p-2">
              {tab === "damage" && (
                <DamageView damage={damage} overlayJobId={overlayJobId} onClearOverlay={() => setOverlayJobId(null)} onOpenSetup={() => setTab("setup")} />
              )}
              {tab === "import" && (state && models ? (
                <JobImportWizard reelState={state} models={models} canImport={canCrew} canManageMappings={canSupervise}
                  onCommitted={() => { refresh(); setTab("damage"); }} />
              ) : <p className="text-xs">Loading…</p>)}
              {tab === "setup" && (state && models ? (
                <StringSetupForm reelId={reelId} state={state} models={models} canEdit={canSupervise} onSaved={afterMutation} />
              ) : <p className="text-xs">Loading…</p>)}
              {tab === "history" && (history && state ? (
                <div className="space-y-4">
                  <section aria-labelledby="jobs-h">
                    <h3 id="jobs-h" className="text-xs font-bold uppercase mb-1">Jobs</h3>
                    <JobHistoryPanel jobs={history.jobs} canUndo={canSupervise} overlayJobId={overlayJobId}
                      onOverlay={(id) => { setOverlayJobId(id); if (id) setTab("damage"); }} onChanged={refresh} />
                  </section>
                  <CutsPanel reelState={state} cuts={history.cuts} revisions={history.setup_revisions} canEdit={canSupervise} onChanged={afterMutation} />
                </div>
              ) : <p className="text-xs">Loading…</p>)}
              {tab === "manual" && (state ? (
                <ManualJobForm reelState={state} canEdit={canCrew} onCommitted={() => { refresh(); setTab("damage"); }} />
              ) : <p className="text-xs">Loading…</p>)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
