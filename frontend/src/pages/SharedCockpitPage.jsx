import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import axios from "axios";
import { Activity, HeartPulse, Gauge } from "lucide-react";
import { useActiveJobSelection } from "../context/ActiveJobContext";
import { API } from "../context/AuthContext";
import { OperatorTelemetryProvider, useOperatorTelemetry } from "../context/OperatorTelemetryContext";
import { useCockpitSignals } from "../hooks/useCockpitSignals";
import { FluidTotalizersPanel } from "../components/operator/FluidTotalizersPanel";
import StripChart from "../components/cockpit/StripChart";
import { useUnits } from "../context/UnitContext";
import { DEMO_WELLBORE } from "../lib/wellboreGeometry";
import { damageColor } from "../lib/ctPhysics";
import { isValidSurvey, surveyTD } from "../lib/surveyInterp";

const SurveyWellbore3D = lazy(() => import("../components/operator/SurveyWellbore3D"));

function Metric({ icon: Icon, label, value, note, color = "#38BDF8" }) {
  return (
    <section className="rounded-xl border border-slate-700 bg-[#0F172A] p-4" aria-label={label}>
      <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide" style={{ color }}>
        <Icon className="h-4 w-4" />{label}
      </div>
      <p className="mt-2 font-mono text-2xl font-bold text-white tabular-nums">{value}</p>
      {note && <p className="mt-1 text-xs text-slate-300">{note}</p>}
    </section>
  );
}

export function SharedCockpitContent() {
  const location = useLocation();
  const units = useUnits();
  const job = useActiveJobSelection();
  const feed = useOperatorTelemetry();
  const signals = useCockpitSignals();
  const [fatigueDamage, setFatigueDamage] = useState(null);
  const query = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const scope = query.get("scope") || "all";
  const surveyId = query.get("survey_id") || (scope === "wellbore" ? query.get("target_id") : null);
  const survey = feed.surveys?.find((item) => item.survey_id === surveyId && isValidSurvey(item))
    || feed.survey || DEMO_WELLBORE;
  const depth = Math.max(survey.stations[0].md_ft, Math.min(signals.depth ?? surveyTD(survey), surveyTD(survey)));
  const showTelemetry = scope === "all" || scope === "live-ops";
  const showStringHealth = scope === "all" || scope === "fatigue" || scope === "reels";
  const showWellbore = scope === "all" || scope === "wellbore";
  const reelId = showStringHealth
    ? query.get("reel_id") || query.get("target_id") || job.activeReel?.reel_id
    : null;
  useEffect(() => {
    if (!showStringHealth || !reelId) {
      setFatigueDamage(null);
      return undefined;
    }
    let cancelled = false;
    axios.get(`${API}/fatigue/state`, { params: { reel_id: reelId }, withCredentials: true })
      .then(({ data }) => { if (!cancelled) setFatigueDamage(Number(data?.worst_damage)); })
      .catch(() => { if (!cancelled) setFatigueDamage(null); });
    return () => { cancelled = true; };
  }, [reelId, showStringHealth]);
  const telemetryDamageRaw = feed.telemetry?.fatigue_damage_pct;
  const telemetryDamage = telemetryDamageRaw === undefined || telemetryDamageRaw === null || telemetryDamageRaw === ""
    ? Number.NaN : Number(telemetryDamageRaw);
  const damage = Number.isFinite(fatigueDamage) ? fatigueDamage
    : Number.isFinite(telemetryDamage) ? telemetryDamage / 100 : null;
  const life = damage === null ? null : Math.max(0, 100 - Math.max(0, Math.min(1, damage)) * 100);
  const wellName = feed.survey?.well_name || job.well.name || "Illustrative demo well";
  const stringName = job.activeReel?.name || reelId || "No active string";
  const hasSharedPanel = showTelemetry || showStringHealth || showWellbore;

  return (
    <section className="min-h-screen bg-[#0B1120] p-3 text-white sm:p-5" data-testid="shared-cockpit">
      <header className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 border-b border-slate-700 pb-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-widest text-cyan-300">Aegis OS · read-only shared view</p>
          <h1 className="text-xl font-extrabold">Field Operations Mirror</h1>
          <p className="text-xs text-slate-300">{wellName} · {stringName} · {scope} scope</p>
        </div>
        <span className="rounded border border-cyan-500/60 bg-cyan-500/10 px-2 py-1 text-xs font-bold text-cyan-200" role="status">
          VIEW ONLY · {feed.sourceLabel || "snapshot"}
        </span>
      </header>
      {showTelemetry && !feed.live && (
        <p role="alert" className="mx-auto mt-3 max-w-7xl rounded border border-amber-500 bg-amber-950/70 p-3 text-center text-sm font-bold text-amber-200">
          NO LIVE DAQ · Telemetry is simulated or stale. Verify readings with the rig operator; do not use this view to direct operations.
        </p>
      )}
      {!hasSharedPanel && (
        <p className="mx-auto mt-4 max-w-7xl rounded border border-slate-600 bg-slate-900 p-4 text-sm text-slate-200">
          This scope is not part of the shared field mirror. Ask the supervisor to create a live-ops, wellbore, fatigue, reels, or all-scope link.
        </p>
      )}
      {hasSharedPanel && (
        <>
          <div className="mx-auto mt-3 grid max-w-7xl gap-3 sm:grid-cols-3">
            {showTelemetry && <Metric icon={Activity} label="Well depth" value={`${units.fmt(signals.depth, "depth")} ${units.label("depth")}`} note={feed.live ? "Live DAQ" : "Simulation / stale feed"} />}
            {showStringHealth && <Metric icon={HeartPulse} label="String health" value={life === null ? "Unavailable" : `${life.toFixed(1)}%`}
              note={life === null ? "No fatigue data for this reel" : "Estimated life remaining"}
              color={life === null ? "#94A3B8" : damageColor(1 - life / 100)} />}
            {showTelemetry && <Metric icon={Gauge} label="Telemetry" value={signals.connection} note={`${signals.samples.length} recent samples`} color={signals.connection.includes("LIVE") ? "#4ADE80" : "#FBBF24"} />}
          </div>
          <div className="mx-auto mt-3 grid max-w-7xl gap-3 xl:grid-cols-2">
            {showTelemetry && (
              <section className="min-w-0 rounded-xl border border-slate-700 bg-[#0F172A] p-3" aria-label="Read-only telemetry strip chart">
                <StripChart samples={signals.samples} version={signals.version} current={signals} />
              </section>
            )}
            {showWellbore && (
              <section className="min-w-0 rounded-xl border border-slate-700 bg-[#0F172A] p-3" aria-label="Read-only 3D wellbore">
                <h2 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-200">3D wellbore · {wellName}</h2>
                <div className="h-[320px] overflow-hidden rounded-lg border border-slate-700 bg-[#070C14]">
                  <Suspense fallback={<p className="p-4 text-sm text-slate-300">Loading wellbore...</p>}>
                    <SurveyWellbore3D survey={survey} depthFt={depth} plugs={[]} bitLabel={`BIT ${units.fmt(depth, "depth")}`}
                      colorMode="dls" fmtDepth={(md) => units.fmt(md, "depth", { digits: 0 })}
                      tickStepFt={units.isMetric ? 500 / 0.3048 : 2000} command={null} orbit={false} />
                  </Suspense>
                </div>
                {survey === DEMO_WELLBORE && <p className="mt-1 text-xs text-amber-300">Illustrative geometry only; no saved survey is active.</p>}
              </section>
            )}
          </div>
          {showTelemetry && (
            <div className="mx-auto mt-3 max-w-7xl">
              <FluidTotalizersPanel telemetry={feed.telemetry || {}} sourceFor={feed.sourceFor} readOnly />
            </div>
          )}
        </>
      )}
      <p className="mx-auto mt-3 max-w-7xl text-center text-[11px] text-slate-400">
        Read-only operational snapshot. Values may be delayed or incomplete; confirm status with the rig operator before acting.
      </p>
    </section>
  );
}

export default function SharedCockpitPage() {
  const location = useLocation();
  const query = new URLSearchParams(location.search);
  const scope = query.get("scope") || "all";
  const loadLiveFeed = scope === "all" || scope === "live-ops";
  const loadSurveys = scope === "all" || scope === "wellbore";
  const surveyId = query.get("survey_id") || (scope === "wellbore" ? query.get("target_id") : null);
  return (
    <OperatorTelemetryProvider
      rigIdOverride={query.get("rig_id")}
      surveyIdOverride={surveyId}
      loadLiveFeed={loadLiveFeed}
      loadSurveys={loadSurveys}
    >
      <SharedCockpitContent />
    </OperatorTelemetryProvider>
  );
}
