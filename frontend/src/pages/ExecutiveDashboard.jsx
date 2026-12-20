import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import { ArrowLeft, Activity, HeartPulse, Gauge, ShieldCheck } from "lucide-react";
import { API } from "../context/AuthContext";
import { useActiveReel } from "../context/ActiveReelContext";
import { getStateSync, subscribeOutbox } from "../lib/fieldStore";
import { damageColor } from "../lib/ctPhysics";
import { ensureContrast } from "../lib/colorContrast";
import { Link } from "react-router-dom";
import { useActiveJobSelection } from "../context/ActiveJobContext";
import ShareLinksButton from "../components/ShareLinksButton";
import { SharedCockpitContent } from "./SharedCockpitPage";

function Tile({ icon: Icon, title, accent, children, testId, onClick }) {
  const Wrapper = onClick ? "button" : "div";
  return (
    <Wrapper type={onClick ? "button" : undefined} onClick={onClick} data-testid={testId}
      className="cab-card min-h-[168px] p-4 text-left transition-colors hover:border-[#FF6B1A]/60">
      <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider" style={{ color: ensureContrast(accent, "#111B2E") }}>
        <Icon className="h-4 w-4" />{title}
      </div>
      {children}
    </Wrapper>
  );
}

const Big = ({ children, color = "#fff" }) => <p className="font-mono text-3xl font-bold tabular-nums" style={{ color: ensureContrast(color, "#111B2E") }}>{children}</p>;
const Sub = ({ children }) => <p className="mt-1 text-xs text-slate-300">{children}</p>;

export default function ExecutiveDashboard() {
  const navigate = useNavigate();
  const activeJob = useActiveJobSelection();
  const { activeReel, currentDepth } = useActiveReel();
  const [fatigue, setFatigue] = useState(null);
  const [pending, setPending] = useState(0);
  const cycles = getStateSync("fatigue_cycles", {}) || {};
  const reelId = activeReel?.reel_id;

  useEffect(() => subscribeOutbox(setPending), []);
  useEffect(() => {
    setFatigue(null);
    if (!reelId) return undefined;
    let cancelled = false;
    axios.get(`${API}/fatigue/state`, { params: { reel_id: reelId }, withCredentials: true })
      .then((r) => { if (!cancelled) setFatigue(r.data); })
      .catch(() => { if (!cancelled) setFatigue(null); });
    return () => { cancelled = true; };
  }, [reelId]);

  const worst = fatigue?.reel_id === reelId && fatigue?.has_ledger && Number.isFinite(fatigue.worst_damage)
    ? fatigue.worst_damage : null;
  const totalCycles = Object.values(cycles).reduce((a, b) => a + (Number(b) || 0), 0);

  return (
    <div className="aegis-cabin" data-testid="exec-dashboard">
      <header className="flex items-center gap-3 border-b border-[#22304A] px-4 py-3">
        <button type="button" className="cab-btn cab-btn-ghost" onClick={() => navigate("/job")} aria-label="Back to Job"><ArrowLeft className="h-4 w-4" /></button>
        <div><h1 className="text-lg font-extrabold text-white">Executive Dashboard</h1><p className="text-xs text-slate-400">Well, string, operations and verification at a glance</p></div>
        <div className="ml-auto flex items-center gap-2">
          <Link to="/shared-cockpit" className="rounded border border-cyan-500 px-2 py-1 text-xs font-bold text-cyan-200">Open field mirror</Link>
          <ShareLinksButton scope="all" targetId={reelId} rigId={activeJob.rig} reelId={reelId} surveyId={activeJob.well?.surveyId} compact />
        </div>
      </header>
      <main className="mx-auto grid max-w-6xl gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile icon={Activity} title="Active well state" accent="#38BDF8" testId="exec-well">
          <Big>{Math.round(currentDepth || 0).toLocaleString()} ft</Big>
          <Sub>{activeReel ? `Reel ${activeReel.name}` : "No active reel"}</Sub>
        </Tile>
        <Tile icon={HeartPulse} title="Legacy damage index" accent={worst == null ? "#CBD5E1" : damageColor(worst)} testId="exec-string">
          <Big>{worst == null ? "Unknown" : `${(100 * worst).toFixed(1)}%`}</Big>
          <Sub>Unverified estimate, not remaining life. Confirm reel history and inputs.</Sub>
        </Tile>
        <Tile icon={Gauge} title="Operational data" accent="#A78BFA" testId="exec-ops">
          <Big>{totalCycles.toLocaleString()}</Big>
          <Sub>cycles logged on this device · {pending ? `${pending} awaiting sync` : "all synced"}</Sub>
        </Tile>
        <Tile icon={ShieldCheck} title="Shadow trials" accent="#CBD5E1" testId="exec-shadow" onClick={() => navigate("/shadow")}>
          <Big>Unverified</Big>
          <Sub>Open a trial for read-only comparison. Qualified engineer review required.</Sub>
        </Tile>
      </main>
      <div className="mx-auto w-full max-w-7xl px-3 pb-4">
        <SharedCockpitContent />
      </div>
    </div>
  );
}
